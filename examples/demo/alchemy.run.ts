import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Loglane from "@loglane/alchemy";
import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import Checkout from "./src/Checkout.ts";

/** A shop with traffic, and the Loglane that observes it. */
export default Alchemy.Stack(
  "LoglaneDemo",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const loglane = yield* Loglane.resources({ ownerEmail: "demo@example.com" });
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
      env: { LOGLANE: loglane.ingest, LOGLANE_TOKEN: loglane.ingestToken },
    });
    return { console: loglane.web.url.as<string>(), mcp: Output.interpolate`${loglane.api.url}/mcp`, shop: checkout.url.as<string>() };
  }),
);
