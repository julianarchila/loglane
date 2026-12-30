import * as Cloudflare from "@alchemy.run/cloudflare";
import type { Stack } from "alchemy/Stack";
import type { Stage } from "alchemy/Stage";
import * as AlchemyTelemetry from "alchemy/Telemetry";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Metric from "effect/Metric";
import * as OtlpExporter from "effect/observability/OtlpExporter";
import * as OtlpLogger from "effect/observability/OtlpLogger";
import * as OtlpMetrics from "effect/observability/OtlpMetrics";
import type { AnyValue } from "effect/observability/OtlpResource";
import * as OtlpSerialization from "effect/observability/OtlpSerialization";
import * as OtlpTracer from "effect/observability/OtlpTracer";
import * as Redaction from "./redact.ts";
import { ref } from "./ref.ts";

type LogRecord = NonNullable<OtlpLogger.LogsData["resourceLogs"][number]["scopeLogs"][number]["logRecords"]>[number];

type Signal = "traces" | "logs" | "metrics";

/** What the app that sends is deployed as. */
interface App {
  readonly stack: string;
  readonly stage: string;
}

/** The name of a dataset of Loglane, or how to get it from the app that sends to it. */
export type Dataset = string | ((app: App) => string);

export interface TelemetryOptions {
  /** The Loglane to send to, such as `Loglane.ref({ stack, stage })`. Defaults to the one of the app's own stack and stage. */
  readonly from?: Effect.Effect<Effect.Success<ReturnType<typeof ref>>, never, Stack | Stage>;
  /** The Loglane dataset it goes to. Defaults to the stage of the app. */
  readonly dataset?: Dataset;
  /** The name of the service, which also tells its issues apart from those of others. Defaults to the id of the Worker. */
  readonly serviceName?: string | ((app: App & { readonly worker: string }) => string);
  /** What to send. Leave out `traces` next to `Cloudflare.Telemetry()`: a Worker has a single tracer. Defaults to all. */
  readonly signals?: ReadonlyArray<Signal>;
  /** Changes any text or number before it is sent, for what Loglane must not store. The console's logs stay as they are. */
  readonly redact?: Redaction.Redact;
}

/** What `Telemetry` binds to a Worker, and what Alchemy does. */
interface Bound {
  readonly LOGLANE: { readonly fetch: typeof globalThis.fetch };
  readonly LOGLANE_TOKEN: string;
  readonly ALCHEMY_STACK_NAME: string;
  readonly ALCHEMY_STAGE: string;
}

/** The Loglane that a Worker is bound to, and what `Telemetry` says of all that it sends. `exporters` and `relay` need it. */
export class Ingest extends Context.Service<
  Ingest,
  {
    /** Empty while the Worker starts. */
    readonly env: Bound;
    readonly worker: string;
    readonly dataset: Dataset;
    readonly serviceName: NonNullable<TelemetryOptions["serviceName"]>;
    readonly redact: Redaction.Redact | undefined;
  }
>()("@loglane/alchemy/Ingest") {}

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
export const destination = (env: Bound, signal: Signal, dataset: Dataset) => ({
  url: `http://loglane/otel/v1/${signal}`,
  headers: {
    "x-loglane-token": env.LOGLANE_TOKEN,
    "x-loglane-dataset": typeof dataset === "string" ? dataset : dataset(appOf(env)),
  },
});

/** A log of several things is a list, and Loglane would show no message: they go as a single text. */
const asText = ({ body, ...log }: LogRecord): LogRecord => ({ ...log, body: body?.arrayValue ? { stringValue: textOf(body) } : body });
const textOf = (value: AnyValue): string => (value.arrayValue ? value.arrayValue.values.map(textOf).join(" ") : String(Object.values(value)[0]));

type OtlpMetric = OtlpMetrics.MetricsData["resourceMetrics"][number]["scopeMetrics"][number]["metrics"][number];

/** The metric with only the points that counted something, if there are any. A gauge says how much there is, also when it is zero. */
const changed = ({ sum, histogram, ...metric }: OtlpMetric): OtlpMetric[] => {
  if (sum) {
    const dataPoints = sum.dataPoints.filter(({ asDouble, asInt }) => Number(asDouble ?? asInt) !== 0);
    return dataPoints.length ? [{ ...metric, sum: { ...sum, dataPoints } }] : [];
  }
  if (histogram) {
    const dataPoints = histogram.dataPoints.filter(({ count }) => Number(count) !== 0);
    return dataPoints.length ? [{ ...metric, histogram: { ...histogram, dataPoints } }] : [];
  }
  return [metric];
};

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
    // The exporter sends every time, with a zero for what did not change. Each point is an event in Loglane, so those are
    // left out, and with nothing else there is no body.
    metrics: (data) => {
      const resourceMetrics = data.resourceMetrics.map((resource) => ({
        ...resource,
        scopeMetrics: resource.scopeMetrics.map((scope) => ({ ...scope, metrics: scope.metrics.flatMap(changed) })),
      }));
      return resourceMetrics.some(({ scopeMetrics }) => scopeMetrics.some(({ metrics }) => metrics.length > 0)) ? to.metrics({ resourceMetrics }) : HttpBody.empty;
    },
  })),
).pipe(Layer.provide(OtlpSerialization.layerProtobuf));

/** What sends the logs of the event, or of the object, that a fiber runs in. */
const Sender = Context.Reference<Logger.Logger<unknown, unknown> | undefined>("@loglane/alchemy/Sender", { defaultValue: () => undefined });

/**
 * Sends each log with the exporters of whatever is running, and does nothing without them. It is always the same one, so
 * an app with loggers of its own puts it next to them, and a layer that keeps the loggers it was built with, before any
 * event, still sends. `Telemetry` and `exporters` add it on their own to the loggers there are.
 */
export const logger: Logger.Logger<unknown, void> = Logger.make((options) => {
  options.fiber.getRef(Sender)?.log(options);
});

/** Sends what was measured since the last time. */
const SendMetrics = Context.Reference<Effect.Effect<void>>("@loglane/alchemy/SendMetrics", { defaultValue: () => Effect.void });

/**
 * Metrics go when a trace or a log does, when the `Flusher` is told to, and at the end. The timer of Effect's exporter
 * never stops, also with nothing to send, and a Durable Object with a timer cannot sleep: so it has none.
 */
const metricsOf = (options: Parameters<typeof OtlpMetrics.make>[0]) =>
  Layer.effect(
    SendMetrics,
    Effect.gen(function* () {
      const alone = yield* Layer.build(Layer.fresh(OtlpExporter.layerFlusher));
      // A total could not be added up: events, isolates and objects come and go, and nothing tells them apart.
      yield* OtlpMetrics.make({ ...options, exportInterval: Duration.infinity, temporality: "delta" }).pipe(Effect.provideContext(alone));
      const { flush } = Context.get(alone, OtlpExporter.Flusher);
      yield* (yield* OtlpExporter.Flusher).register(flush);
      return flush;
    }),
  ).pipe(Layer.provideMerge(Layer.sync(Metric.MetricRegistry, () => new Map())));

/** The client of the traces and logs. */
const withMetrics = Layer.effect(
  HttpClient.HttpClient,
  Effect.gen(function* () {
    const sendMetrics = yield* SendMetrics;
    return HttpClient.tap(yield* HttpClient.HttpClient, () => sendMetrics);
  }),
);

interface Sending {
  readonly signals: ReadonlyArray<Signal>;
  /** Whether they send while they live, or only at the end: a send halfway through an event could be lost. */
  readonly meanwhile: boolean;
}

const exportersOf = ({ env, worker, dataset, serviceName, redact }: Ingest["Service"], { signals, meanwhile }: Sending) => {
  const exporters = Layer.unwrap(
    Effect.sync(() => {
      const app = appOf(env);
      const options = (signal: Signal) => ({
        ...destination(env, signal, dataset),
        resource: {
          serviceName: typeof serviceName === "string" ? serviceName : serviceName({ ...app, worker }),
          // The environment is a field of its own in Loglane, `$metadata.environment`.
          attributes: { "alchemy.stack": app.stack, "alchemy.stage": app.stage, "deployment.environment.name": app.stage },
        },
        exportInterval: meanwhile ? ("5 seconds" as const) : Duration.infinity,
        shutdownTimeout: "10 seconds" as const,
      });
      const layers = {
        traces: () => OtlpTracer.layer(options("traces")),
        logs: () => Layer.merge(Layer.effect(Sender, OtlpLogger.make(options("logs"))), Logger.layer([logger], { mergeWithExisting: true })),
      };
      return Layer.mergeAll(Layer.empty, ...signals.flatMap((signal) => (signal === "metrics" ? [] : [layers[signal]()]))).pipe(
        Layer.provide(meanwhile ? withMetrics : Layer.empty),
        Layer.provideMerge(signals.includes("metrics") ? metricsOf(options("metrics")) : Layer.empty),
        Layer.provideMerge(OtlpExporter.layerFlusher),
      );
    }),
  );
  const encoded = redact ? Redaction.layer(redact).pipe(Layer.provide(encoding)) : encoding;
  const client = clientOf(send(() => env.LOGLANE.fetch.bind(env.LOGLANE)));
  return exporters.pipe(Layer.provide([encoded, client]));
};

/**
 * Sends the traces, logs and metrics of each event of the Worker it is provided to, when the event ends. It binds the
 * ingest Worker because Cloudflare does not let a Worker call the `workers.dev` address of another one of the account.
 */
export const Telemetry = ({
  from = ref(),
  dataset = ({ stage }) => stage,
  serviceName = ({ worker }) => worker,
  signals = ["traces", "logs", "metrics"],
  redact,
}: TelemetryOptions = {}) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const host = yield* Cloudflare.Worker;
      const env = (yield* Cloudflare.WorkerEnvironment) as unknown as Bound;
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const { ingest, ingestToken } = yield* from;
        yield* host.bind("Loglane", {
          bindings: [{ type: "service", name: "LOGLANE", service: ingest.workerName }],
          env: { LOGLANE_TOKEN: ingestToken },
          // Loglane does not run in `alchemy dev`: the app is local, and sends to a deployed one.
          devRemote: { LOGLANE: true },
        });
      }
      const ingest = Ingest.of({ env, worker: host.LogicalId, dataset, serviceName, redact });
      // Alchemy makes these per event, and closes them at its end.
      const perEvent = AlchemyTelemetry.layer(exportersOf(ingest, { signals, meanwhile: false }));
      return Layer.merge(perEvent, Layer.succeed(Ingest, ingest));
    }),
  );

/**
 * The exporters of `Telemetry` as a plain layer of Effect, for what outlives an event: whoever builds the layer decides
 * how long they live. They send every few seconds, only when there is something to send, so that they do not keep a
 * Durable Object awake, and when their `OtlpExporter.Flusher` is told to. A metric alone does not make them send: it
 * waits for the next trace or log.
 */
export const exporters = ({ signals = ["traces", "logs", "metrics"] }: { readonly signals?: ReadonlyArray<Signal> } = {}) =>
  Effect.map(Ingest, (ingest) => exportersOf(ingest, { signals, meanwhile: true }));
