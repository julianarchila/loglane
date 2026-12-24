import { beforeEach, expect, mock, test } from "bun:test";
import { createApiKey } from "@loglane/store/api-keys";
import { clearTelemetryTokenCache, createTelemetryToken } from "@loglane/store/telemetry-tokens";
import { createUser } from "@loglane/store/users";
import { createWorkspace } from "@loglane/store/workspaces";
import { fakeWorkspaceNamespace } from "../durable-workspaces/test/fake-namespace";
import { testD1 } from "../store/test/d1";
import { checkRateLimit, checkTelemetryToken, readToken, resolveDataset } from "./telemetry-tokens";

beforeEach(() => clearTelemetryTokenCache());

async function workspaceIn(db: D1Database, slug = "acme") {
  const user = await createUser({ DB: db }, { email: `${slug}@example.com`, source: "email", emailVerified: true, name: "Ada" });
  const workspace = await createWorkspace({ DB: db }, { name: slug, slug, ownerId: user.id });
  return { user, workspace };
}

const ingestRequest = (headers: Record<string, string>, query = "") => new Request(`https://events.example.com/v1/logs${query}`, { method: "POST", headers });

test("the token is read from the header, the query string or a bearer", () => {
  expect(readToken(ingestRequest({ "x-loglane-token": "a" }))).toBe("a");
  expect(readToken(ingestRequest({}, "?loglane-token=b"))).toBe("b");
  expect(readToken(ingestRequest({ authorization: "Bearer c" }))).toBe("c");
  expect(readToken(ingestRequest({}))).toBeNull();
});

test("a valid ingest token passes with its workspace, and an API key does not", async () => {
  const db = testD1();
  const { user, workspace } = await workspaceIn(db);
  const ingest = await createTelemetryToken({ DB: db }, { workspaceId: workspace.id, name: "prod", createdBy: user.id });
  const api = await createApiKey({ DB: db }, { workspaceId: workspace.id, ownerId: user.id, name: "read", scopes: [] });
  const checked = await checkTelemetryToken({ DB: db }, ingestRequest({ "x-loglane-token": ingest.secret }));
  expect(checked.token?.id).toBe(ingest.token.id);
  expect(checked.token?.workspaceId).toBe(workspace.id);
  expect((await checkTelemetryToken({ DB: db }, ingestRequest({ "x-loglane-token": api.secret }))).err?.status).toBe(401);
  expect((await checkTelemetryToken({ DB: db }, ingestRequest({}))).err?.status).toBe(401);
});

test("a store failure answers 503 so exporters retry", async () => {
  const broken = { prepare: () => ({ bind: () => ({ first: async () => Promise.reject(new Error("down")) }) }) } as unknown as D1Database;
  const result = await checkTelemetryToken({ DB: broken }, ingestRequest({ "x-loglane-token": `lli_${"a".repeat(48)}` }));
  expect(result.err?.status).toBe(503);
});

test("the rate limiter keys on the token and answers 429", async () => {
  const limit = mock(async () => ({ success: false }));
  const response = await checkRateLimit({ TOKEN_RATE_LIMITER: { limit } as unknown as RateLimit }, ingestRequest({ "x-loglane-token": "t" }));
  expect(response?.status).toBe(429);
  expect(limit).toHaveBeenCalledWith({ key: "t" });
  expect(await checkRateLimit({}, ingestRequest({ "x-loglane-token": "t" }))).toBeUndefined();
});

test("dataset labels are validated and lowercased", () => {
  expect(resolveDataset("Prod.API", "http")).toEqual({ slug: "prod.api" });
  expect(resolveDataset(undefined, "otel")).toEqual({ slug: "otel" });
  expect(resolveDataset("bad label", "otel")).toBeNull();
});

test("a dataset's rules load for ingest per workspace; a refused dataset is a 403; an outage falls back to the defaults", async () => {
  const { loadIngestDataset } = await import("./telemetry-tokens");
  const { clearDatasetMemory } = await import("@loglane/durable-workspaces/operations/dataset-config");
  const { getWorkspaceStub } = await import("@loglane/durable-workspaces/stub");
  const { MAX_AUTO_DATASETS } = await import("@loglane/telemetry/datasets");
  const kv = { get: async () => null, put: async () => {} } as unknown as KVNamespace;
  const env = { KV: kv, DurableWorkspace: fakeWorkspaceNamespace({ KV: kv }) as never };
  const WS = "ws_00000000000000000000000000000001";

  const loaded = await loadIngestDataset(env, WS, { slug: "web" });
  expect(loaded.dataset).toEqual({
    slug: "web",
    settings: { enabled: true, scrub: true, scrubDetectors: ["jwt", "bearer", "api_key", "card"], scrubKeys: [], aiContent: true, rules: [] },
  });

  for (let i = 1; i < MAX_AUTO_DATASETS; i++) await getWorkspaceStub(env, WS).datasets.ensureDataset(`auto-${i}`);
  clearDatasetMemory();
  const refused = await loadIngestDataset(env, WS, { slug: "typo" });
  expect(refused.err?.status).toBe(403);
  // The limit is per workspace: another workspace still gets its dataset.
  expect((await loadIngestDataset(env, "ws_00000000000000000000000000000002", { slug: "typo" })).err).toBeNull();

  clearDatasetMemory();
  const broken = {
    DurableWorkspace: {
      idFromName: () => {
        throw new Error("down");
      },
      get: () => {
        throw new Error("down");
      },
    } as never,
    KV: {
      get: async () => {
        throw new Error("down");
      },
    } as unknown as KVNamespace,
  };
  expect(await loadIngestDataset(broken, WS, { slug: "web2" })).toEqual({ dataset: { slug: "web2" }, err: null });
});
