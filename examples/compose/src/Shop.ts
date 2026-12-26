import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Loglane from "@loglane/alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpMiddleware from "effect/http/HttpMiddleware";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { Telemetry } from "./loglane.ts";

const isTelemetry = (url: string) => new URL(url, "http://shop").pathname.startsWith("/telemetry/v1/");

/** What the page sends is not a request worth a trace, and anyone could fill Loglane with failed ones. */
const quiet = Alchemy.Telemetry.layer(Layer.succeed(HttpMiddleware.TracerDisabledWhen, ({ url }) => isTelemetry(url)));

/** Serves the page of `src/page`, takes its orders, and passes its telemetry on. */
export default class Shop extends Cloudflare.Worker<Shop>()(
  "Shop",
  { main: import.meta.url, assets: "./dist" },
  Effect.gen(function* () {
    // Anyone can post here: only a page of this same Worker is let in.
    const telemetry = yield* Loglane.relay({
      authorize: Effect.map(HttpServerRequest, ({ headers }) => headers["sec-fetch-site"] === "same-origin"),
    });
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        if (isTelemetry(request.url)) return yield* telemetry;
        if (new URL(request.url, "http://shop").pathname !== "/orders") return HttpServerResponse.empty({ status: 404 });
        yield* Effect.logInfo("order taken").pipe(Effect.withSpan("order.save"));
        return HttpServerResponse.jsonUnsafe({ ok: true }, { status: 201 });
      }),
    };
  }).pipe(Effect.provide(Layer.mergeAll(Telemetry, quiet))),
) {}
