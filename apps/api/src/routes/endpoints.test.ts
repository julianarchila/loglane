import { afterEach, expect, test } from "bun:test";
import type { fakeAlertNamespace } from "../../../../packages/durable-alerts/test/fake-namespace";
import type { QueryResult } from "@loglane/telemetry/query";
import type { AlertMessage } from "../alerts/delivery";
import { type AlertDeps, consumeAlertTicks } from "../alerts/scheduler";
import { app } from "../app";
import { sentEvents, testEnv, testMember } from "../test-env";
import { setAlertDepsForTests } from "./alerts";

type Result = { at: number; ok: boolean; status: number; error: string | null; conditions: { condition: string; ok: boolean; actual: string | null }[] };
type Endpoint = { id: string; url: string; status: string; version: number; results: Result[]; uptime: { day: number | null }; conditions: string[] };

afterEach(() => setAlertDepsForTests(null));

// A member of a fresh workspace, and a site whose answers the test sets.
async function setup() {
  const env = testEnv();
  const ada = await testMember(env, app);
  const base = `/api/v1/alerts/${ada.workspace.id}`;
  const send = (path: string, method = "GET", body?: unknown) => ada.send(`${base}${path}`, method, body);
  const site = { answer: async (): Promise<Response> => Response.json({ status: "UP" }), calls: 0 };
  const sent: AlertMessage[] = [];
  const deps: AlertDeps = {
    query: async () => ({}) as QueryResult,
    deliver: async (_env, _ws, _destination, message) => {
      sent.push(message);
      return { ok: true, status: 200, error: null, attempts: 1 };
    },
    fetch: (async () => {
      site.calls++;
      return site.answer();
    }) as unknown as typeof fetch,
  };
  setAlertDepsForTests(() => deps);
  const namespace = env.DurableAlert as unknown as ReturnType<typeof fakeAlertNamespace>;
  const tick = async (id: string, at: number) => {
    const message = { body: { workspaceId: ada.workspace.id, alertId: id, kind: "endpoint", at }, ack: () => {}, retry: () => {} };
    await consumeAlertTicks(env, [message], { now: at, deps: () => deps });
  };
  const get = async (id: string) => (await (await send(`/endpoints/${id}`)).json()) as { endpoint: Endpoint; hours: { checks: number; passed: number }[] };
  const create = async (body: object) => (await (await send("/endpoints", "POST", body)).json()) as Endpoint;
  return { env, ada, send, site, sent, tick, namespace, get, create };
}

const MIN = 60_000;

test("an endpoint is created pending, scheduled on its interval and queued straight away", async () => {
  const { env, ada, send, namespace, create } = await setup();
  const endpoint = await create({ name: "API", group: "core", url: "https://api.example.com/health", conditions: ["[STATUS] == 200", "[BODY].status == UP"], intervalSeconds: 30 });
  expect(endpoint).toMatchObject({ status: "pending", results: [], uptime: { day: null }, version: 1 });
  expect(namespace.objects.get(`${ada.workspace.id}:${endpoint.id}`)?.timing).toEqual({ every: 30, now: true });
  expect(namespace.ticks).toMatchObject([{ alertId: endpoint.id, kind: "endpoint" }]);
  expect(((await (await send("/endpoints")).json()) as { endpoints: Endpoint[] }).endpoints).toHaveLength(1);
  expect(await sentEvents(env, "endpoint.created")).toHaveLength(1);
});

test("what cannot be checked is refused", async () => {
  const { send } = await setup();
  for (const body of [
    { name: "x", url: "ftp://example.com" },
    { name: "x", url: "https://user:secret@example.com" },
    { name: "x", url: "https://example.com", conditions: ["[STATUS]==200"] },
    { name: "x", url: "https://example.com", conditions: ["[CERTIFICATE_EXPIRATION] > 48h"] },
    { name: "x", url: "https://example.com", intervalSeconds: 5 },
  ])
    expect([body, (await send("/endpoints", "POST", body)).status]).toEqual([body, 400]);
});

test("enough failures in a row open one incident and notify; enough passes resolve it", async () => {
  const { send, site, sent, tick, get, create } = await setup();
  const { destination } = (await (await send("/destinations", "POST", { type: "slack", name: "Slack", url: "https://hooks.slack.com/services/x" })).json()) as {
    destination: { id: string };
  };
  const { id } = await create({
    name: "API",
    url: "https://api.example.com/",
    conditions: ["[STATUS] == 200"],
    failureThreshold: 2,
    successThreshold: 2,
    destinationIds: [destination.id],
  });
  const incidents = async () => ((await (await send(`/incidents?sourceKind=endpoint&sourceId=${id}`)).json()) as { incidents: { status: string; title: string }[] }).incidents;
  const t0 = Date.now() - 20 * MIN;
  await tick(id, t0);
  site.answer = async () => new Response("no", { status: 503 });
  await tick(id, t0 + MIN);
  expect(await incidents()).toEqual([]);
  await tick(id, t0 + 2 * MIN);
  // The queue delivered this one twice.
  await tick(id, t0 + 2 * MIN);
  expect(await incidents()).toMatchObject([{ status: "open", title: "API" }]);
  await tick(id, t0 + 3 * MIN);
  expect(sent.map((message) => message.event)).toEqual(["incident.opened"]);
  expect(sent[0]?.source).toMatchObject({ kind: "endpoint", reason: "[STATUS] == 200 (was 503)" });

  site.answer = async () => new Response("ok");
  await tick(id, t0 + 4 * MIN);
  expect(await incidents()).toMatchObject([{ status: "open" }]);
  await tick(id, t0 + 5 * MIN);
  expect(await incidents()).toMatchObject([{ status: "resolved" }]);
  expect(sent.map((message) => message.event)).toEqual(["incident.opened", "incident.resolved"]);

  const { endpoint, hours } = await get(id);
  expect(endpoint.status).toBe("up");
  expect(endpoint.results.map((result) => result.ok)).toEqual([true, false, false, false, true, true]);
  expect(endpoint.uptime.day).toBeCloseTo(0.5);
  expect(hours.reduce((sum, hour) => sum + hour.checks, 0)).toBe(6);
});

test("an incident resolved by hand stays quiet while the endpoint still fails", async () => {
  const { send, site, tick, create } = await setup();
  site.answer = async () => new Response("", { status: 500 });
  const { id } = await create({ name: "API", url: "https://api.example.com/", failureThreshold: 1 });
  const open = async () => ((await (await send("/incidents?status=open")).json()) as { incidents: { id: string }[] }).incidents;
  const now = Date.now();
  await tick(id, now);
  const [incident] = await open();
  expect((await send(`/incidents/${incident?.id}/resolve`, "POST")).status).toBe(200);
  await tick(id, now + MIN);
  expect(await open()).toEqual([]);
});

test("no answer is a failed check, only the latest 100 results are kept, and uptime remembers the rest", async () => {
  const { site, tick, get, create } = await setup();
  const { id } = await create({ name: "API", url: "https://api.example.com/" });
  site.answer = async () => {
    throw new Error("connection refused");
  };
  const t0 = Date.now() - 200 * MIN;
  await tick(id, t0);
  expect((await get(id)).endpoint.results[0]).toMatchObject({ ok: false, status: 0, error: "connection refused" });
  site.answer = async () => new Response("ok");
  for (let i = 1; i <= 109; i++) await tick(id, t0 + i * MIN);
  const { endpoint } = await get(id);
  expect(endpoint.results).toHaveLength(100);
  expect(endpoint.results.every((result) => result.ok)).toBe(true);
  expect(endpoint.uptime.day).toBeCloseTo(109 / 110);
});

test("check now records a check; a test does not", async () => {
  const { send, site, create, get } = await setup();
  const endpoint = await create({ name: "API", url: "https://api.example.com/" });
  expect(((await (await send(`/endpoints/${endpoint.id}/check`, "POST")).json()) as Endpoint).results).toHaveLength(1);
  const tested = (await (await send("/endpoints/test", "POST", { url: "https://api.example.com/", conditions: ["[BODY].status == DOWN"] })).json()) as Result;
  expect(tested).toMatchObject({ ok: false, conditions: [{ actual: "UP" }] });
  expect(site.calls).toBe(2);
  expect((await get(endpoint.id)).endpoint.results).toHaveLength(1);
});

test("changing what is asked starts over; disabling resolves its incident and stops checks; deleting forgets it", async () => {
  const { ada, send, site, tick, create, get, namespace } = await setup();
  site.answer = async () => new Response("", { status: 500 });
  const { id } = await create({ name: "API", url: "https://api.example.com/", failureThreshold: 1 });
  await tick(id, Date.now());
  expect((await get(id)).endpoint.status).toBe("down");
  expect((await send(`/endpoints/${id}`, "PATCH", { version: 1, url: "https://new.example.com/" })).status).toBe(200);
  expect((await get(id)).endpoint.status).toBe("pending");
  expect((await send(`/endpoints/${id}`, "PATCH", { version: 1, name: "Old" })).status).toBe(409);
  expect((await send(`/endpoints/${id}`, "PATCH", { version: 2, enabled: false })).status).toBe(200);
  expect(((await (await send("/incidents?status=open")).json()) as { incidents: unknown[] }).incidents).toEqual([]);
  expect((await send(`/endpoints/${id}/check`, "POST")).status).toBe(409);
  expect((await send(`/endpoints/${id}`, "DELETE")).status).toBe(200);
  expect((await send(`/endpoints/${id}`)).status).toBe(404);
  expect(namespace.objects.get(`${ada.workspace.id}:${id}`)?.timing).toBeNull();
});

test("conditions joined with or need only one to hold, and switching back starts the check over", async () => {
  const { send, site, create, get } = await setup();
  const url = "https://api.example.com/";
  const conditions = ["[STATUS] == 200", "[BODY].status == UP"];
  const endpoint = (await create({ name: "API", url, conditions, conditionCombination: "or" })) as Endpoint & { conditionCombination: string };
  expect(endpoint.conditionCombination).toBe("or");
  expect(((await (await send(`/endpoints/${endpoint.id}/check`, "POST")).json()) as Endpoint).status).toBe("up");
  site.answer = async () => Response.json({ status: "DOWN" }, { status: 200 });
  expect(((await (await send(`/endpoints/${endpoint.id}/check`, "POST")).json()) as Endpoint).status).toBe("up");
  site.answer = async () => Response.json({ status: "DOWN" }, { status: 500 });
  expect(await (await send("/endpoints/test", "POST", { url, conditions, conditionCombination: "or" })).json()).toMatchObject({ ok: false });
  expect((await send(`/endpoints/${endpoint.id}`, "PATCH", { version: 1, conditionCombination: "and" })).status).toBe(200);
  expect((await get(endpoint.id)).endpoint).toMatchObject({ status: "pending", conditions, conditionCombination: "and" });
  expect((await send("/endpoints", "POST", { name: "x", url, conditionCombination: "xor" })).status).toBe(400);
});

test("without a combination every condition must hold", async () => {
  const { send, create } = await setup();
  const endpoint = await create({ name: "API", url: "https://api.example.com/", conditions: ["[STATUS] == 200", "[BODY].status == ok"] });
  expect(endpoint).toMatchObject({ conditionCombination: "and" });
  expect(((await (await send(`/endpoints/${endpoint.id}/check`, "POST")).json()) as Endpoint).status).toBe("down");
});
