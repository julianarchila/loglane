import { fileURLToPath } from "node:url";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import { dotAlchemyDirectory } from "alchemy/AlchemyContext";
import type { Input } from "alchemy/Input";
import * as Namespace from "alchemy/Namespace";
import * as Output from "alchemy/Output";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import { Stack } from "alchemy/Stack";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import telemetry from "../../cli/schemas/telemetry.json" with { type: "json" };
import { ID, INGEST_PREFIX, NAMESPACE } from "./ids.ts";
import { Setup } from "./Setup.ts";
import { UnfinishedUploads } from "./UnfinishedUploads.ts";

const repo = (path: string) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));

/** The same as the installer's (packages/cli/src/config.ts). */
const compatibility = { date: "2026-11-01", flags: ["nodejs_compat"] };
/** Queries always read `loglane.events` (packages/basin-sql), so each deployment has its own bucket. */
const TABLE = { namespace: "loglane", name: "events" };

const RETENTION_DAYS = 30;

/**
 * Copies only the `.sql` files. Alchemy refuses the original directory: its `meta/` has the layout drizzle-kit used
 * before v1.
 */
const migrations = Effect.fn(function* (name: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const from = repo(`packages/store/${name}`);
  const to = path.join(yield* dotAlchemyDirectory, "loglane", name);
  yield* fs.remove(to, { recursive: true, force: true });
  yield* fs.makeDirectory(to, { recursive: true });
  for (const file of yield* fs.readDirectory(from)) {
    if (file.endsWith(".sql")) yield* fs.copyFile(path.join(from, file), path.join(to, file));
  }
  return to;
}, Effect.orDie);

const prefixed = <E, R>(random: Effect.Effect<Alchemy.Random, E, R>, prefix: string) =>
  Effect.map(random, ({ text }) => text.pipe(Output.map((value) => Redacted.make(prefix + Redacted.value(value)))));

/** What Loglane reads its data with. Creating it takes an Alchemy profile that can create account API tokens. */
const runtimeToken = (accountId: string) =>
  Effect.map(
    Cloudflare.ApiToken.AccountApiToken("Token", {
      policies: [
        {
          effect: "allow",
          permissionGroups: ["Account Analytics Read", "Workers R2 Data Catalog Write", "Workers R2 SQL Read", "Workers R2 Storage Write"],
          resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
        },
      ],
    }),
    ({ value }) => value,
  );

export interface Options {
  /** The email the owner signs in to the console with. Alchemy generates the password. */
  readonly ownerEmail?: string;
  /** Your own API token, with the permissions of `runtimeToken`. Without it, Alchemy creates one. */
  readonly token?: Input<Redacted.Redacted<string>>;
}

const declare = Effect.fn("Loglane")(function* (options: Options = {}) {
  const { accountId } = yield* yield* Cloudflare.CloudflareEnvironment;
  const stack = yield* Stack;
  const suffix = `${stack.name}_${stack.stage}`.replace(/\W/g, "_").toLowerCase();

  // What holds data is protected, unless the app gives Loglane a removal policy: then that one counts for everything.
  const kept = RemovalPolicy.protect(Option.isNone(yield* Effect.serviceOption(RemovalPolicy.RemovalPolicy)));

  const db = yield* Cloudflare.D1.Database("Db", {
    migrations: yield* migrations("drizzle"),
  }).pipe(kept);
  const index = yield* Cloudflare.D1.Database("Index", {
    migrations: yield* migrations("drizzle-index"),
  }).pipe(kept);
  const kv = yield* Cloudflare.KV.Namespace("Kv");
  const alertsQueue = yield* Cloudflare.Queues.Queue("AlertTicks");
  const eventsQueue = yield* Cloudflare.Queues.Queue("InternalEvents");
  const lake = yield* Cloudflare.R2.Bucket("Lake", { forceDestroy: true }).pipe(kept);
  const snapshots = yield* Cloudflare.R2.Bucket("Snapshots", { forceDestroy: true }).pipe(kept);
  const sourceMaps = yield* Cloudflare.R2.Bucket("SourceMaps", { forceDestroy: true }).pipe(kept);
  const aiContent = yield* Cloudflare.R2.Bucket("AiContent", {
    forceDestroy: true,
    lifecycleRules: [{ id: "retention", deleteObjectsTransition: { condition: { type: "Age", maxAge: RETENTION_DAYS * 24 * 60 * 60 } } }],
  }).pipe(kept);
  // Analytics Engine creates these on the first write and cannot delete them: the name keeps stages apart.
  const events = yield* Cloudflare.AnalyticsEngine.Dataset("Events", {
    dataset: `loglane_events_${suffix}`,
  });
  const metrics = yield* Cloudflare.AnalyticsEngine.Dataset("Metrics", {
    dataset: `loglane_metrics_${suffix}`,
  });

  const aiSpans = yield* Cloudflare.AnalyticsEngine.Dataset("AiSpans", { dataset: `loglane_ai_spans_${suffix}` });

  const token = options.token ?? (yield* runtimeToken(accountId));
  const { text: session } = yield* Alchemy.Random("Session").pipe(kept);
  const { text: ownerPassword } = yield* Alchemy.Random("OwnerPassword", { bytes: 12 });
  const ownerEmail = options.ownerEmail ?? "owner@loglane.internal";
  const apiKey = yield* prefixed(Alchemy.Random("ApiKey", { bytes: 24 }), "llk_");
  const ingestToken = yield* prefixed(Alchemy.Random(ID.ingestToken, { bytes: 24 }), INGEST_PREFIX);

  const uploads = yield* UnfinishedUploads("LakeUploads", { accountId, bucketName: lake.bucketName, token }).pipe(kept);
  const catalog = yield* Cloudflare.Basin.Catalog("Catalog", {
    bucket: uploads.bucketName,
    token,
    compaction: { state: "enabled" },
    snapshotExpiration: { state: "enabled", maxSnapshotAge: "7d", minSnapshotsToKeep: 1 },
  }).pipe(kept);
  const stream = yield* Cloudflare.Basin.Stream("Stream", {
    schema: telemetry as Cloudflare.Pipelines.StreamFieldsSchema,
    http: false,
    workerBinding: { enabled: true },
  }).pipe(kept);
  const sink = yield* Cloudflare.Basin.Sink("Sink", {
    type: "basin_catalog",
    catalog,
    table: TABLE,
    token,
    format: { type: "parquet", compression: "zstd" },
    // This cannot change later: Cloudflare does not connect a new sink to a table that already exists.
    rollingPolicy: { intervalSeconds: 10 },
  }).pipe(kept);
  yield* Cloudflare.Basin.Pipeline("Pipeline", {
    sql: Output.interpolate`INSERT INTO ${sink.name} SELECT * FROM ${stream.name}`,
  }).pipe(kept);

  const workspaceObjects = yield* Cloudflare.Worker("WorkspaceObjects", {
    main: repo("apps/durable-object-proxies/workspace/src/index.ts"),
    compatibility,
    workersDev: false,
    env: {
      DurableWorkspace: Cloudflare.DurableObject("DurableWorkspace"),
      KV: kv,
      DO_INDEX: index,
      LOGLANE_SESSION_SECRET: session,
      WORKER_NAME: "workspace-objects",
    },
  }).pipe(kept);
  const userObjects = yield* Cloudflare.Worker("UserObjects", {
    main: repo("apps/durable-object-proxies/user/src/index.ts"),
    compatibility,
    workersDev: false,
    env: {
      DurableUser: Cloudflare.DurableObject("DurableUser"),
      WORKER_NAME: "user-objects",
    },
  }).pipe(kept);
  const alertObjects = yield* Cloudflare.Worker("AlertObjects", {
    main: repo("apps/durable-object-proxies/alert/src/index.ts"),
    compatibility,
    workersDev: false,
    env: {
      DurableAlert: Cloudflare.DurableObject("DurableAlert"),
      ALERTS_QUEUE: alertsQueue,
      WORKER_NAME: "alert-objects",
    },
  }).pipe(kept);
  const objects = {
    DurableWorkspace: Cloudflare.DurableObject("DurableWorkspace", {
      scriptName: workspaceObjects.workerName,
    }),
    DurableAlert: Cloudflare.DurableObject("DurableAlert", {
      scriptName: alertObjects.workerName,
    }),
  };

  const ingest = yield* Cloudflare.Worker(ID.ingest, {
    main: repo("apps/ingest/src/index.ts"),
    compatibility,
    observability: { enabled: true },
    env: {
      ...objects,
      DB: db,
      DO_INDEX: index,
      KV: kv,
      SOURCE_MAPS: sourceMaps,
      AI_CONTENT: aiContent,
      TELEMETRY_PIPELINE: stream,
      TELEMETRY_EVENTS: events,
      AI_SPANS: aiSpans,
      RECEPTOR_METRICS: metrics,
      INTERNAL_EVENTS: eventsQueue,
      TOKEN_RATE_LIMITER: Cloudflare.RateLimit("TOKEN_RATE_LIMITER", {
        namespaceId: 1001,
        simple: { limit: 10_000, period: 60 },
      }),
      CF_VERSION_METADATA: Cloudflare.VersionMetadata(),
    },
  });
  yield* Cloudflare.Queues.Consumer("InternalEventsConsumer", {
    queueId: eventsQueue.queueId,
    scriptName: ingest.workerName,
    settings: { batchSize: 100, maxWaitTimeMs: 10_000, maxRetries: 5 },
  });

  const api = yield* Cloudflare.Worker("Api", {
    main: repo("apps/api/src/index.ts"),
    // Without `global_fetch_strictly_public`, a webhook on another Worker of the account fails with error 1042.
    compatibility: {
      ...compatibility,
      flags: [...compatibility.flags, "global_fetch_strictly_public"],
    },
    observability: { enabled: true },
    crons: ["17 4 * * *"],
    env: {
      ...objects,
      DurableUser: Cloudflare.DurableObject("DurableUser", { scriptName: userObjects.workerName }),
      DB: db,
      DO_INDEX: index,
      KV: kv,
      SNAPSHOTS: snapshots,
      SOURCE_MAPS: sourceMaps,
      AI_CONTENT: aiContent,
      INTERNAL_EVENTS: eventsQueue,
      LOADER: Cloudflare.WorkerLoader("LOADER"),
      CF_VERSION_METADATA: Cloudflare.VersionMetadata(),
      LOGIN_RATE_LIMITER: Cloudflare.RateLimit("LOGIN_RATE_LIMITER", {
        namespaceId: 1002,
        simple: { limit: 10, period: 60 },
      }),
      SHARE_RATE_LIMITER: Cloudflare.RateLimit("SHARE_RATE_LIMITER", {
        namespaceId: 1003,
        simple: { limit: 300, period: 60 },
      }),
      API_RATE_LIMITER: Cloudflare.RateLimit("API_RATE_LIMITER", {
        namespaceId: 1004,
        simple: { limit: 5_000, period: 60 },
      }),
      LOGLANE_DOMAIN: "loglane.internal",
      INGEST_URL: ingest.url.as<string>(),
      CLOUDFLARE_ACCOUNT_ID: accountId,
      LAKE_BUCKET: lake.bucketName,
      TELEMETRY_EVENTS_DATASET: events.dataset,
      AI_SPANS_DATASET: aiSpans.dataset,
      RECEPTOR_METRICS_DATASET: metrics.dataset,
      RETENTION_DAYS: String(RETENTION_DAYS),
      BASIN_SQL_TOKEN: token,
      ANALYTICS_ENGINE_API_TOKEN: token,
      LAKE_CATALOG_TOKEN: token,
      LOGLANE_SESSION_SECRET: session,
      SETUP_INGEST_TOKEN: ingestToken,
      SETUP_API_KEY: apiKey,
      SETUP_OWNER_EMAIL: ownerEmail,
      SETUP_OWNER_PASSWORD: ownerPassword,
    },
  });
  yield* Cloudflare.Queues.Consumer("AlertTicksConsumer", {
    queueId: alertsQueue.queueId,
    scriptName: api.workerName,
    settings: { batchSize: 50, maxWaitTimeMs: 5_000, maxRetries: 2 },
  });

  const web = yield* Cloudflare.Website.StaticSite("Web", {
    cwd: repo("apps/web"),
    command: "bun run build",
    outdir: ".output/public",
    // Nitro already bundles the Worker.
    main: repo("apps/web/.output/server/index.mjs"),
    bundle: false,
    compatibility,
    observability: { enabled: true },
    env: { API: api },
  });
  // Notifications and invites link to the console, which needs the api: the url is bound once both are declared.
  yield* api.bind("AppUrl", {
    bindings: [{ type: "plain_text", name: "APP_URL", text: web.url.as<string>() }],
  });

  const { workspaceId } = yield* Setup({
    url: api.url.as<string>(),
    apiKey,
    ingestToken,
    owner: { email: ownerEmail, password: ownerPassword },
  });
  return { api, ingest, web, apiKey, ingestToken, ownerPassword, workspaceId };
});

/** Deploys Loglane, and returns the resources that an app may want. */
export const resources = (options?: Options) => declare(options).pipe(Namespace.push(NAMESPACE));
