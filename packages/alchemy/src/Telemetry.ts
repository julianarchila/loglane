import * as Cloudflare from "@alchemy.run/cloudflare";
import { Stack } from "alchemy/Stack";
import * as AlchemyTelemetry from "alchemy/Telemetry";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpBody from "effect/http/HttpBody";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as OtlpLogger from "effect/observability/OtlpLogger";
import * as OtlpMetrics from "effect/observability/OtlpMetrics";
import type { AnyValue } from "effect/observability/OtlpResource";
import * as OtlpSerialization from "effect/observability/OtlpSerialization";
import * as OtlpTracer from "effect/observability/OtlpTracer";
import * as Redaction from "./redact.ts";
import { type From, ref } from "./ref.ts";

type LogRecord = NonNullable<OtlpLogger.LogsData["resourceLogs"][number]["scopeLogs"][number]["logRecords"]>[number];

/** The app that sends: what it is deployed as. */
export interface App {
  readonly stack: string;
  readonly stage: string;
}

/** The name of a dataset of Loglane, or how to get it from the app that sends to it. */
export type Dataset = string | ((app: App) => string);

export interface TelemetryOptions {
  /** The stack and the stage of the Loglane to send to, or how to get them from the app. Defaults to the app's own. */
  readonly from?: From | ((app: App) => From);
  /** The Loglane dataset it goes to. Defaults to the stage of the app. */
  readonly dataset?: Dataset;
  /** The name of the service, which also tells its issues apart from those of others. Defaults to the id of the Worker. */
  readonly service?: string | ((app: App & { readonly worker: string }) => string);
  /** What to send. Leave out `traces` next to `Cloudflare.Telemetry()`: a Worker has a single tracer. Defaults to all. */
  readonly signals?: ReadonlyArray<AlchemyTelemetry.RelaySignal>;
  /** Changes any text or number before it is sent, for what Loglane must not store. The console's logs stay as they are. */
  readonly redact?: Redaction.Redact;
}

/** What `Telemetry` binds to a Worker, and what Alchemy does. */
export interface Bound {
  readonly LOGLANE: { readonly fetch: typeof globalThis.fetch };
  readonly LOGLANE_TOKEN: string;
  readonly ALCHEMY_STACK_NAME: string;
  readonly ALCHEMY_STAGE: string;
}

/**
 * An HTTP client that sends with `fetch`. It is fresh because layers are shared: in a Durable Object it would otherwise
 * be the one that Alchemy already made for the Worker, with the global `fetch`.
 */
export const clientOf = (fetch: typeof globalThis.fetch) => Layer.fresh(FetchHttpClient.layer).pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)));

/** How long to send nothing after a failure. */
const PAUSE_MS = 30_000;
/** How long to wait for an answer: the exporters give up after ten seconds, and then nobody would hear of it. */
const TIMEOUT_MS = 5_000;
/** What is wrong is that body, and not Loglane: malformed, or too large. */
const REFUSED = [400, 413];

/**
 * Sends to the ingest Worker, and never fails: what cannot be sent is lost. Every event has its own exporters, which
 * retry on their own, so with Loglane down each event of the app would send four times what it does. Instead, the whole
 * isolate stops for a while.
 */
export const send = (ingest: () => typeof globalThis.fetch, now = Date.now): typeof globalThis.fetch => {
  let pausedUntil = 0;
  return (async (input, init) => {
    // Without a body there is nothing to send: see `encoding`.
    if (!init?.body || now() < pausedUntil) return new Response();
    try {
      const response = await ingest()(input, { ...init, signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(init.signal ? [init.signal] : [])]) });
      if (response.ok) return response;
      if (!REFUSED.includes(response.status)) throw new Error(`it answered with ${response.status}`);
      console.warn(`Loglane refused some telemetry, which is lost: it answered with ${response.status}`);
    } catch (error) {
      pausedUntil = now() + PAUSE_MS;
      console.warn(`Loglane did not take the telemetry, so none is sent for ${PAUSE_MS / 1000} seconds:`, error);
    }
    return new Response();
  }) as typeof globalThis.fetch;
};

const appOf = (env: Bound): App => ({ stack: env.ALCHEMY_STACK_NAME, stage: env.ALCHEMY_STAGE });

/** Where a signal goes, once there is an event: the environment is empty while the Worker starts. */
export const destination = (env: Bound, signal: AlchemyTelemetry.RelaySignal, dataset: Dataset = ({ stage }) => stage) => ({
  url: `http://loglane/otel/v1/${signal}`,
  headers: {
    "x-loglane-token": env.LOGLANE_TOKEN,
    "x-loglane-dataset": typeof dataset === "string" ? dataset : dataset(appOf(env)),
  },
});

/** A log of several things is a list, and Loglane would show no message: they go as a single text. */
const asText = ({ body, ...log }: LogRecord): LogRecord => ({ ...log, body: body?.arrayValue ? { stringValue: textOf(body) } : body });
const textOf = (value: AnyValue): string => (value.arrayValue ? value.arrayValue.values.map(textOf).join(" ") : String(Object.values(value)[0]));

const encoding = Layer.effect(
  OtlpSerialization.OtlpSerialization,
  Effect.map(OtlpSerialization.OtlpSerialization, (to) => ({
    ...to,
    logs: (data) =>
      to.logs({
        resourceLogs: data.resourceLogs.map((resource) => ({
          ...resource,
          scopeLogs: resource.scopeLogs.map((scope) => ({ ...scope, logRecords: scope.logRecords?.map(asText) })),
        })),
      }),
    // The exporter sends on every event, also when nothing was measured: then it gets no body.
    metrics: (data) => (data.resourceMetrics.some(({ scopeMetrics }) => scopeMetrics.some(({ metrics }) => metrics.length > 0)) ? to.metrics(data) : HttpBody.empty),
  })),
).pipe(Layer.provide(OtlpSerialization.layerProtobuf));

/**
 * Sends the traces, logs and metrics of the Worker it is provided to. It binds the ingest Worker because Cloudflare does
 * not let a Worker call the `workers.dev` address of another one of the account.
 */
export const Telemetry = ({ from, dataset, service = ({ worker }) => worker, signals = ["traces", "logs", "metrics"], redact }: TelemetryOptions = {}) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const host = yield* Cloudflare.Worker;
      const env = (yield* Cloudflare.WorkerEnvironment) as unknown as Bound;

      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const { name: stack, stage } = yield* Stack;
        const target = { stack, stage, ...(typeof from === "function" ? from({ stack, stage }) : from) };
        const { ingest, ingestToken } = yield* ref(target);
        yield* host.bind("Loglane", {
          bindings: [{ type: "service", name: "LOGLANE", service: ingest.workerName }],
          env: { LOGLANE_TOKEN: ingestToken },
          // In `alchemy dev` the app is local and another Loglane is not. Without this, Alchemy looks for it here.
          ...((target.stack !== stack || target.stage !== stage) && { devRemote: { LOGLANE: true } }),
        });
      }

      const exporters = Layer.unwrap(
        Effect.sync(() => {
          const app = appOf(env);
          const serviceName = typeof service === "string" ? service : service({ ...app, worker: host.LogicalId });
          const options = (signal: AlchemyTelemetry.RelaySignal) => ({
            ...destination(env, signal, dataset),
            // The environment is a field of its own in Loglane, `$metadata.environment`.
            resource: { serviceName, attributes: { "alchemy.stack": app.stack, "alchemy.stage": app.stage, "deployment.environment.name": app.stage } },
            // Alchemy makes an exporter per event and flushes it at the end: a send halfway through could be lost.
            exportInterval: "1 hour" as const,
            shutdownTimeout: "10 seconds" as const,
          });
          const layers = {
            traces: () => OtlpTracer.layer(options("traces")),
            logs: () => OtlpLogger.layer(options("logs")),
            // Each event counts from zero and sends what it counted. A total per isolate could not be added up: they
            // come and go, and nothing tells them apart.
            metrics: () => OtlpMetrics.layer({ ...options("metrics"), temporality: "delta" }).pipe(Layer.provideMerge(Layer.sync(Metric.MetricRegistry, () => new Map()))),
          };
          return Layer.mergeAll(Layer.empty, ...signals.map((signal) => layers[signal]()));
        }),
      );
      const encoded = redact ? Redaction.layer(redact).pipe(Layer.provide(encoding)) : encoding;
      const client = clientOf(send(() => env.LOGLANE.fetch.bind(env.LOGLANE)));
      return AlchemyTelemetry.layer(exporters.pipe(Layer.provide([encoded, client])));
    }),
  );
