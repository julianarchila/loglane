import { expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { buildRegistry } from "./commands";
import { ExitCode } from "./errors";
import { main } from "./main";
import { writeConfigFile } from "./profiles";
import { renderCommandHelp } from "./registry";
import { styles } from "./output";
import { fakeDeps, fakeFetch } from "./test/fakes";

const URL = "https://loglane.example.com";
const WS = "ws_acme";
const WORKSPACES = { workspaces: [{ id: WS, slug: "acme", name: "Acme", position: "owner", createdAt: 0 }] };
const configOf = (home: string) => join(home, ".config", "loglane", "config.json");

test("--help lists the commands; every command has help with examples", async () => {
  const deps = fakeDeps();
  expect(await main(["--help"], deps)).toBe(0);
  expect(deps.out()).toContain("markers");
  expect(deps.out()).toContain("Not logged in");
  for (const command of buildRegistry().commands()) {
    expect(command.examples?.length, command.name).toBeGreaterThan(0);
    expect(renderCommandHelp(command, styles(false))).toContain(`loglane ${command.name}`);
  }
  const group = fakeDeps();
  expect(await main(["alerts", "rules"], group)).toBe(0);
  expect(group.out()).toContain("alerts rules create");
});

test("an unknown command is a usage error with a suggestion", async () => {
  const deps = fakeDeps();
  expect(await main(["dashbords", "list"], deps)).toBe(ExitCode.USAGE);
  expect(deps.err()).toContain("loglane dashboards");
});

test("API commands need a login", async () => {
  const deps = fakeDeps({ env: { LOGLANE_URL: URL } });
  expect(await main(["queries", "list"], deps)).toBe(ExitCode.AUTH);
  expect(deps.err()).toContain("loglane login");
});

test("markers create works from CI with only env vars, and adds the run", async () => {
  const { fetch, calls } = fakeFetch({
    "GET /api/v1/workspaces": { body: WORKSPACES },
    [`POST /api/v1/markers/${WS}`]: (call) => ({ status: 201, body: { marker: { id: "mrk_1", ...(call.body as object) } } }),
  });
  const deps = fakeDeps({
    fetch,
    env: { LOGLANE_URL: URL, LOGLANE_API_KEY: "llk_ci", GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "acme/api", GITHUB_RUN_ID: "42", GITHUB_SHA: "abc123" },
  });
  expect(await main(["markers", "create", "--name", "deploy v1.2", "--type", "deployment", "--service", "api", "--meta", "env=prod"], deps)).toBe(0);
  // With no workspace given, the key is asked for its own.
  expect(calls[0]?.url).toBe(`${URL}/api/v1/workspaces`);
  expect(calls[1]?.url).toBe(`${URL}/api/v1/markers/${WS}`);
  expect(calls[1]?.headers.authorization).toBe("Bearer llk_ci");
  expect(calls[1]?.body).toEqual({
    name: "deploy v1.2",
    type: "deployment",
    service: "api",
    url: "https://github.com/acme/api/actions/runs/42",
    source: "github-actions",
    repository: "acme/api",
    commit: "abc123",
    metadata: { env: "prod" },
  });
  expect(JSON.parse(deps.out()).marker.id).toBe("mrk_1");
});

test("markers create --url is the marker's link, not the Loglane origin", async () => {
  const { fetch, calls } = fakeFetch({ [`POST /api/v1/markers/${WS}`]: { status: 201, body: { marker: { id: "mrk_1", name: "x" } } } });
  const deps = fakeDeps({ fetch, env: { LOGLANE_URL: URL, LOGLANE_API_KEY: "llk_ci", LOGLANE_WORKSPACE: WS } });
  expect(await main(["markers", "create", "--name", "x", "--url", "https://ci.example.com/run/1", "--no-ci"], deps)).toBe(0);
  expect(calls[0]?.url).toBe(`${URL}/api/v1/markers/${WS}`);
  expect((calls[0]?.body as { url?: string } | undefined)?.url).toBe("https://ci.example.com/run/1");
});

test("markers create sends the release flags, which win over the CI's values", async () => {
  const { fetch, calls } = fakeFetch({ [`POST /api/v1/markers/${WS}`]: { status: 201, body: { marker: { id: "mrk_1", name: "x" } } } });
  const deps = fakeDeps({
    fetch,
    env: { LOGLANE_URL: URL, LOGLANE_API_KEY: "llk_ci", LOGLANE_WORKSPACE: WS, GITLAB_CI: "true", CI_COMMIT_SHA: "fromci", CI_COMMIT_REF_NAME: "main" },
  });
  const argv = [
    "markers",
    "create",
    "--name",
    "x",
    "--environment",
    "production",
    "--release",
    "v1.4.2",
    "--commit",
    "abc",
    "--status",
    "succeeded",
    "--tag",
    "eu",
    "--tag",
    "canary",
  ];
  expect(await main(argv, deps)).toBe(0);
  expect(calls[0]?.body).toEqual({
    name: "x",
    environment: "production",
    release: "v1.4.2",
    commit: "abc",
    ref: "main",
    status: "succeeded",
    tags: ["eu", "canary"],
    source: "gitlab",
  });
});

test("markers create refuses an unknown --status", async () => {
  const deps = fakeDeps({ env: { LOGLANE_URL: URL, LOGLANE_API_KEY: "llk_ci" } });
  expect(await main(["markers", "create", "--name", "x", "--status", "done"], deps)).toBe(ExitCode.USAGE);
  expect(deps.err()).toContain("rolled_back");
});

test("--workspace takes a slug, looked up once, and ingest tokens live under the workspace", async () => {
  const { fetch, calls } = fakeFetch({
    "GET /api/v1/workspaces/by-slug/acme": { body: WORKSPACES.workspaces[0] },
    [`POST /api/v1/telemetry-tokens/${WS}`]: (call) => ({ status: 201, body: { token: { id: "tok_1", ...(call.body as object) }, secret: "lli_secret" } }),
  });
  const deps = fakeDeps({ fetch, env: { LOGLANE_URL: URL, LOGLANE_API_KEY: "llk_x" } });
  expect(await main(["tokens", "create", "web", "--workspace", "acme", "--json"], deps)).toBe(0);
  expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /api/v1/workspaces/by-slug/acme", `POST /api/v1/telemetry-tokens/${WS}`]);
  expect(JSON.parse(deps.out()).secret).toBe("lli_secret");

  const missing = fakeDeps({ fetch, env: { LOGLANE_URL: URL, LOGLANE_API_KEY: "llk_x", LOGLANE_WORKSPACE: "other" } });
  expect(await main(["tokens", "list", "--output", "text"], missing)).toBe(ExitCode.USAGE);
  expect(missing.err()).toContain('No workspace "other"');
});

test("API keys are not managed from the CLI", async () => {
  const deps = fakeDeps({ env: { LOGLANE_URL: URL, LOGLANE_API_KEY: "llk_x" } });
  expect(await main(["api-keys", "list"], deps)).toBe(ExitCode.USAGE);
});

test("api fills {workspaceId} in the path", async () => {
  const { fetch, calls } = fakeFetch({ [`GET /api/v1/issues/${WS}`]: { body: { issues: [] } } });
  const deps = fakeDeps({ fetch, env: { LOGLANE_URL: URL, LOGLANE_API_KEY: "llk_x", LOGLANE_WORKSPACE: WS } });
  expect(await main(["api", "GET", "/api/v1/issues/{workspaceId}", "--query", "status=open"], deps)).toBe(0);
  expect(calls[0]?.url).toBe(`${URL}/api/v1/issues/${WS}?status=open`);
});

test("server errors show the server's message, as JSON with --json", async () => {
  const { fetch } = fakeFetch({ [`GET /api/v1/queries/${WS}/qry_1`]: { status: 404, body: { message: "No saved query qry_1." } } });
  const deps = fakeDeps({ fetch, env: { LOGLANE_URL: URL, LOGLANE_API_KEY: "llk_x", LOGLANE_WORKSPACE: WS } });
  expect(await main(["queries", "get", "qry_1", "--json"], deps)).toBe(ExitCode.GENERAL);
  expect(JSON.parse(deps.err()).error).toMatchObject({ message: "No saved query qry_1.", status: 404 });
});

test("updates send the current version", async () => {
  const { fetch, calls } = fakeFetch({
    [`GET /api/v1/issues/${WS}/iss_1`]: { body: { id: "iss_1", version: 7, status: "open" } },
    [`PATCH /api/v1/issues/${WS}/iss_1`]: (call) => ({ body: { id: "iss_1", exceptionType: "TypeError", ...(call.body as object) } }),
  });
  const deps = fakeDeps({ fetch, env: { LOGLANE_URL: URL, LOGLANE_API_KEY: "llk_x", LOGLANE_WORKSPACE: WS }, stdoutTTY: false });
  expect(await main(["issues", "resolve", "iss_1", "--output", "text"], deps)).toBe(0);
  expect(calls[1]?.body).toEqual({ status: "resolved", version: 7 });
  expect(deps.out()).toBe("TypeError: resolved\n");
});

test("query builds the request from flags and prints a table in text mode", async () => {
  const { fetch, calls } = fakeFetch({
    [`POST /api/v1/telemetry/${WS}/query`]: {
      body: {
        run: { view: "calculations" },
        statistics: { elapsed: 12, engine: "lake" },
        calculations: [
          {
            alias: "count",
            calculation: "count",
            aggregates: [{ value: 42, count: 42, interval: 0, sampleInterval: 0, groups: [{ key: "$metadata.service", value: "api" }] }],
            series: [],
          },
        ],
      },
    },
  });
  const deps = fakeDeps({ fetch, env: { LOGLANE_URL: URL, LOGLANE_API_KEY: "llk_x", LOGLANE_WORKSPACE: WS }, stdoutTTY: true });
  expect(await main(["query", "--calc", "count", "--group-by", "$metadata.service", "--last", "15m", "--no-color"], deps)).toBe(0);
  expect((calls[0]?.body as { view?: string } | undefined)?.view).toBe("calculations");
  expect(deps.out()).toContain("$METADATA.SERVICE");
  expect(deps.out()).toMatch(/api\s+42\s+42/);
});

test("login runs the device flow, saves the key owner-only and verifies it", async () => {
  let polls = 0;
  const { fetch, calls } = fakeFetch({
    "POST /api/v1/cli/sessions": {
      status: 201,
      body: { deviceCode: "dev_1", userCode: "WXYZ-1234", verificationUrl: `${URL}/cli/WXYZ-1234`, expiresAt: Date.now() + 600_000, interval: 1 },
    },
    "POST /api/v1/cli/sessions/token": () =>
      ++polls < 2
        ? { status: 428, body: { message: "Pending", data: { code: "authorization_pending" } } }
        : { body: { apiKey: "llk_minted", keyId: "key_9", name: "loglane-cli on test-host", workspaceId: WS, workspaceSlug: "acme", workspaceName: "Acme" } },
    [`GET /api/v1/settings/${WS}`]: (call) =>
      call.headers.authorization === "Bearer llk_minted" ? { body: { member: { position: "owner", scopes: [] } } } : { status: 401, body: {} },
  });
  const opened: string[] = [];
  const deps = fakeDeps({ fetch, now: () => Date.now(), openBrowser: (u) => opened.push(u) > 0 });
  deps.env.XDG_CONFIG_HOME = join(deps.home, ".config");
  expect(await main(["login", "--url", "loglane.example.com", "--output", "text"], deps)).toBe(0);
  expect(calls[0]?.body).toEqual({ clientName: "loglane-cli on test-host" });
  expect(deps.err()).toContain("WXYZ-1234");
  expect(opened).toEqual([]);
  expect(deps.out()).toContain(`Logged in to ${URL} as key loglane-cli on test-host in workspace Acme (acme)`);
  const path = configOf(deps.home);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
    currentProfile: "default",
    profiles: {
      default: { url: URL, apiKey: "llk_minted", keyId: "key_9", name: "loglane-cli on test-host", workspaceId: WS, workspaceSlug: "acme", workspaceName: "Acme" },
    },
  });
});

test("login --api-key verifies and saves without a browser; whoami and logout use it", async () => {
  const { fetch, calls } = fakeFetch({
    "GET /api/v1/workspaces": { body: WORKSPACES },
    [`GET /api/v1/settings/${WS}`]: { body: { auth: { method: "api-key", user: { id: "usr_1", email: "jo@acme.dev" } }, member: { position: "admin", scopes: [] } } },
  });
  const deps = fakeDeps({ fetch });
  deps.env.XDG_CONFIG_HOME = join(deps.home, ".config");
  expect(await main(["login", "--url", URL, "--api-key", "llk_given", "--output", "text"], deps)).toBe(0);
  expect(deps.out()).toContain("as jo@acme.dev in workspace Acme (acme)");
  expect(JSON.parse(readFileSync(configOf(deps.home), "utf8")).profiles.default).toMatchObject({ workspaceId: WS, workspaceSlug: "acme" });

  // The saved workspace is used as is: no lookup.
  const who = fakeDeps({ fetch, home: deps.home, env: deps.env });
  const before = calls.length;
  expect(await main(["whoami", "--json"], who)).toBe(0);
  expect(calls.slice(before).map((c) => c.path)).toEqual([`/api/v1/settings/${WS}`]);
  expect(JSON.parse(who.out())).toMatchObject({ url: URL, keySource: "profile", workspaceId: WS, user: "jo@acme.dev", position: "admin", authenticated: true });

  const out = fakeDeps({ home: deps.home, env: deps.env });
  expect(await main(["logout", "--output", "text"], out)).toBe(0);
  expect(out.out()).toContain(`${URL}/acme/settings/api-keys`);
  expect(JSON.parse(readFileSync(configOf(deps.home), "utf8")).profiles.default).toEqual({ url: URL });
});

test("ingest send posts to the events endpoint with the ingest token, no API key", async () => {
  const { fetch, calls } = fakeFetch({ "POST /v1/app/worker": { status: 202, body: { message: "Request Accepted" } } });
  const deps = fakeDeps({ fetch, env: { LOGLANE_INGEST_TOKEN: "lli_tok", LOGLANE_INGEST_URL: "https://events.loglane.example.com" } });
  expect(await main(["ingest", "send", "--dataset", "app", "--service", "worker", '[{"message":"a"},{"message":"b"}]', "--output", "text"], deps)).toBe(0);
  expect(calls[0]?.url).toBe("https://events.loglane.example.com/v1/app/worker");
  expect(calls[0]?.headers.authorization).toBe("Bearer lli_tok");
  expect(deps.out()).toBe("Sent 2 events to app\n");
});

test("a profile flag selects stored credentials", async () => {
  const { fetch, calls } = fakeFetch({ "GET /api/v1/datasets/ws_b": { body: { datasets: [] } } });
  const deps = fakeDeps({ fetch });
  deps.env.XDG_CONFIG_HOME = join(deps.home, ".config");
  writeConfigFile(configOf(deps.home), {
    currentProfile: "a",
    profiles: { a: { url: "https://a.example.com", apiKey: "llk_a", workspaceId: "ws_a" }, b: { url: "https://b.example.com", apiKey: "llk_b", workspaceId: "ws_b" } },
  });
  expect(await main(["datasets", "list", "--profile", "b", "--json"], deps)).toBe(0);
  expect(calls[0]?.url).toBe("https://b.example.com/api/v1/datasets/ws_b");
  expect(calls[0]?.headers.authorization).toBe("Bearer llk_b");
});

test("lists show enabled or disabled, not yes or no", async () => {
  const { fetch } = fakeFetch({
    [`GET /api/v1/alerts/${WS}/destinations`]: () => ({
      status: 200,
      body: {
        destinations: [
          { id: "dst_1", name: "Ops", type: "email", enabled: true, disabledAt: null, config: { to: ["ops@example.com"] }, lastDeliveryAt: null, lastDeliveryError: null },
          {
            id: "dst_2",
            name: "Old",
            type: "email",
            enabled: false,
            disabledAt: 1_800_000_000_000,
            config: { to: ["old@example.com"] },
            lastDeliveryAt: null,
            lastDeliveryError: null,
          },
        ],
      },
    }),
  });
  const deps = fakeDeps({ fetch, env: { LOGLANE_URL: URL, LOGLANE_API_KEY: "llk_x", LOGLANE_WORKSPACE: WS } });
  expect(await main(["alerts", "destinations", "list", "--output", "text"], deps)).toBe(0);
  expect(deps.out()).toContain("STATE");
  expect(deps.out()).toMatch(/Ops .*enabled/);
  expect(deps.out()).toMatch(/Old .*disabled/);
});

test("each API command is reported with its flag names, outcome and duration, and says it is the CLI", async () => {
  const { fetch, calls } = fakeFetch({
    "GET /api/v1/workspaces": { body: WORKSPACES },
    [`POST /api/v1/markers/${WS}`]: (call) => ({ status: 201, body: { marker: { id: "mrk_1", ...(call.body as object) } } }),
  });
  const reports: unknown[] = [];
  const deps = { ...fakeDeps({ fetch, env: { LOGLANE_URL: URL, LOGLANE_API_KEY: "llk_ci" } }), reportCommand: async (_ctx: unknown, report: unknown) => void reports.push(report) };
  expect(await main(["markers", "create", "--name", "deploy v1.2", "--type", "deployment"], deps)).toBe(0);
  expect(reports).toEqual([{ command: "markers create", flags: ["name", "type"], ok: true, durationMs: expect.any(Number) }]);
  expect(calls[1]?.headers["x-loglane-client"]).toBe("cli");
});

test("sql sends the query and its window, from an argument or stdin, and says when rows were cut", async () => {
  const body = { columns: [{ name: "service", type: "string" }], rows: [{ service: "checkout" }], rowCount: 1, limit: 1, limitReached: true };
  const { fetch, calls } = fakeFetch({ [`POST /api/v1/telemetry/${WS}/sql`]: { body } });
  const env = { LOGLANE_URL: URL, LOGLANE_API_KEY: "llk_x", LOGLANE_WORKSPACE: WS };
  const text = fakeDeps({ fetch, env, stdoutTTY: true });
  expect(await main(["sql", "SELECT service FROM events LIMIT 1", "--last", "1h", "--dataset", "prod"], text)).toBe(0);
  const sent = calls[0]?.body as { query: string; timeframe: { from: number; to: number }; datasets: string[] };
  expect(sent).toMatchObject({ query: "SELECT service FROM events LIMIT 1", datasets: ["prod"] });
  expect(sent.timeframe.to - sent.timeframe.from).toBe(3_600_000);
  expect(text.out()).toContain("checkout");
  expect(text.err()).toContain("Stopped at 1 rows");
  const piped = fakeDeps({ fetch, env, readStdin: async () => "SELECT 1 FROM events" });
  expect(await main(["sql", "-", "--json"], piped)).toBe(0);
  expect(calls[1]?.body).toMatchObject({ query: "SELECT 1 FROM events" });
  expect(JSON.parse(piped.out())).toEqual(body);
});
