import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const CONFIG_FILE = "loglane.config.json";
export const PREFIX = "loglane";
export const NAMES = {
  api: `${PREFIX}-api`,
  ingest: `${PREFIX}-ingest`,
  web: `${PREFIX}-web`,
  // The workers that host the Durable Objects: one object per workspace, one per person.
  workspaceObjects: `${PREFIX}-workspace-objects`,
  userObjects: `${PREFIX}-user-objects`,
  alertObjects: `${PREFIX}-alert-objects`,
  d1: PREFIX,
  // Which workspace holds each public link (shares, snapshots, heartbeat pings).
  doIndex: `${PREFIX}-do-index`,
  // A workspace's alarm sends its alert tick here; the api worker consumes it.
  alertsQueue: `${PREFIX}-alerts`,
  // Every internal event (each action anyone takes); loglane-ingest writes them to each workspace's loglane-audit dataset.
  internalEventsQueue: `${PREFIX}-internal-events`,
  kv: PREFIX,
  bucket: `${PREFIX}-telemetry`,
  // Shared query results. Apart from the telemetry bucket, so retention never touches them.
  snapshotsBucket: `${PREFIX}-snapshots`,
  sourceMapsBucket: `${PREFIX}-source-maps`,
  // The whole prompts and replies of AI spans, which the lake would cut. Objects expire with the retention period.
  aiContentBucket: `${PREFIX}-ai-content`,
  stream: `${PREFIX}_telemetry_stream`,
  sink: `${PREFIX}_telemetry_sink`,
  pipeline: `${PREFIX}_telemetry`,
  telemetryDataset: `${PREFIX}_telemetry_events`,
  aiSpansDataset: `${PREFIX}_ai_spans`,
  metricsDataset: `${PREFIX}_receptor_metrics`,
  namespace: "loglane",
  table: "events",
} as const;
export const DAILY_CRON = "17 4 * * *";
export const COMPATIBILITY_DATE = "2026-11-01";

// Everything `loglane install` learned about the deployment, minus secrets. Kept at the repo root
// (gitignored) so `loglane deploy` can regenerate the wrangler configs after a `git pull`.
export interface LoglaneConfig {
  accountId: string;
  /** The base domain: ingest is served on events., otel. and otel-grpc. of it. */
  domain: string;
  /** The host the UI and API are served on (the domain itself by default). */
  appHost: string;
  d1Id: string;
  /** The DO index D1. Installs made before workspaces get it on their next `loglane deploy`. */
  doIndexId: string;
  kvId: string;
  streamId: string;
  retentionDays: number;
  /** Whether the api worker deploys with the lake-ops container that enforces retention. */
  retentionContainer: boolean;
  tokenRateLimitPerMinute: number;
  /** Sign in with GitHub: the OAuth app's client id. Its secret is the GITHUB_CLIENT_SECRET worker secret. */
  githubClientId?: string;
  /** Sign in with Google: the OAuth client's id. Its secret is the GOOGLE_CLIENT_SECRET worker secret. */
  googleClientId?: string;
  /** The sender of sign-in codes (noreply@<domain> when unset). Its domain must be onboarded to Email Service. */
  authEmailFrom?: string;
  /** Loglane Cloud only: the Polylane worker on this same account that takes a reduced copy of each internal event.
   * Unset, as on every self-hosted install, no event leaves the deployment. */
  polylaneEventsService?: string;
  /** Sends the deployment's own traces and logs to OpenTelemetry destinations made in the Cloudflare dashboard
   * (Observability → Destinations), by name. `sampleRate` is the share of requests traced, 0 to 1 (all by default). Unset, logs stay in Cloudflare
   * and nothing is traced. */
  openTelemetry?: { tracesDestination: string; logsDestination: string; sampleRate?: number };
  /** A random id, so that a deployment is counted once (install-report.ts). Not made when reports are off. */
  installId?: string;
  /** A Sentry DSN that takes the app's uncaught browser errors: this deployment's own, another Loglane's or Sentry's.
   * Anyone who opens the app can read it. Unset, the app reports nothing. */
  browserErrorsDsn?: string;
  /** Your terms of service and privacy policy, linked from the sign-in and sign-up pages. Unset, no links are shown. */
  legal?: { termsUrl: string; privacyUrl: string };
}

export function loadConfig(root: string): LoglaneConfig | null {
  const file = join(root, CONFIG_FILE);
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, "utf8")) as LoglaneConfig;
}

export function saveConfig(root: string, config: LoglaneConfig) {
  writeFileSync(join(root, CONFIG_FILE), `${JSON.stringify(config, null, 2)}\n`);
}

const MIGRATIONS_DIR = "../../packages/store/drizzle";
const INDEX_MIGRATIONS_DIR = "../../packages/store/drizzle-index";

// The api and ingest workers reach the objects across scripts, so the proxies deploy first.
const workspaceObjectsBinding = { name: "DurableWorkspace", class_name: "DurableWorkspace", script_name: NAMES.workspaceObjects };
const userObjectsBinding = { name: "DurableUser", class_name: "DurableUser", script_name: NAMES.userObjects };
const alertObjectsBinding = { name: "DurableAlert", class_name: "DurableAlert", script_name: NAMES.alertObjects };

// The api stores source maps and ingest reads them.
const sourceMapsBinding = { binding: "SOURCE_MAPS", bucket_name: NAMES.sourceMapsBucket };

// Ingest stores AI prompts and replies and the api reads them.
const aiContentBinding = { binding: "AI_CONTENT", bucket_name: NAMES.aiContentBucket };

function doIndexBinding(config: LoglaneConfig, migrationsDir = INDEX_MIGRATIONS_DIR) {
  return { binding: "DO_INDEX", database_name: NAMES.doIndex, database_id: config.doIndexId, migrations_dir: migrationsDir };
}

export function ingestHosts(domain: string) {
  return { events: `events.${domain}`, otlp: `otel.${domain}`, otlpGrpc: `otel-grpc.${domain}` };
}

// Cloudflare traces the worker and exports its traces and logs, with no SDK. Query strings are left out, since OAuth
// callbacks carry codes in theirs. Not for ingest or the workspace objects it records issues in: when the destination
// is this same deployment, each export would cause another.
function exportedObservability({ openTelemetry }: LoglaneConfig) {
  if (!openTelemetry) return { enabled: true };
  const { tracesDestination, logsDestination, sampleRate = 1 } = openTelemetry;
  return {
    enabled: true,
    redact_query_string: true,
    logs: { enabled: true, destinations: [logsDestination] },
    traces: { enabled: true, destinations: [tracesDestination], head_sampling_rate: sampleRate, persist: false },
  };
}

export function apiWranglerConfig(config: LoglaneConfig) {
  const vars: Record<string, string> = {
    LOGLANE_DOMAIN: config.domain,
    CLOUDFLARE_ACCOUNT_ID: config.accountId,
    LAKE_BUCKET: NAMES.bucket,
    TELEMETRY_EVENTS_DATASET: NAMES.telemetryDataset,
    AI_SPANS_DATASET: NAMES.aiSpansDataset,
    RECEPTOR_METRICS_DATASET: NAMES.metricsDataset,
    RETENTION_DAYS: String(config.retentionDays),
    // OAuth callbacks and links in alert notifications point at the UI.
    APP_URL: `https://${config.appHost}`,
  };
  if (config.githubClientId) vars.GITHUB_CLIENT_ID = config.githubClientId;
  if (config.googleClientId) vars.GOOGLE_CLIENT_ID = config.googleClientId;
  if (config.authEmailFrom) vars.AUTH_EMAIL_FROM = config.authEmailFrom;
  if (config.legal) {
    vars.TERMS_URL = config.legal.termsUrl;
    vars.PRIVACY_URL = config.legal.privacyUrl;
  }
  return {
    $schema: "../../node_modules/wrangler/config-schema.json",
    name: NAMES.api,
    main: "src/index.ts",
    compatibility_date: COMPATIBILITY_DATE,
    compatibility_flags: ["nodejs_compat"],
    account_id: config.accountId,
    workers_dev: false,
    preview_urls: false,
    observability: exportedObservability(config),
    d1_databases: [{ binding: "DB", database_name: NAMES.d1, database_id: config.d1Id, migrations_dir: MIGRATIONS_DIR }, doIndexBinding(config)],
    kv_namespaces: [{ binding: "KV", id: config.kvId }],
    r2_buckets: [{ binding: "SNAPSHOTS", bucket_name: NAMES.snapshotsBucket }, sourceMapsBinding, aiContentBinding],
    version_metadata: { binding: "CF_VERSION_METADATA" },
    // Each workspace's alarm enqueues its alert tick; the api runs it. Every action is an internal event.
    queues: {
      consumers: [{ queue: NAMES.alertsQueue, max_batch_size: 50, max_batch_timeout: 5, max_retries: 2 }],
      producers: [{ binding: "INTERNAL_EVENTS", queue: NAMES.internalEventsQueue }],
    },
    worker_loaders: [{ binding: "LOADER" }],
    // Sign-in codes and alert emails, through Cloudflare Email Service.
    send_email: [{ name: "EMAIL" }],
    ratelimits: [
      { name: "LOGIN_RATE_LIMITER", namespace_id: "1002", simple: { limit: 10, period: 60 } },
      { name: "SHARE_RATE_LIMITER", namespace_id: "1003", simple: { limit: 300, period: 60 } },
      { name: "API_RATE_LIMITER", namespace_id: "1004", simple: { limit: 5000, period: 60 } },
    ],
    vars,
    // Daily: retention (when its container is deployed) and the purge of deleted workspaces. The list also removes
    // the minutely alerts cron of installs made before the queue.
    triggers: { crons: [DAILY_CRON] },
    durable_objects: {
      bindings: [workspaceObjectsBinding, userObjectsBinding, alertObjectsBinding, ...(config.retentionContainer ? [{ name: "LAKE_OPS", class_name: "LakeOps" }] : [])],
    },
    ...(config.retentionContainer
      ? {
          containers: [
            { name: `${PREFIX}-lake-ops`, class_name: "LakeOps", scheduling_policy: "durable_object", images: { "lake-ops": { dockerfile: "./container/Dockerfile" } } },
          ],
          migrations: [{ tag: "v1", new_sqlite_classes: ["LakeOps"] }],
        }
      : {}),
  };
}

export function ingestWranglerConfig(config: LoglaneConfig) {
  const hosts = ingestHosts(config.domain);
  return {
    $schema: "../../node_modules/wrangler/config-schema.json",
    name: NAMES.ingest,
    main: "src/index.ts",
    compatibility_date: COMPATIBILITY_DATE,
    compatibility_flags: ["nodejs_compat"],
    account_id: config.accountId,
    workers_dev: false,
    preview_urls: false,
    observability: { enabled: true, head_sampling_rate: 0.01 },
    routes: Object.values(hosts).map((pattern) => ({ pattern, custom_domain: true })),
    version_metadata: { binding: "CF_VERSION_METADATA" },
    // DO_INDEX: heartbeat pings find their workspace by token.
    d1_databases: [{ binding: "DB", database_name: NAMES.d1, database_id: config.d1Id, migrations_dir: MIGRATIONS_DIR }, doIndexBinding(config)],
    kv_namespaces: [{ binding: "KV", id: config.kvId }],
    r2_buckets: [sourceMapsBinding, aiContentBinding],
    // Heartbeat pings go to the heartbeat's own DurableAlert.
    durable_objects: { bindings: [workspaceObjectsBinding, alertObjectsBinding] },
    pipelines: [{ binding: "TELEMETRY_PIPELINE", stream: config.streamId }],
    // Ingest emits internal events (datasets made, issues detected) and consumes them all: each goes to its
    // workspace's loglane-audit dataset.
    queues: {
      producers: [{ binding: "INTERNAL_EVENTS", queue: NAMES.internalEventsQueue }],
      consumers: [{ queue: NAMES.internalEventsQueue, max_batch_size: 100, max_batch_timeout: 10, max_retries: 5 }],
    },
    analytics_engine_datasets: [
      { binding: "TELEMETRY_EVENTS", dataset: NAMES.telemetryDataset },
      { binding: "AI_SPANS", dataset: NAMES.aiSpansDataset },
      { binding: "RECEPTOR_METRICS", dataset: NAMES.metricsDataset },
    ],
    ratelimits: [{ name: "TOKEN_RATE_LIMITER", namespace_id: "1001", simple: { limit: config.tokenRateLimitPerMinute, period: 60 } }],
    ...(config.polylaneEventsService ? { services: [{ binding: "POLYLANE_EVENTS", service: config.polylaneEventsService, entrypoint: "LoglaneEvents" }] } : {}),
    vars: { LOGLANE_DOMAIN: config.domain },
  };
}

export function webWranglerConfig(config: LoglaneConfig) {
  return {
    $schema: "../../node_modules/wrangler/config-schema.json",
    name: NAMES.web,
    main: ".output/server/index.mjs",
    compatibility_date: COMPATIBILITY_DATE,
    compatibility_flags: ["nodejs_compat"],
    account_id: config.accountId,
    workers_dev: false,
    preview_urls: false,
    observability: exportedObservability(config),
    routes: [{ pattern: config.appHost, custom_domain: true }],
    assets: { directory: ".output/public", binding: "ASSETS" },
    services: [{ binding: "API", service: NAMES.api }],
    // Nuxt reads it into runtimeConfig.public.browserErrorsDsn.
    ...(config.browserErrorsDsn ? { vars: { NUXT_PUBLIC_BROWSER_ERRORS_DSN: config.browserErrorsDsn } } : {}),
  };
}

// The worker that hosts DurableWorkspace. It seals share tokens and webhook URLs with LOGLANE_SESSION_SECRET (the same
// secret as the api's) and registers public links in the DO index.
export function workspaceObjectsWranglerConfig(config: LoglaneConfig) {
  return {
    $schema: "../../../node_modules/wrangler/config-schema.json",
    name: NAMES.workspaceObjects,
    main: "src/index.ts",
    compatibility_date: COMPATIBILITY_DATE,
    compatibility_flags: ["nodejs_compat"],
    account_id: config.accountId,
    workers_dev: false,
    preview_urls: false,
    observability: { enabled: true },
    durable_objects: { bindings: [{ name: "DurableWorkspace", class_name: "DurableWorkspace" }] },
    migrations: [{ tag: "v1", new_sqlite_classes: ["DurableWorkspace"] }],
    rules: [{ type: "Text", globs: ["**/*.sql"], fallthrough: true }],
    kv_namespaces: [{ binding: "KV", id: config.kvId }],
    d1_databases: [doIndexBinding(config, `../${INDEX_MIGRATIONS_DIR}`)],
    vars: { WORKER_NAME: NAMES.workspaceObjects },
  };
}

// The worker that hosts DurableAlert: one object per alert rule and heartbeat, each owning its schedule and
// queueing its evaluations on the alerts queue, which the api consumes.
export function alertObjectsWranglerConfig(config: LoglaneConfig) {
  return {
    $schema: "../../../node_modules/wrangler/config-schema.json",
    name: NAMES.alertObjects,
    main: "src/index.ts",
    compatibility_date: COMPATIBILITY_DATE,
    compatibility_flags: ["nodejs_compat"],
    account_id: config.accountId,
    workers_dev: false,
    preview_urls: false,
    observability: exportedObservability(config),
    durable_objects: { bindings: [{ name: "DurableAlert", class_name: "DurableAlert" }] },
    migrations: [{ tag: "v1", new_sqlite_classes: ["DurableAlert"] }],
    rules: [{ type: "Text", globs: ["**/*.sql"], fallthrough: true }],
    queues: { producers: [{ binding: "ALERTS_QUEUE", queue: NAMES.alertsQueue }] },
    vars: { WORKER_NAME: NAMES.alertObjects },
  };
}

// The worker that hosts DurableUser: a person's preferences and the workspaces they visited.
export function userObjectsWranglerConfig(config: LoglaneConfig) {
  return {
    $schema: "../../../node_modules/wrangler/config-schema.json",
    name: NAMES.userObjects,
    main: "src/index.ts",
    compatibility_date: COMPATIBILITY_DATE,
    compatibility_flags: ["nodejs_compat"],
    account_id: config.accountId,
    workers_dev: false,
    preview_urls: false,
    observability: exportedObservability(config),
    durable_objects: { bindings: [{ name: "DurableUser", class_name: "DurableUser" }] },
    migrations: [{ tag: "v1", new_sqlite_classes: ["DurableUser"] }],
    rules: [{ type: "Text", globs: ["**/*.sql"], fallthrough: true }],
    vars: { WORKER_NAME: NAMES.userObjects },
  };
}

export type AppName = "workspace-objects" | "user-objects" | "alert-objects" | "api" | "ingest" | "web";

/** Deploy order: the object hosts first, since api and ingest bind to their classes by script name. */
export const APP_NAMES: AppName[] = ["workspace-objects", "user-objects", "alert-objects", "api", "ingest", "web"];

export const APPS: Record<AppName, { dir: string; worker: string; generate: (config: LoglaneConfig) => object }> = {
  "workspace-objects": { dir: "apps/durable-object-proxies/workspace", worker: NAMES.workspaceObjects, generate: workspaceObjectsWranglerConfig },
  "user-objects": { dir: "apps/durable-object-proxies/user", worker: NAMES.userObjects, generate: userObjectsWranglerConfig },
  "alert-objects": { dir: "apps/durable-object-proxies/alert", worker: NAMES.alertObjects, generate: alertObjectsWranglerConfig },
  api: { dir: "apps/api", worker: NAMES.api, generate: apiWranglerConfig },
  ingest: { dir: "apps/ingest", worker: NAMES.ingest, generate: ingestWranglerConfig },
  web: { dir: "apps/web", worker: NAMES.web, generate: webWranglerConfig },
};

export function writeWranglerConfigs(root: string, config: LoglaneConfig) {
  const header = "// Generated by `loglane install` / `loglane deploy` from loglane.config.json. Do not edit.\n";
  for (const app of APP_NAMES) {
    const { dir, generate } = APPS[app];
    writeFileSync(join(root, dir, "wrangler.generated.jsonc"), `${header}${JSON.stringify(generate(config), null, 2)}\n`);
  }
}

// Where each sign-in provider sends people back to; register it on the OAuth app before turning the provider on.
export function oauthCallbackUrl(config: Pick<LoglaneConfig, "appHost">, provider: "github" | "google"): string {
  return `https://${config.appHost}/api/auth/${provider}/callback`;
}

export function pipelineSql(): string {
  return `INSERT INTO ${NAMES.sink} SELECT * FROM ${NAMES.stream}`;
}

// A dashboard link that opens the API token form with the permissions the deployment needs at
// runtime: querying the lake (Basin SQL), the Analytics Engine fast path, writing the catalog from the
// pipeline sink and the retention container.
export const RUNTIME_TOKEN_PERMISSIONS = [
  { key: "account_analytics", type: "read" },
  { key: "r2_catalog", type: "edit" },
  { key: "r2_catalog_sql", type: "read" },
  { key: "workers_r2", type: "edit" },
] as const;

export function runtimeTokenUrl(): string {
  const params = new URLSearchParams({ to: "/:account/api-tokens", permissionGroupKeys: JSON.stringify(RUNTIME_TOKEN_PERMISSIONS), name: "Loglane runtime" });
  return `https://dash.cloudflare.com/?${params.toString()}`;
}
