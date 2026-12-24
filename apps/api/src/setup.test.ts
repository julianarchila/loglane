import { describe, expect, test } from "bun:test";
import { clearApiKeyCache, hashSecret, verifyApiKey } from "@loglane/store/api-keys";
import { verifyTelemetryToken } from "@loglane/store/telemetry-tokens";
import { app } from "./app";
import { testCtx, testEnv } from "./test-env";

const ingest = (c: string) => `lli_${c.repeat(48)}`;
const key = (c: string) => `llk_${c.repeat(48)}`;
type Env = ReturnType<typeof testEnv>;
const call = async (env: Env, bearer: string, deployed: Env = env) => {
  const { SETUP_INGEST_TOKEN, SETUP_API_KEY, SETUP_OWNER_EMAIL, SETUP_OWNER_PASSWORD } = deployed;
  const expected = await hashSecret([SETUP_INGEST_TOKEN, SETUP_API_KEY, SETUP_OWNER_EMAIL, SETUP_OWNER_PASSWORD].join("\n"));
  return app.request("/api/setup", { method: "POST", headers: { authorization: `Bearer ${bearer}`, "x-loglane-setup": expected } }, env, testCtx);
};

const owner = { SETUP_OWNER_EMAIL: "Ada@Example.com", SETUP_OWNER_PASSWORD: "first-password" };
const post = (env: ReturnType<typeof testEnv>, path: string, body: object) =>
  app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, env, testCtx);

describe("setup", () => {
  test("does not exist without its secrets", async () => {
    expect((await call(testEnv(), key("a"))).status).toBe(404);
  });

  test("refuses another key", async () => {
    const env = testEnv({ SETUP_INGEST_TOKEN: ingest("a"), SETUP_API_KEY: key("a"), ...owner });
    expect((await call(env, key("b"))).status).toBe(401);
  });

  test("creates the workspace once and replaces the secrets", async () => {
    const env = testEnv({ SETUP_INGEST_TOKEN: ingest("a"), SETUP_API_KEY: key("a"), ...owner });
    const first = (await (await call(env, key("a"))).json()) as { workspaceId: string };
    const again = await (await call(env, key("a"))).json();
    expect(again).toEqual(first);
    expect((await verifyTelemetryToken(env, ingest("a")))?.workspaceId).toBe(first.workspaceId);
    expect((await verifyApiKey(env, key("a")))?.workspaceId).toBe(first.workspaceId);

    const rotated = { ...env, SETUP_INGEST_TOKEN: ingest("c"), SETUP_API_KEY: key("c") };
    expect(await (await call(rotated, key("c"))).json()).toEqual(first);
    clearApiKeyCache();
    expect(await verifyApiKey(env, key("a"))).toBeNull();
    expect((await verifyApiKey(env, key("c")))?.workspaceId).toBe(first.workspaceId);
    expect((await verifyTelemetryToken(env, ingest("c")))?.workspaceId).toBe(first.workspaceId);
  });

  test("the owner signs in, and a new email and password replace the old ones", async () => {
    const env = testEnv({ SETUP_INGEST_TOKEN: ingest("d"), SETUP_API_KEY: key("d"), ...owner });
    await call(env, key("d"));
    const login = await post(env, "/api/auth/login", { email: "ada@example.com", password: "first-password" });
    expect(await login.json()).toMatchObject({ authenticated: true, landing: { workspaceSlug: "main" } });

    const changed = { ...env, SETUP_OWNER_EMAIL: "eva@example.com", SETUP_OWNER_PASSWORD: "second-password" };
    await call(changed, key("d"));
    expect((await post(changed, "/api/auth/login", { email: "ada@example.com", password: "first-password" })).status).toBe(401);
    expect((await post(changed, "/api/auth/login", { email: "eva@example.com", password: "first-password" })).status).toBe(401);
    expect((await post(changed, "/api/auth/login", { email: "eva@example.com", password: "second-password" })).status).toBe(200);
  });

  test("a version with another configuration changes nothing", async () => {
    const env = testEnv({ SETUP_INGEST_TOKEN: ingest("f"), SETUP_API_KEY: key("f"), ...owner });
    expect((await call(env, key("f"), { ...env, SETUP_OWNER_EMAIL: "eva@example.com" })).status).toBe(409);
    expect(await verifyApiKey(env, key("f"))).toBeNull();
  });

  test("nobody else can sign up", async () => {
    const env = testEnv({ SETUP_INGEST_TOKEN: ingest("e"), SETUP_API_KEY: key("e"), ...owner });
    const account = { email: "someone@example.com", password: "A-password-1" };
    expect((await post(env, "/api/auth/signup", account)).status).toBe(403);
    expect((await post(testEnv(), "/api/auth/signup", account)).status).toBe(202);
  });
});
