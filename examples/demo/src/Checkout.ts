import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Loglane from "@loglane/alchemy";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { Telemetry } from "./loglane.ts";
import Payments from "./Payments.ts";

/** Takes orders: `POST /orders`. With `?mode=error` or `?mode=slow` the bank fails or takes 2 s, to have something to find. */
export default class Checkout extends Cloudflare.Worker<Checkout>()(
  "Checkout",
  { main: import.meta.url },
  Effect.gen(function* () {
    const payments = yield* Loglane.httpClient(Payments);

    const charge = Effect.fn("order.charge")(function* (mode: string) {
      const response = yield* payments.post("http://payments/charges", { urlParams: { mode }, headers: { "x-card": "4242 4242 4242 4242" } });
      return response.status === 200;
    });

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://checkout");
        if (request.method !== "POST" || url.pathname !== "/orders") return HttpServerResponse.text("POST /orders?mode=ok|error|slow\n", { status: 404 });
        const charged = yield* charge(url.searchParams.get("mode") ?? "ok");
        return HttpServerResponse.jsonUnsafe({ charged }, { status: charged ? 201 : 502 });
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Telemetry)),
) {}
