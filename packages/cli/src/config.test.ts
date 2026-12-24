import { expect, test } from "bun:test";
import {
  APP_NAMES,
  apiWranglerConfig,
  ingestWranglerConfig,
  type LoglaneConfig,
  oauthCallbackUrl,
  pipelineSql,
  runtimeTokenUrl,
  alertObjectsWranglerConfig,
  userObjectsWranglerConfig,
  webWranglerConfig,
  workspaceObjectsWranglerConfig,
} from "./config";

const config: LoglaneConfig = {
  accountId: "a".repeat(32),
  domain: "logs.example.com",
  appHost: "logs.example.com",
  d1Id: "d1-id",
  doIndexId: "index-id",
  kvId: "kv-id",
  streamId: "stream-id",
  retentionDays: 14,
  retentionContainer: true,
  tokenRateLimitPerMinute: 5000,
};

test("ingest serves the three ingest hostnames and writes to the stream", () => {
  const ingest = ingestWranglerConfig(config);
  expect(ingest.routes.map((r) => r.pattern)).toEqual(["events.logs.example.com", "otel.logs.example.com", "otel-grpc.logs.example.com"]);
  expect(ingest.pipelines).toEqual([{ binding: "TELEMETRY_PIPELINE", stream: "stream-id" }]);
  expect(ingest.ratelimits[0]?.simple.limit).toBe(5000);
});

test("the api stores source maps in the bucket that ingest reads", () => {
  const maps = { binding: "SOURCE_MAPS", bucket_name: "loglane-source-maps" as const };
  expect(apiWranglerConfig(config).r2_buckets).toContainEqual(maps);
  expect(ingestWranglerConfig(config).r2_buckets).toContainEqual(maps);
});

test("the api reads AI spans where ingest writes them", () => {
  const content = { binding: "AI_CONTENT", bucket_name: "loglane-ai-content" as const };
  expect(apiWranglerConfig(config).r2_buckets).toContainEqual(content);
  expect(ingestWranglerConfig(config).r2_buckets).toContainEqual(content);
  const points = ingestWranglerConfig(config).analytics_engine_datasets.find(({ binding }) => binding === "AI_SPANS");
  expect(apiWranglerConfig(config).vars.AI_SPANS_DATASET).toBe(points?.dataset as string);
});

test("only an install that names Polylane's events worker is bound to it", () => {
  expect("services" in ingestWranglerConfig(config)).toBe(false);
  expect(ingestWranglerConfig({ ...config, polylaneEventsService: "polylane-events" })).toMatchObject({
    services: [{ binding: "POLYLANE_EVENTS", service: "polylane-events", entrypoint: "LoglaneEvents" }],
  });
});

test("traces and logs are exported only when the install names destinations, and never from the workers ingest runs on", () => {
  const all = [apiWranglerConfig, webWranglerConfig, userObjectsWranglerConfig, alertObjectsWranglerConfig, ingestWranglerConfig, workspaceObjectsWranglerConfig];
  for (const generate of all) expect(JSON.stringify(generate(config).observability)).not.toContain("destinations");

  const exporting = { ...config, openTelemetry: { tracesDestination: "loglane-traces", logsDestination: "loglane-logs", sampleRate: 0.5 } };
  for (const generate of all.slice(0, 4))
    expect(generate(exporting).observability).toEqual({
      enabled: true,
      redact_query_string: true,
      logs: { enabled: true, destinations: ["loglane-logs"] },
      traces: { enabled: true, destinations: ["loglane-traces"], head_sampling_rate: 0.5, persist: false },
    });
  for (const generate of all.slice(4)) expect(JSON.stringify(generate(exporting).observability)).not.toContain("destinations");
});

test("the api gets the legal links only when the install sets them", () => {
  expect(apiWranglerConfig(config).vars).not.toHaveProperty("TERMS_URL");
  const legal = { termsUrl: "https://example.com/terms", privacyUrl: "https://example.com/privacy" };
  expect(apiWranglerConfig({ ...config, legal }).vars).toMatchObject({ TERMS_URL: legal.termsUrl, PRIVACY_URL: legal.privacyUrl });
});

test("the api has no public route, and carries the container only with retention", () => {
  const api = apiWranglerConfig(config) as Record<string, unknown>;
  expect(api.routes).toBeUndefined();
  expect(api.workers_dev).toBe(false);
  expect(api.triggers).toEqual({ crons: ["17 4 * * *"] });
  expect((api.vars as Record<string, string>).RETENTION_DAYS).toBe("14");
  expect((api.durable_objects as { bindings: Array<{ name: string }> }).bindings.map((b) => b.name)).toEqual(["DurableWorkspace", "DurableUser", "DurableAlert", "LAKE_OPS"]);
  const without = apiWranglerConfig({ ...config, retentionContainer: false }) as Record<string, unknown>;
  expect(without.containers).toBeUndefined();
  expect(without.migrations).toBeUndefined();
  // Still daily: deleted workspaces are purged with or without retention.
  expect(without.triggers).toEqual({ crons: ["17 4 * * *"] });
  expect((without.durable_objects as { bindings: Array<{ name: string }> }).bindings.map((b) => b.name)).toEqual(["DurableWorkspace", "DurableUser", "DurableAlert"]);
});

test("the api reads both D1s, binds the objects across scripts and consumes the alerts queue", () => {
  const api = apiWranglerConfig(config);
  expect(api.d1_databases).toEqual([
    { binding: "DB", database_name: "loglane", database_id: "d1-id", migrations_dir: "../../packages/store/drizzle" },
    { binding: "DO_INDEX", database_name: "loglane-do-index", database_id: "index-id", migrations_dir: "../../packages/store/drizzle-index" },
  ]);
  expect(api.durable_objects.bindings[0]).toEqual({ name: "DurableWorkspace", class_name: "DurableWorkspace", script_name: "loglane-workspace-objects" });
  expect(api.durable_objects.bindings[1]).toEqual({ name: "DurableUser", class_name: "DurableUser", script_name: "loglane-user-objects" });
  expect(api.queues.consumers).toEqual([{ queue: "loglane-alerts", max_batch_size: 50, max_batch_timeout: 5, max_retries: 2 }]);
  expect(api.ratelimits.map((r) => r.name)).toContain("API_RATE_LIMITER");
  expect(ingestWranglerConfig(config).d1_databases.map((d) => d.binding)).toEqual(["DB", "DO_INDEX"]);
  expect(ingestWranglerConfig(config).durable_objects.bindings).toEqual([
    { name: "DurableWorkspace", class_name: "DurableWorkspace", script_name: "loglane-workspace-objects" },
    { name: "DurableAlert", class_name: "DurableAlert", script_name: "loglane-alert-objects" },
  ]);
});

test("the object hosts deploy first and hold the classes; the workspace one shares KV, the DO index and the queue", () => {
  expect(APP_NAMES).toEqual(["workspace-objects", "user-objects", "alert-objects", "api", "ingest", "web"]);
  const workspace = workspaceObjectsWranglerConfig(config);
  expect(workspace.name).toBe("loglane-workspace-objects");
  expect(workspace.migrations).toEqual([{ tag: "v1", new_sqlite_classes: ["DurableWorkspace"] }]);
  expect(workspace.kv_namespaces).toEqual([{ binding: "KV", id: "kv-id" }]);
  expect(workspace.d1_databases).toEqual([
    { binding: "DO_INDEX", database_name: "loglane-do-index", database_id: "index-id", migrations_dir: "../../../packages/store/drizzle-index" },
  ]);
  expect("queues" in workspace).toBe(false);
  const alert = alertObjectsWranglerConfig(config);
  expect(alert.name).toBe("loglane-alert-objects");
  expect(alert.durable_objects.bindings).toEqual([{ name: "DurableAlert", class_name: "DurableAlert" }]);
  expect(alert.migrations).toEqual([{ tag: "v1", new_sqlite_classes: ["DurableAlert"] }]);
  expect(alert.queues.producers).toEqual([{ binding: "ALERTS_QUEUE", queue: "loglane-alerts" }]);
  const user = userObjectsWranglerConfig(config);
  expect(user.name).toBe("loglane-user-objects");
  expect(user.durable_objects.bindings).toEqual([{ name: "DurableUser", class_name: "DurableUser" }]);
  expect(user.workers_dev).toBe(false);
});

test("the api sends email and carries sign-in settings as vars only when they are set", () => {
  const plain = apiWranglerConfig(config);
  expect(plain.send_email).toEqual([{ name: "EMAIL" }]);
  expect(plain.vars).not.toHaveProperty("GITHUB_CLIENT_ID");
  expect(plain.vars).not.toHaveProperty("GOOGLE_CLIENT_ID");
  expect(plain.vars).not.toHaveProperty("AUTH_EMAIL_FROM");
  const api = apiWranglerConfig({ ...config, githubClientId: "gh-id", googleClientId: "g-id", authEmailFrom: "auth@example.com" });
  expect(api.vars).toMatchObject({ APP_URL: "https://logs.example.com", GITHUB_CLIENT_ID: "gh-id", GOOGLE_CLIENT_ID: "g-id", AUTH_EMAIL_FROM: "auth@example.com" });
  expect(oauthCallbackUrl(config, "github")).toBe("https://logs.example.com/api/auth/github/callback");
});

test("web serves the app host and reaches the api through a service binding", () => {
  const web = webWranglerConfig(config);
  expect(web.routes).toEqual([{ pattern: "logs.example.com", custom_domain: true }]);
  expect(web.services).toEqual([{ binding: "API", service: "loglane-api" }]);
});

test("the app reports its browser errors only when the install names a DSN", () => {
  expect(webWranglerConfig(config)).not.toHaveProperty("vars");
  const browserErrorsDsn = "https://token@events.logs.example.com/loglane/loglane-browser/1";
  expect(webWranglerConfig({ ...config, browserErrorsDsn })).toMatchObject({ vars: { NUXT_PUBLIC_BROWSER_ERRORS_DSN: browserErrorsDsn } });
});

test("the pipeline copies the stream into the sink", () => {
  expect(pipelineSql()).toBe("INSERT INTO loglane_telemetry_sink SELECT * FROM loglane_telemetry_stream");
  expect(runtimeTokenUrl()).toContain("r2_catalog_sql");
});
