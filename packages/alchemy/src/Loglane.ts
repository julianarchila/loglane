import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import { dotAlchemyDirectory } from "alchemy/AlchemyContext";
import type { Input } from "alchemy/Input";
import * as Namespace from "alchemy/Namespace";
import * as Output from "alchemy/Output";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import { Stack } from "alchemy/Stack";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as Redacted from "effect/Redacted";
import * as assets from "./assets.ts";
import { ID, INGEST_PREFIX, NAMESPACE } from "./ids.ts";
import { prefixed } from "./ref.ts";
import { Setup } from "./Setup.ts";
import { UnfinishedUploads } from "./UnfinishedUploads.ts";

/** Queries always read `loglane.events` (packages/basin-sql), so each deployment has its own bucket. */
const TABLE = { namespace: "loglane", name: "events" };

/** The api deletes whole days, and keeps at least two (apps/api/src/retention.ts). */
const MIN_RETENTION_DAYS = 2;

/**
 * Copies only the `.sql` files. Alchemy refuses the original directory: its `meta/` has the layout drizzle-kit used
 * before v1.
 */
const migrations = Effect.fn(function* (name: "drizzle" | "drizzle-index") {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const from = assets.file(`packages/store/${name}`);
  const to = path.join(yield* dotAlchemyDirectory, "loglane", name);
  yield* fs.remove(to, { recursive: true, force: true });
  yield* fs.makeDirectory(to, { recursive: true });
  for (const file of yield* fs.readDirectory(from)) {
    if (file.endsWith(".sql")) yield* fs.copyFile(path.join(from, file), path.join(to, file));
  }
  return to;
}, Effect.orDie);

/**
 * What Loglane writes its lake and reads its data with. It can only touch the files of its own bucket: the other
 * permissions exist only for a whole account. Creating it takes an Alchemy profile that can create account API tokens.
 */
const runtimeToken = (accountId: string, lake: Output.Output<string>) =>
  Effect.map(
    Cloudflare.ApiToken.AccountApiToken("Token", {
      policies: [
        {
          effect: "allow",
          permissionGroups: ["Account Analytics Read", "Workers R2 Data Catalog Write", "Workers R2 SQL Read"],
          resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
        },
        {
          effect: "allow",
          permissionGroups: ["Workers R2 Storage Bucket Item Write"],
          resources: Output.map(lake, (name) => ({ [`com.cloudflare.edge.r2.bucket.${accountId}_default_${name}`]: "*" })),
        },
      ],
    }),
    ({ value }) => value,
  );

export interface Options {
  /** The email the owner signs in to the console with. Alchemy generates the password, `ownerPassword`. */
  readonly ownerEmail: string;
  /**
   * Where to serve it, on a zone of the account: the console at this name, and the ingest at `events.`, `otel.` and
   * `otel-grpc.` before it. The `workers.dev` addresses are then off. Without it, they are what there is.
   */
  readonly domain?: string;
  /**
   * How long to keep the telemetry, in whole days: what is older goes every night. `false` keeps it forever. Defaults to
   * 30 days. It runs in a container whose image takes Docker to build, on the machine that deploys.
   */
  readonly retention?: Duration.Input | false;
  /**
   * The sender of sign-in codes, invites and alerts. Its domain has to be onboarded to Cloudflare's Email Service.
   * Without it, no email is sent.
   */
  readonly emailFrom?: string;
  /**
   * Requests a minute that the ingest token can make: more are lost. An event of a Worker makes up to three, one for each
   * signal, and all the apps share it. Defaults to 100,000.
   */
  readonly ingestLimit?: number;
  /**
   * Your own Cloudflare API token, with the permissions that the README lists. Without it, Alchemy creates one. It is
   * for the first deploy: a Loglane already deployed cannot change to another.
   */
  readonly apiToken?: Input<Redacted.Redacted<string>>;
}

/** The days to keep, or `undefined` to keep everything. */
const retentionDays = (retention: Duration.Input | false = "30 days") => {
  if (retention === false) return undefined;
  const days = Duration.toDays(retention);
  if (!Number.isInteger(days) || days < MIN_RETENTION_DAYS)
    throw new Error(`Loglane's retention is in whole days, and at least ${MIN_RETENTION_DAYS}: it got ${days}. To keep everything, use false.`);
  return days;
};

/** The hosts are the installer's (packages/cli/src/config.ts). Without a domain it is `null`, which takes off a previous one. */
const hosts = (domain?: string) =>
  domain === undefined
    ? { console: { domain: null }, ingest: { domain: null } }
    : {
        console: { domain, workersDev: false },
        ingest: { domain: { name: `events.${domain}`, aliases: [`otel.${domain}`, `otel-grpc.${domain}`] }, workersDev: false },
      };

const declare = Effect.fn("Loglane")(function* (options: Options) {
  const { domain, emailFrom, ownerEmail } = options;
  const at = hosts(domain);
  const days = retentionDays(options.retention);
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
    lifecycleRules: days === undefined ? [] : [{ id: "retention", deleteObjectsTransition: { condition: { type: "Age", maxAge: days * 24 * 60 * 60 } } }],
  }).pipe(kept);
  // Analytics Engine creates these on the first write and cannot delete them: the name keeps stages apart.
  const events = yield* Cloudflare.AnalyticsEngine.Dataset("Events", {
    dataset: `loglane_events_${suffix}`,
  });
  const metrics = yield* Cloudflare.AnalyticsEngine.Dataset("Metrics", {
    dataset: `loglane_metrics_${suffix}`,
  });

  const aiSpans = yield* Cloudflare.AnalyticsEngine.Dataset("AiSpans", { dataset: `loglane_ai_spans_${suffix}` });

  // The sink keeps the token it was created with, and cannot be created again: without that token, nothing is stored.
  const token = options.apiToken ?? (yield* runtimeToken(accountId, lake.bucketName).pipe(kept));
  const { text: session } = yield* Alchemy.Random("Session").pipe(kept);
  const { text: ownerPassword } = yield* Alchemy.Random("OwnerPassword", { bytes: 12 });
  const apiKey = prefixed("llk_")(yield* Alchemy.Random("ApiKey", { bytes: 24 }));
  const ingestToken = prefixed(INGEST_PREFIX)(yield* Alchemy.Random(ID.ingestToken, { bytes: 24 }));

  const uploads = yield* UnfinishedUploads("LakeUploads", { accountId, bucketName: lake.bucketName, token }).pipe(kept);
  const catalog = yield* Cloudflare.Basin.Catalog("Catalog", {
    bucket: uploads.bucketName,
    token,
    compaction: { state: "enabled" },
    snapshotExpiration: { state: "enabled", maxSnapshotAge: "7d", minSnapshotsToKeep: 1 },
  }).pipe(kept);
  const schema = yield* Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readFileString(assets.file("packages/cli/schemas/telemetry.json"))).pipe(Effect.orDie);
  const stream = yield* Cloudflare.Basin.Stream("Stream", {
    schema: JSON.parse(schema) as Cloudflare.Pipelines.StreamFieldsSchema,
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
    ...assets.worker("apps/durable-object-proxies/workspace"),
    compatibility: assets.compatibility,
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
    ...assets.worker("apps/durable-object-proxies/user"),
    compatibility: assets.compatibility,
    workersDev: false,
    env: {
      DurableUser: Cloudflare.DurableObject("DurableUser"),
      WORKER_NAME: "user-objects",
    },
  }).pipe(kept);
  const alertObjects = yield* Cloudflare.Worker("AlertObjects", {
    ...assets.worker("apps/durable-object-proxies/alert"),
    compatibility: assets.compatibility,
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
    ...at.ingest,
    ...assets.worker("apps/ingest"),
    compatibility: assets.compatibility,
    // As much as the installer keeps: the ingest logs every request.
    observability: { enabled: true, headSamplingRate: 0.01 },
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
        simple: { limit: options.ingestLimit ?? 100_000, period: 60 },
      }),
      CF_VERSION_METADATA: Cloudflare.VersionMetadata(),
      ...(domain && { LOGLANE_DOMAIN: domain }),
    },
  });
  yield* Cloudflare.Queues.Consumer("InternalEventsConsumer", {
    queueId: eventsQueue.queueId,
    scriptName: ingest.workerName,
    settings: { batchSize: 100, maxWaitTimeMs: 10_000, maxRetries: 5 },
  });

  const api = yield* Cloudflare.Worker("Api", {
    // With a domain, the console's host serves the api too.
    workersDev: domain === undefined,
    ...assets.worker("apps/api"),
    // Without `global_fetch_strictly_public`, a webhook on another Worker of the account fails with error 1042.
    compatibility: {
      ...assets.compatibility,
      flags: [...assets.compatibility.flags, "global_fetch_strictly_public"],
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
      LOGLANE_DOMAIN: domain ?? "loglane.internal",
      ...(domain === undefined && { INGEST_URL: ingest.url.as<string>() }),
      ...(emailFrom && { EMAIL: Cloudflare.Email.SendEmail("EMAIL"), AUTH_EMAIL_FROM: emailFrom, ALERTS_EMAIL_FROM: emailFrom }),
      CLOUDFLARE_ACCOUNT_ID: accountId,
      LAKE_BUCKET: lake.bucketName,
      TELEMETRY_EVENTS_DATASET: events.dataset,
      AI_SPANS_DATASET: aiSpans.dataset,
      RECEPTOR_METRICS_DATASET: metrics.dataset,
      // The api always has the class: without its binding, Cloudflare refuses to deploy over one that had it.
      LAKE_OPS: Cloudflare.DurableObject("LakeOps", {
        containers:
          days === undefined
            ? []
            : [
                // The api asks for the image by this id. Every Loglane of the account shares it: only the first deploy builds it.
                Cloudflare.Container("lake-ops", {
                  schedulingPolicy: "durable_object",
                  context: assets.file("apps/api/container"),
                  publish: { repository: "loglane-lake-ops" },
                }),
              ],
      }),
      // Without the token, retention does not run, and the console says that nothing expires.
      ...(days !== undefined && { RETENTION_DAYS: String(days), LAKE_CATALOG_TOKEN: token }),
      BASIN_SQL_TOKEN: token,
      ANALYTICS_ENGINE_API_TOKEN: token,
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

  const web = yield* Cloudflare.Worker("Web", {
    ...at.console,
    ...(yield* assets.console),
    compatibility: assets.compatibility,
    observability: { enabled: true },
    env: { API: api },
  });
  // Notifications and invites link to the console, which needs the api: the url is bound once both are declared.
  yield* api.bind("AppUrl", {
    bindings: [{ type: "plain_text", name: "APP_URL", text: web.url.as<string>() }],
  });

  const { workspaceId } = yield* Setup({
    url: domain === undefined ? api.url.as<string>() : web.url.as<string>(),
    apiKey,
    ingestToken,
    owner: { email: ownerEmail, password: ownerPassword },
  });
  return { api, ingest, web, apiKey, ingestToken, ownerPassword, workspaceId };
});

/** Deploys Loglane, and returns the resources that an app may want. */
export const resources = (options: Options) => declare(options).pipe(Namespace.push(NAMESPACE));
