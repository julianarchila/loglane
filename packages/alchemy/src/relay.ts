import * as Cloudflare from "@alchemy.run/cloudflare";
import * as AlchemyTelemetry from "alchemy/Telemetry";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { HttpServerRequest } from "effect/http/HttpServerRequest";
import { type Bound, clientOf, type Dataset, destination } from "./Telemetry.ts";

export interface RelayOptions<R = never> extends Omit<AlchemyTelemetry.RelayOptions<R>, "route"> {
  /** The Loglane dataset it goes to. Defaults to the stage of the app. */
  readonly dataset?: Dataset;
}

/**
 * Alchemy's `Telemetry.relay` into the Loglane that the `Telemetry` of this Worker sends to: takes what a browser sends,
 * and passes it on with the ingest token, which never reaches the page. Yield it while the Worker starts, and answer with
 * what it returns.
 *
 * On its own, Alchemy's relay sends to a URL, and a Worker cannot reach the `workers.dev` address of another one of the
 * account. This one goes through the service binding of `Telemetry`.
 */
export const relay = Effect.fn(function* <R = never>({ dataset, authorize, ...options }: RelayOptions<R> = {}) {
  const env = (yield* Cloudflare.WorkerEnvironment) as unknown as Bound;
  // Not the client of `Telemetry`, which stops for a while after a failure: here anyone could cause one with a bad body,
  // and stop everybody else's. Each browser hears of its own failure, and its exporter waits by itself.
  const client = clientOf(((input, init) => env.LOGLANE.fetch(input, init)) as typeof globalThis.fetch);
  return Effect.contextWith((app: Context.Context<R | HttpServerRequest>) =>
    AlchemyTelemetry.relay({
      ...options,
      // What the app does to authorize goes with its own client, and not to Loglane.
      ...(authorize && { authorize: Effect.provideContext(authorize, app) }),
      route: (signal) => Effect.succeed([destination(env, signal, dataset)]),
    }).pipe(
      // Passing it on is not part of what the app does.
      Effect.withTracerEnabled(false),
      Effect.provide(client),
    ),
  );
});
