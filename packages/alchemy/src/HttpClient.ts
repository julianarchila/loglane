import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

/**
 * An `HttpClient` that calls another Worker through a service binding, in the same trace.
 *
 * `Cloudflare.Workers.Fetch` sends the request as it is, with no span and no `traceparent`, so the other Worker would
 * start a new trace. Effect's `HttpClient` adds both.
 */
export const httpClient = Effect.fn(function* <R>(worker: Effect.Effect<Cloudflare.Worker, never, R>) {
  const send = yield* Cloudflare.Workers.Fetch(yield* worker);
  return HttpClient.make(
    (request) =>
      send(request).pipe(
        Effect.mapError((reason) => new HttpClientError.HttpClientError({ reason })),
        // `send` asks for `RuntimeContext` only so that it is not used while the Worker starts; it does not read it.
      ) as Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>,
  );
}, Effect.provide(Cloudflare.Workers.FetchBinding));
