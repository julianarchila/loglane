import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Loglane from "@loglane/alchemy";
import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import Checkout from "./src/Checkout.ts";

/** A shop with traffic, and the Loglane that observes it. */
export default Alchemy.Stack(
  "LoglaneDemo",
  { providers: Layer.mergeAll(Cloudflare.providers(), Loglane.providers()), state: Alchemy.localState() },
  Effect.gen(function* () {
    const { stage } = yield* Alchemy.Stack;
    const resources = Loglane.resources({ ownerEmail: "demo@example.com" });
    // The demo's data is protected, as it is by default. Any other stage is to try something and destroy it.
    const loglane = yield* stage === "demo" ? resources : resources.pipe(RemovalPolicy.destroy());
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
