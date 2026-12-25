import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Loglane from "@loglane/alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import Checkout from "./src/Checkout.ts";

/** A shop with traffic, and the Loglane that observes it. */
export default Alchemy.Stack(
  "LoglaneDemo",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const checkout = yield* Checkout;
    yield* Cloudflare.Worker("Customers", {
      main: new URL("./src/Customers.ts", import.meta.url).pathname,
      compatibility: { date: "2026-11-01" },
      workersDev: false,
      crons: ["* * * * *"],
      env: { CHECKOUT: checkout },
    });
    yield* Cloudflare.Worker("Traffic", {
      main: new URL("./src/Traffic.ts", import.meta.url).pathname,
      compatibility: { date: "2026-11-01" },
      workersDev: false,
      crons: ["* * * * *"],
      env: { LOGLANE: yield* Loglane.Service, LOGLANE_TOKEN: (yield* Loglane.IngestToken).text },
    });
    const loglane = yield* Loglane.Console;
    return { console: loglane.url, mcp: loglane.mcp, shop: checkout.url.as<string>() };
  }).pipe(Effect.provide(Loglane.layer({ ownerEmail: "demo@example.com" }))),
);
