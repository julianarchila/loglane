import * as Cloudflare from "@alchemy.run/cloudflare";
import type * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import type { Stack } from "alchemy/Stack";
import * as AlchemyTelemetry from "alchemy/Telemetry";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as OtlpSerialization from "effect/observability/OtlpSerialization";
import * as OtlpTracer from "effect/observability/OtlpTracer";
import * as Redacted from "effect/Redacted";
import { INGEST_PREFIX } from "./ids.ts";

export interface TelemetryOptions {
  /** `Cloudflare.Worker.ref(Loglane.INGEST, { stack, stage })`. */
  readonly ingest: Effect.Effect<Cloudflare.Worker, never, Stack>;
  /** `Alchemy.Random.ref(Loglane.INGEST_TOKEN, { stack, stage })`. */
  readonly token: Effect.Effect<Alchemy.Random, never, Stack>;
  /** The Loglane dataset the traces go to. Defaults to the stage. */
  readonly dataset?: (app: { readonly stack: string; readonly stage: string }) => string;
}

interface Bound {
  readonly LOGLANE: { readonly fetch: typeof globalThis.fetch };
  readonly LOGLANE_TOKEN: string;
  readonly ALCHEMY_STACK_NAME: string;
  readonly ALCHEMY_STAGE: string;
}

/**
 * Sends the traces of the Worker it is provided to through a service binding. Alchemy's own `Telemetry.layerOtlp` sends
 * to a url, and Cloudflare does not let a Worker call the `workers.dev` address of another one of the account.
 */
export const Telemetry = ({ ingest, token, dataset = ({ stage }) => stage }: TelemetryOptions) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const host = yield* Cloudflare.Worker;
      const env = (yield* Cloudflare.WorkerEnvironment) as unknown as Bound;

      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const { workerName } = yield* ingest;
        const { text } = yield* token;
        yield* host.bind("Loglane", {
          bindings: [{ type: "service", name: "LOGLANE", service: workerName }],
          env: { LOGLANE_TOKEN: text.pipe(Output.map((value) => Redacted.make(INGEST_PREFIX + Redacted.value(value)))) },
        });
      }

      return AlchemyTelemetry.layer(
        // Built for each event: the environment is empty while the Worker starts.
        Layer.unwrap(
          Effect.sync(() =>
            OtlpTracer.layer({
              url: "http://loglane/otel/v1/traces",
              headers: { "x-loglane-token": env.LOGLANE_TOKEN, "x-loglane-dataset": dataset({ stack: env.ALCHEMY_STACK_NAME, stage: env.ALCHEMY_STAGE }) },
              resource: { serviceName: host.LogicalId },
              // Alchemy makes an exporter per event and flushes it at the end: a send halfway through could be lost.
              exportInterval: "1 hour",
              shutdownTimeout: "10 seconds",
            }).pipe(
              Layer.provide([OtlpSerialization.layerProtobuf, FetchHttpClient.layer]),
              Layer.provide(Layer.succeed(FetchHttpClient.Fetch, ((input, init) => env.LOGLANE.fetch(input, init)) as typeof fetch)),
            ),
          ),
        ),
      );
    }),
  );
