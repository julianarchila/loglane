import { describe, expect, test } from "bun:test";
import { type DatasetRule, DEFAULT_SCRUB_DETECTORS, type ScrubDetector } from "@loglane/telemetry/datasets";
import type { Entry } from "@loglane/telemetry/models";
import { applyDatasetRules, sampleBucket, scrubText } from "./rules";

const entry = (fields: Partial<Entry> = {}): Entry => ({ _timestamp: 1, _insertId: `i${Math.random()}`, _dataset: "d", _source: {}, ...fields });
const settings = (rules: DatasetRule[], scrub = false) => ({ enabled: true, scrub, scrubDetectors: DEFAULT_SCRUB_DETECTORS, rules });
const rule = (fields: Partial<DatasetRule>): DatasetRule => ({ id: "r", name: "", enabled: true, when: [], action: "drop", ...fields });

describe("rules", () => {
  test("a disabled dataset drops everything", () => {
    expect(applyDatasetRules({ ...settings([]), enabled: false }, [entry(), entry()])).toEqual({ kept: [], dropped: 2 });
  });

  test("drop applies only where every condition matches, and disabled rules do nothing", () => {
    const rules = [
      rule({
        when: [
          { field: "service", operation: "is", value: "noisy" },
          { field: "level", operation: "one_of", value: "debug, trace" },
        ],
      }),
    ];
    const events = [entry({ _service: "noisy", _logLevel: "debug" }), entry({ _service: "noisy", _logLevel: "error" }), entry({ _service: "api", _logLevel: "debug" })];
    expect(applyDatasetRules(settings(rules), events).kept.map((e) => `${e._logLevel}${e._service}`)).toEqual(["errornoisy", "debugapi"]);
    expect(applyDatasetRules(settings([{ ...rules[0]!, enabled: false }]), events).dropped).toBe(0);
  });

  test("attribute, message and regex conditions", () => {
    const events = [entry({ _source: { "http.route": "/health" } }), entry({ _message: "GET /users 200" }), entry({ _source: { "http.route": "/users" } })];
    const kept = applyDatasetRules(
      settings([
        rule({ when: [{ field: "attribute", key: "http.route", operation: "starts_with", value: "/health" }] }),
        rule({ when: [{ field: "message", operation: "regex", value: "^GET .* 200$" }] }),
      ]),
      events,
    ).kept;
    expect(kept).toEqual([events[2]!]);
    expect(
      applyDatasetRules(settings([rule({ when: [{ field: "attribute", key: "user.id", operation: "not_exists" }] })]), [entry({ _source: { "user.id": 1 } }), entry()]).kept,
    ).toHaveLength(1);
  });

  test("sampling keeps whole traces and scales their sample interval", () => {
    const events = Array.from({ length: 400 }, (_, i) => entry({ _traceId: `trace-${i % 100}` }));
    const { kept } = applyDatasetRules(settings([rule({ action: "sample", rate: 4 })]), events);
    expect(kept.length).toBeGreaterThan(40);
    expect(kept.length).toBeLessThan(160);
    expect(kept.length % 4).toBe(0);
    for (const e of kept) {
      expect(e._customerSampleInterval).toBe(4);
      expect(sampleBucket(e._traceId as string, 4)).toBe(0);
    }
  });

  test("mask and remove by glob, in the source and on the event", () => {
    const e = entry({ _source: { "user.email": "a@b.co", "user.id": 7, "http.url": "/x" }, "customer.token": "abcdef" });
    applyDatasetRules(settings([rule({ action: "mask", keys: ["user.email", "customer.*"] }), rule({ action: "remove", keys: ["HTTP.*"] })]), [e]);
    expect(e._source).toEqual({ "user.email": "******", "user.id": 7 });
    expect(e["customer.token"]).toBe("******");
  });

  test("extract puts named groups in attributes, numbers as numbers", () => {
    const e = entry({ _message: "order 42 paid by user=alice" });
    applyDatasetRules(settings([rule({ action: "extract", pattern: "order (?<orderId>\\d+) paid by user=(?<user>\\w+)" })]), [e]);
    expect(e._source).toEqual({ orderId: 42, user: "alice" });
  });

  test("a drop ends the rule list", () => {
    const e = entry({ _message: "x" });
    expect(applyDatasetRules(settings([rule({}), rule({ id: "2", action: "extract", pattern: "(?<a>x)" })]), [e]).kept).toEqual([]);
  });
});

describe("scrubbing", () => {
  test("finds secrets by shape", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
    expect(scrubText(`token ${jwt} end`, DEFAULT_SCRUB_DETECTORS)).toBe("token [REDACTED:jwt] end");
    expect(scrubText("Authorization: Bearer abc.def-123456789", DEFAULT_SCRUB_DETECTORS)).toBe("Authorization: Bearer [REDACTED:credential]");
    expect(scrubText("key AKIAIOSFODNN7EXAMPLE used", DEFAULT_SCRUB_DETECTORS)).toBe("key [REDACTED:api_key] used");
    expect(scrubText("card 4242 4242 4242 4242 ok", DEFAULT_SCRUB_DETECTORS)).toBe("card [REDACTED:card] ok");
    // Not a valid card number: kept.
    expect(scrubText("order 1234567890123 done", DEFAULT_SCRUB_DETECTORS)).toBe("order 1234567890123 done");
    // Emails and IPs only when asked for.
    expect(scrubText("from a.b@example.com at 10.0.0.1", DEFAULT_SCRUB_DETECTORS)).toBe("from a.b@example.com at 10.0.0.1");
    expect(scrubText("from a.b@example.com at 10.0.0.1", ["email", "ip"])).toBe("from [REDACTED:email] at [REDACTED:ip]");
  });

  test("scrubs messages and attributes when on, after extraction, and nothing when off", () => {
    const make = () => entry({ _message: "login user=a@b.co", _source: { header: "Bearer abcdefghijkl" } });
    const on = make();
    applyDatasetRules({ enabled: true, scrub: true, scrubDetectors: ["email", "bearer"], rules: [rule({ action: "extract", pattern: "user=(?<user>\\S+)" })] }, [on]);
    expect(on._message).toBe("login user=[REDACTED:email]");
    expect(on._source).toEqual({ header: "Bearer [REDACTED:credential]", user: "[REDACTED:email]" });
    const off = make();
    applyDatasetRules({ enabled: true, scrub: false, scrubDetectors: ["email", "bearer"], rules: [] }, [off]);
    expect(off._message).toBe("login user=a@b.co");
  });

  test("masks the dataset's own keys: whole names, wildcards, and a plain word in any part of a name", () => {
    const make = () =>
      entry({
        _source: { "user.employee_id": "E12345", "http.request.header.x-tenant-key": "abc123", "order.total": 42, "customer.national_id": "990101" },
        employee_id: "E9",
      });
    const scrubKeys = ["employee_id", "http.request.header.x-tenant-*", "*national*"];
    const on = make();
    applyDatasetRules({ enabled: true, scrub: true, scrubDetectors: [], scrubKeys, rules: [] }, [on]);
    expect(on._source).toEqual({ "user.employee_id": "******", "http.request.header.x-tenant-key": "******", "order.total": 42, "customer.national_id": "******" });
    expect(on.employee_id).toBe("**");
    // Off with scrubbing, like the built-in keys.
    const off = make();
    applyDatasetRules({ enabled: true, scrub: false, scrubDetectors: [], scrubKeys, rules: [] }, [off]);
    expect((off._source as Record<string, unknown>)["user.employee_id"]).toBe("E12345");
  });
});

describe("columns copied from attributes", () => {
  const url = "https://shop.example/pay?key=sk_live_abcdefghijklmnop1234";
  const span = () =>
    entry({
      _url: url,
      _path: "/pay",
      _spanName: "GET /pay",
      _transactionName: "GET /pay",
      _message: "hello",
      _service: "api",
      _source: { "http.url": url, "http.target": "/pay", message: "hello", "user.name": "api" },
    });

  test("the detectors scrub the event's url, path, span name and transaction name too", () => {
    const secret = "sk_live_abcdefghijklmnop1234";
    const fields = { _url: url, _path: `/reset/${secret}`, _spanName: `GET ${secret}`, _transactionName: `GET ${secret}` };
    const { kept } = applyDatasetRules(settings([], true), [entry(fields)]);
    expect(JSON.stringify(kept)).not.toContain(secret);
    expect(kept[0]?._url).toBe("https://shop.example/pay?key=[REDACTED:api_key]");
  });

  test("masking or removing an attribute reaches the column filled from it", () => {
    const masked = applyDatasetRules(settings([rule({ action: "mask", keys: ["http.*"] })]), [span()]).kept[0];
    expect(masked).toMatchObject({ _url: "*".repeat(16), _path: "****", _spanName: "GET /pay", _transactionName: "GET ****", _message: "hello" });
    const removed = applyDatasetRules(settings([rule({ action: "remove", keys: ["http.url", "message"] })]), [span()]).kept[0];
    expect(removed?._url).toBeUndefined();
    expect(removed?._message).toBeUndefined();
    const scrubbed = applyDatasetRules({ ...settings([], true), scrubKeys: ["http.url"] }, [span()]).kept[0];
    expect(scrubbed?._url).toBe("*".repeat(16));
  });

  test("an attribute that only happens to hold the service's name leaves the service alone, and a removed error stays an error", () => {
    expect(applyDatasetRules(settings([rule({ action: "mask", keys: ["user.name"] })]), [span()]).kept[0]?._service).toBe("api");
    const failed = entry({ _error: "card declined", _source: { "exception.message": "card declined" } });
    expect(applyDatasetRules(settings([rule({ action: "remove", keys: ["exception.message"] })]), [failed]).kept[0]?._error).toBe("*".repeat(16));
  });
});

describe("a long prompt is scrubbed as a short one is", () => {
  const said = (text: string, scrubDetectors = DEFAULT_SCRUB_DETECTORS) => {
    const prompt = entry({ _source: { "gen_ai.prompt": text } });
    applyDatasetRules({ enabled: true, scrub: true, scrubDetectors, rules: [] }, [prompt]);
    return (prompt._source as Record<string, string>)["gen_ai.prompt"] as string;
  };
  const credential = "abcDEF123456.tail-789";
  const secrets: Array<[string, string]> = [
    [`Bearer ${credential}`, "Bearer [REDACTED:credential]"],
    [`Token${" ".repeat(40_000)}${credential}`, "Token [REDACTED:credential]"],
    [`Bearer ${"a1".repeat(40_000)}`, "Bearer [REDACTED:credential]"],
    ["4242 4242 4242 4242", "[REDACTED:card]"],
    [`eyJ${"a".repeat(20)}.${"b".repeat(60_000)}.${"c".repeat(20)}`, "[REDACTED:jwt]"],
    [`sk-proj-${"a1B2".repeat(8)}`, "[REDACTED:api_key]"],
  ];
  test("wherever a secret stands, after words or one unbroken run", () => {
    for (const [secret, redacted] of secrets)
      for (const filler of ["lorem ", "x/"])
        for (const at of [16_360, 16_376, 16_384, 32_756, 32_762, 32_768, 100_000]) {
          const before = filler.repeat(at).slice(0, at);
          expect(said(`${before}/${secret} ipsum`) === `${before}/${redacted} ipsum`).toBe(true);
        }
  });

  test("text without secrets is unchanged, words or none", () => {
    for (const text of ["lorem ipsum ".repeat(5_000), "iVBORw0KGgo".repeat(6_000), "0.1 0.25 ".repeat(6_000), " ".repeat(50_000), '{ "a": [1, "b\\n"] }'])
      expect(said(text) === text).toBe(true);
  });

  test("tokens and addresses that follow one another are each found", () => {
    const jwt = `eyJ${"a".repeat(10)}.${"b".repeat(10)}.${"c".repeat(10)}`;
    expect(said(`eyJshort-eyJ ${jwt} x-${jwt}`)).toBe("eyJshort-eyJ [REDACTED:jwt] x-[REDACTED:jwt]");
    expect(said("a@b.com_c@d.org, @none e.f@g.co", ["email"])).toBe("[REDACTED:email][REDACTED:email], @none [REDACTED:email]");
  });

  test("a megabyte made to be slow is read in little time", () => {
    const all: ScrubDetector[] = ["jwt", "bearer", "api_key", "card", "email", "ip"];
    for (const part of ["eyJaaaaaaaa-", "Bearer ", "4242 4242 4242 4242 ", "sk-", "a", "a.", "1.1.1.", "\\\\"]) {
      const started = performance.now();
      said(part.repeat(1_000_000 / part.length), all);
      expect(performance.now() - started).toBeLessThan(2_000);
    }
  });
});
