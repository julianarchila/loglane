import { expect, test } from "bun:test";
import released from "../../../packages/cli/package.json";
import { app } from "./app";
import type { Bindings } from "./bindings";
import { sentEvents, testCtx, testEnv, testMember } from "./test-env";

const call = (e: Bindings, path: string, init: RequestInit = {}) => app.request(`https://logs.example.com${path}`, init, e, testCtx);

test("without a session the API refuses requests", async () => {
  const e = testEnv();
  const { workspace } = await testMember(e, app);
  const res = await call(e, `/api/v1/settings/${workspace.id}`);
  expect(res.status).toBe(401);
  expect(await res.json()).toMatchObject({ reason: "unauthenticated" });
});

test("a session cookie opens the management API of the member's workspace", async () => {
  const e = testEnv();
  const ada = await testMember(e, app);
  const ws = ada.workspace.id;
  const created = await ada.send(`/api/v1/telemetry-tokens/${ws}`, "POST", { name: "prod" });
  expect(created.status).toBe(201);
  const { secret } = (await created.json()) as { secret: string };
  expect(secret.startsWith("lli_")).toBe(true);

  const settings = (await (await ada.send(`/api/v1/settings/${ws}`)).json()) as {
    endpoints: { events: string };
    counts: { ingestTokens: number };
    member: { position: string; scopes: string[] };
  };
  expect(settings.endpoints.events).toBe("https://events.logs.example.com");
  expect(settings.counts.ingestTokens).toBe(1);
  expect(settings.member.position).toBe("owner");
  expect(Object.keys(settings)).not.toContain("caller");
});

test("another workspace's settings answer 403 Workspace not found", async () => {
  const e = testEnv();
  const ada = await testMember(e, app);
  const bob = await testMember(e, app, { email: "bob@example.com", name: "Bob" });
  const res = await bob.send(`/api/v1/settings/${ada.workspace.id}`);
  expect(res.status).toBe(403);
  expect(((await res.json()) as { message: string }).message).toBe("Workspace not found");
});

test("a cross-origin write with a session cookie is refused", async () => {
  const e = testEnv();
  const ada = await testMember(e, app);
  const res = await call(e, `/api/v1/telemetry-tokens/${ada.workspace.id}`, {
    method: "POST",
    headers: { cookie: ada.cookie, origin: "https://evil.example.com", "content-type": "application/json" },
    body: JSON.stringify({ name: "x" }),
  });
  expect(res.status).toBe(403);
});

test("an API key can query and manage ingest tokens in its workspace, but not API keys", async () => {
  const e = testEnv();
  const ada = await testMember(e, app);
  const ws = ada.workspace.id;
  const created = (await (await ada.send(`/api/v1/api-keys/${ws}`, "POST", { name: "ci" })).json()) as { secret: string };
  const headers = { authorization: `Bearer ${created.secret}`, "content-type": "application/json" };
  expect((await call(e, `/api/v1/telemetry-tokens/${ws}`, { headers })).status).toBe(200);
  const ingest = await call(e, `/api/v1/telemetry-tokens/${ws}`, { method: "POST", headers, body: JSON.stringify({ name: "from-ci" }) });
  expect(ingest.status).toBe(201);

  // Keys cannot list or mint keys, so a leaked key cannot make more.
  expect((await call(e, `/api/v1/api-keys/${ws}`, { headers })).status).toBe(403);
  expect((await call(e, `/api/v1/api-keys/${ws}`, { method: "POST", headers, body: JSON.stringify({ name: "more" }) })).status).toBe(403);

  const settings = (await (await call(e, `/api/v1/settings/${ws}`, { headers })).json()) as { auth: { method: string } };
  expect(settings.auth.method).toBe("api-key");

  const bad = await call(e, `/api/v1/telemetry/${ws}/query`, { method: "POST", headers, body: JSON.stringify({ view: "events" }) });
  expect(bad.status).toBe(400);
});

test("the OpenAPI document describes the query API", async () => {
  const doc = (await (await call(testEnv(), "/api/openapi.json")).json()) as { paths: Record<string, unknown> };
  expect(Object.keys(doc.paths)).toEqual(
    expect.arrayContaining(["/api/v1/telemetry/{workspaceId}/query", "/api/v1/telemetry/{workspaceId}/keys", "/api/v1/telemetry/{workspaceId}/values"]),
  );
});

test("the OpenAPI document carries the released version", async () => {
  const doc = (await (await call(testEnv(), "/api/openapi.json")).json()) as { info: { version: string } };
  expect(doc.info.version).toBe(released.version);
});

test("the reference page draws the OpenAPI document of the deployment serving it", async () => {
  const doc = (await (await call(testEnv(), "/api/openapi.json")).json()) as { servers: Array<{ url: string; description: string }> };
  expect(doc.servers).toEqual([{ url: "/", description: "This deployment" }]);
  const page = await call(testEnv(), "/api/reference");
  expect(page.status).toBe(200);
  expect(page.headers.get("content-type")).toContain("text/html");
  expect(await page.text()).toContain("/api/openapi.json");
});

test("without Cloudflare credentials a query says what is missing instead of failing upstream", async () => {
  const e = testEnv({ CLOUDFLARE_ACCOUNT_ID: "", BASIN_SQL_TOKEN: "" } as Partial<Bindings>);
  const ada = await testMember(e, app);
  const ws = ada.workspace.id;
  const query = { view: "events", timeframe: { from: 0, to: 60_000 }, parameters: {} };
  const res = await ada.send(`/api/v1/telemetry/${ws}/query`, "POST", query);
  expect(res.status).toBe(503);
  const { message } = (await res.json()) as { message: string };
  expect(message).toContain("Querying is not set up");
  expect(message).toContain("BASIN_SQL_TOKEN");
  const health = await ada.send(`/api/v1/ingestion/${ws}`);
  expect(health.status).toBe(503);
});

test("each telemetry read is an internal event with its kind, datasets and window, failed ones too", async () => {
  const e = testEnv({ CLOUDFLARE_ACCOUNT_ID: "", BASIN_SQL_TOKEN: "" } as Partial<Bindings>);
  const ada = await testMember(e, app);
  const ws = ada.workspace.id;
  await ada.send(`/api/v1/telemetry/${ws}/query`, "POST", { view: "events", timeframe: { from: 0, to: 60_000 }, parameters: { datasets: ["shop"] } });
  await ada.send(`/api/v1/ingestion/${ws}`);
  const events = await sentEvents(e, "telemetry.query_executed");
  expect(events.map((event) => [event.data.kind, event.data.ok])).toEqual([
    ["query", false],
    ["ingestion", false],
  ]);
  expect(events[0]).toMatchObject({
    workspaceId: ws,
    origin: "web",
    actor: { type: "user", id: ada.user.id },
    resource: { type: "workspace", id: ws },
    data: { datasets: ["shop"], view: "events", timeframeMs: 60_000 },
  });
  expect(events[0]?.data.error).toContain("Querying is not set up");
  expect(events[1]?.data.view).toBe("1d");
});

test("SQL is refused before it runs when it names another table, and needs telemetry:read", async () => {
  const e = testEnv({ CLOUDFLARE_ACCOUNT_ID: "account", BASIN_SQL_TOKEN: "token", ANALYTICS_ENGINE_API_TOKEN: "token" } as Partial<Bindings>);
  const ada = await testMember(e, app);
  const path = `/api/v1/telemetry/${ada.workspace.id}/sql`;
  const body = { query: "SELECT * FROM canary_table", timeframe: { from: 0, to: 60_000 } };
  const refused = await ada.send(path, "POST", body);
  expect(refused.status).toBe(400);
  expect(await refused.json()).toMatchObject({ data: { code: "invalid_sql" } });
  const bob = await testMember(e, app, { email: "bob@example.com", name: "Bob" });
  expect((await bob.send(path, "POST", body)).status).toBe(403);
  const events = await sentEvents(e, "telemetry.query_executed");
  expect(events.map((event) => [event.data.kind, event.data.ok, event.data.error])).toEqual([["sql", false, "invalid_sql"]]);
  expect(JSON.stringify(events)).not.toContain("canary");
});
