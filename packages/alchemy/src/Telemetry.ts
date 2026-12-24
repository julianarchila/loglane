import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Namespace from "alchemy/Namespace";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as AlchemyTelemetry from "alchemy/Telemetry";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as OtlpSerialization from "effect/observability/OtlpSerialization";
import * as OtlpTracer from "effect/observability/OtlpTracer";
import * as Redacted from "effect/Redacted";

export const SERVICE_ID = "LoglaneIngest";
export const INGEST_PREFIX = "lli_";

/** The Worker that takes telemetry in. Only its identity is here, so an app never bundles what deploys it. */
// biome-ignore lint/complexity/noBannedTypes: `{}` is how Alchemy writes a Worker with no RPC methods.
export class Service extends Cloudflare.Worker<Service, {}>()(SERVICE_ID) {}

/** Groups Loglane's resources. */
export const NAMESPACE = "Loglane";

/** Always in Loglane's namespace: otherwise each Worker that asks for it would create its own, and ingest would refuse it. */
export const IngestToken = Alchemy.Random("LoglaneIngestToken", { bytes: 24 }).pipe(Namespace.set(NAMESPACE));

/** Sends the traces of the Worker it is provided to, with no URL or token to configure. Each stage gets its own dataset. */
export const Telemetry = Layer.unwrap(
  Effect.gen(function* () {
    const { LogicalId: serviceName } = yield* Cloudflare.Worker;
    const env = yield* Cloudflare.WorkerEnvironment;
    const token = yield* (yield* IngestToken).text;
    const send = yield* Cloudflare.Workers.Fetch(yield* Service);

    const transport = Layer.effect(
      HttpClient.HttpClient,
      Effect.gen(function* () {
        const context = yield* Effect.context<RuntimeContext>();
        return HttpClient.make((request) =>
          Effect.gen(function* () {
            return yield* send(
              HttpClientRequest.setHeaders(request, {
                "x-loglane-token": INGEST_PREFIX + Redacted.value(yield* token),
                "x-loglane-dataset": String((env as Record<string, unknown>).ALCHEMY_STAGE),
              }),
            );
          }).pipe(
            Effect.provideContext(context),
            Effect.mapError((reason) => new HttpClientError.HttpClientError({ reason })),
          ),
        );
      }),
    );

    return AlchemyTelemetry.layer(
      OtlpTracer.layer({
        url: "http://loglane/otel/v1/traces",
        resource: { serviceName },
        // Alchemy makes an exporter per event and flushes it at the end: a send halfway through could be lost.
        exportInterval: "1 hour",
        shutdownTimeout: "10 seconds",
      }).pipe(Layer.provide([OtlpSerialization.layerProtobuf, transport])),
    );
  }),
).pipe(Layer.provide(Cloudflare.Workers.FetchBinding));
