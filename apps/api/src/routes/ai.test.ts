import { expect, spyOn, test } from "bun:test";
import { type AiPriceOverride, type AiRecord, aiPricesKvKey, aiTracePrefix } from "@loglane/telemetry/ai";
import { conversationsSql, failuresSql, membersSql, totalsSql } from "../ai/sql";
import { app } from "../app";
import type { Bindings } from "../bindings";
import { sentEvents, testEnv, testMember } from "../test-env";

// An R2 bucket in memory, which lists a few keys at a time as a large one does.
function bucket(objects = new Map<string, string>()) {
  return {
    objects,
    list: async ({ prefix, cursor }: { prefix: string; cursor?: string }) => {
      const keys = [...objects.keys()].filter((key) => key.startsWith(prefix)).sort();
      const start = Number(cursor ?? 0);
      const page = keys.slice(start, start + 2);
      return { objects: page.map((key) => ({ key, size: objects.get(key)?.length ?? 0 })), truncated: start + 2 < keys.length, cursor: String(start + 2) };
    },
    get: async (key: string) => ({ json: async () => JSON.parse(objects.get(key) ?? "null") }),
  };
}

const user = (text: string) => JSON.stringify([{ role: "user", parts: [{ type: "text", content: text }] }]);
const reply = (text: string) => JSON.stringify([{ role: "assistant", parts: [{ type: "text", content: text }] }]);
const record = (over: Partial<AiRecord>): AiRecord =>
  ({
    traceId: "t1",
    spanId: "s1",
    kind: "model",
    dataset: "otel",
    startMs: 1_000,
    durationMs: 10,
    cost: 0.5,
    costSource: "calculated",
    usage: { inputTokens: 10, outputTokens: 2 },
    ...over,
  }) as AiRecord;

async function setup(rows: (sql: string) => Record<string, unknown>[] = () => []) {
  const r2 = bucket();
  const env = testEnv({
    AI_CONTENT: r2 as unknown as R2Bucket,
    AI_SPANS_DATASET: "loglane_ai_spans",
    CLOUDFLARE_ACCOUNT_ID: "acc",
    ANALYTICS_ENGINE_API_TOKEN: "x",
    BASIN_SQL_TOKEN: "x",
  } as Partial<Bindings>);
  const ada = await testMember(env, app);
  const queries: string[] = [];
  const fetched = spyOn(globalThis, "fetch").mockImplementation((async (_url: string, init?: RequestInit) => {
    queries.push(String(init?.body));
    return Response.json({ data: rows(String(init?.body)), meta: [] });
  }) as never);
  const keep = (records: AiRecord[], name = "a", ws = ada.workspace.id) =>
    r2.objects.set(`${aiTracePrefix(ws, records[0]?.traceId ?? "")}${name}.json`, JSON.stringify({ spans: records }));
  return { env, ada, ws: ada.workspace.id, send: ada.send, queries, keep, done: () => fetched.mockRestore() };
}

test("queries read one workspace, no further back than retention, and quote what they are given", () => {
  const workspaceId = `ws_${"1".repeat(32)}`;
  const scope = { workspaceId, table: "loglane_ai_spans", timeframe: { from: 1_000, to: 9_000 }, earliestMs: 5_000, filters: { model: "x' OR '1'='1" } };
  for (const sql of [totalsSql(scope), failuresSql(scope), membersSql(scope), conversationsSql(scope, { sort: "cost", limit: 5 })]) {
    expect(sql).toContain(`index1 = '${workspaceId}'`);
    expect(sql).toContain("double1 >= 5000");
    expect(sql).not.toContain("= 'x' OR");
  }
});

test("a thread is put together from every export of its trace, once each", async () => {
  const { send, ws, keep, done } = await setup();
  const first = record({ content: { "gen_ai.input.messages": user("Where is my order?"), "gen_ai.output.messages": reply("Let me look.") } });
  keep([first], "a");
  keep([first], "b");
  keep([record({ spanId: "s2", kind: "tool", tool: "lookup", startMs: 2_000, error: "Timeout", cost: undefined, usage: undefined })], "c");
  keep([record({ traceId: "t10", spanId: "other" })]);
  keep([record({ spanId: "foreign" })], "a", "ws_other");
  const response = await send(`/api/v1/ai/${ws}/thread?trace=t1`);
  expect(response.status).toBe(200);
  const thread = (await response.json()) as { spans: AiRecord[]; totals: Record<string, number>; complete: boolean };
  expect(thread.spans.map((span) => span.spanId)).toEqual(["s1", "s2"]);
  expect(thread.totals).toMatchObject({ calls: 1, toolCalls: 1, failures: 1, cost: 0.5, inputTokens: 10 });
  expect(thread.complete).toBe(true);
  expect(JSON.stringify(thread)).toContain("Where is my order?");
  expect(thread.spans[0]).not.toHaveProperty("content");

  const span = (await (await send(`/api/v1/ai/${ws}/traces/t1/spans/s1`)).json()) as { span: AiRecord; exchange: unknown };
  expect(JSON.stringify(span.exchange)).toContain("Let me look.");
  expect((await send(`/api/v1/ai/${ws}/traces/t1/spans/nope`)).status).toBe(404);
  expect((await send(`/api/v1/ai/${ws}/thread?trace=gone`)).status).toBe(404);
  expect((await send(`/api/v1/ai/${ws}/thread?trace=t1&conversation=c`)).status).toBe(400);
  done();
});

test("a conversation joins its traces and leaves out another conversation's spans", async () => {
  const { send, ws, keep, done } = await setup((sql) => (sql.includes("GROUP BY trace") ? [{ trace: "t2" }, { trace: "t1" }] : []));
  keep([record({ conversation: "c1" })]);
  keep([record({ traceId: "t2", spanId: "s3", conversation: "c1", startMs: 5_000 }), record({ traceId: "t2", spanId: "s4", conversation: "c2", startMs: 6_000 })]);
  const thread = (await (await send(`/api/v1/ai/${ws}/thread?conversation=c1&last=3600000`)).json()) as { spans: AiRecord[]; traceIds: string[] };
  expect(thread.spans.map((span) => span.spanId)).toEqual(["s1", "s3"]);
  expect(thread.traceIds).toEqual(["t1", "t2"]);
  done();
});

test("the overview reports calls without a price apart from the cost", async () => {
  const { send, ws, done } = await setup((sql) =>
    sql.includes("GROUP BY bucket") ? [] : [{ calls: "10", callErrors: "1", cost: 1.5, unpriced: "4", inputTokens: "100", firstTokenCount: 0 }],
  );
  const { totals } = (await (await send(`/api/v1/ai/${ws}?last=3600000`)).json()) as { totals: Record<string, number | null> };
  expect(totals).toMatchObject({ calls: 10, errors: 1, errorRate: 0.1, cost: 1.5, unpricedCalls: 4, firstTokenMs: null });
  done();
});

test("failed conversations come first, then stuck ones, older ones and thumbs down included", async () => {
  const row = (conversation: string, lastMs: number) => ({ conversation, trace: "", firstMs: lastMs, lastMs, calls: 1, cost: 0.01, errors: 0 });
  const { send, ws, done } = await setup((sql) => {
    if (sql.includes("HAVING lastError")) return [{ conversation: "old", trace: "", kind: "tool", step: "refund", error: "Timeout", lastError: 5, lastOk: 0 }];
    if (sql.includes("AS lastMs\nFROM")) return [{ conversation: "old", trace: "", model: "m", agent: "", tool: "refund" }];
    if (sql.includes("HAVING calls >")) return [{ conversation: "loop", trace: "t9", calls: 64 }];
    if (sql.includes("IN (")) return sql.includes("SELECT") && sql.includes("AS preview") ? [row("old", 5), row("loop", 4)] : [{ conversation: "rated", trace: "t7" }];
    return sql.includes("AS preview") ? [row("new", 9), row("rated", 8)] : [];
  });
  // The rating names a trace; the conversation it belongs to is the one that failed.
  await send(`/api/v1/ai-scores/${ws}`, "POST", { name: "thumbs", value: 0, traceId: "t7", comment: "No" });
  await send(`/api/v1/ai-scores/${ws}`, "POST", { name: "accuracy", value: 0, conversationId: "new" });
  const list = async (query = "") =>
    ((await (await send(`/api/v1/ai/${ws}/conversations?last=3600000${query}`)).json()) as { conversations: Array<Record<string, unknown>> }).conversations;
  const all = await list();
  expect(all.map((item) => [item.conversationId, item.failed])).toEqual([
    ["rated", true],
    ["old", true],
    ["loop", false],
    ["new", false],
  ]);
  expect(all.map((item) => item.stuckCalls)).toEqual([null, null, 64, null]);
  expect(all[0]).toMatchObject({ failure: null, ratedDown: { comment: "No" } });
  expect(all[1]).toMatchObject({ failure: { kind: "tool", name: "refund", error: "Timeout" }, tools: ["refund"] });
  expect((await list("&failed=true")).map((item) => item.conversationId)).toEqual(["rated", "old"]);
  done();
});

test("scores are given, listed by what they are about, summed up and deleted", async () => {
  const { env, send, ws, done } = await setup();
  const give = (body: unknown) => send(`/api/v1/ai-scores/${ws}`, "POST", body);
  const up = await give({ name: "thumbs", value: 1, conversationId: "c1", user: "ada" });
  expect(up.status).toBe(201);
  const { score } = (await up.json()) as { score: { id: string } };
  expect(score.id).toMatch(/^scr_/);
  await give({ name: "thumbs", value: 0, traceId: "t1", spanId: "s1", comment: "Wrong order" });
  for (const bad of [
    { name: "thumbs", value: 1 },
    { name: "x", value: 1, conversationId: "c", spanId: "s" },
    { name: "", value: 1, traceId: "t" },
    { name: "x", value: "high", traceId: "t" },
  ])
    expect((await give(bad)).status).toBe(400);

  const all = (await (await send(`/api/v1/ai-scores/${ws}?last=3600000`)).json()) as { scores: unknown[]; summary: unknown };
  expect(all.scores).toHaveLength(2);
  expect(all.summary).toEqual([{ name: "thumbs", count: 2, average: 0.5 }]);
  const one = (await (await send(`/api/v1/ai-scores/${ws}?trace=t1,t9`)).json()) as { scores: Array<{ comment: string }> };
  expect(one.scores.map((item) => item.comment)).toEqual(["Wrong order"]);

  expect((await send(`/api/v1/ai-scores/${ws}/${score.id}`, "DELETE")).status).toBe(204);
  expect((await send(`/api/v1/ai-scores/${ws}/${score.id}`, "DELETE")).status).toBe(404);
  const events = await sentEvents(env, "ai_score.created", "ai_score.deleted");
  expect(events).toHaveLength(3);
  // What a person wrote stays out of the audit trail.
  expect(JSON.stringify(events)).not.toContain("Wrong order");
  done();
});

test("a workspace's own prices reach ingest, the most exact first, and are gone when deleted", async () => {
  const { env, send, ws, done } = await setup();
  const set = (model: string, input: number) => send(`/api/v1/ai-prices/${ws}`, "PUT", { model, input, output: 2 });
  await set("acme-*", 1);
  await set("acme-large", 3);
  expect((await set("acme-large", 4)).status).toBe(200);
  expect((await set("bad", -1)).status).toBe(400);
  const published = async () => (await env.KV.get(aiPricesKvKey(ws), "json")) as AiPriceOverride[] | null;
  expect((await published())?.map(({ model, input }) => [model, input])).toEqual([
    ["acme-large", 4],
    ["acme-*", 1],
  ]);
  for (const model of ["acme-*", "acme-large"]) expect((await send(`/api/v1/ai-prices/${ws}?model=${encodeURIComponent(model)}`, "DELETE")).status).toBe(204);
  expect(await published()).toBeNull();
  done();
});

test("a member can score but not change prices", async () => {
  const { env, ada, ws, done } = await setup();
  const bob = await testMember(env, app, { email: "bob@example.com", name: "Bob", workspace: ada.workspace });
  expect((await bob.send(`/api/v1/ai-scores/${ws}`, "POST", { name: "thumbs", value: 1, traceId: "t" })).status).toBe(201);
  expect((await bob.send(`/api/v1/ai-prices/${ws}`, "PUT", { model: "m", input: 1, output: 1 })).status).toBe(403);
  done();
});
