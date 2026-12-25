import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import Checkout from "./src/Checkout.ts";

/**
 * The same shop in a stack of its own, which sends to the Loglane of `alchemy.run.ts`. Deploy that one first, to the
 * same stage: `alchemy deploy connect.run.ts --stage <stage>`.
 */
export default Alchemy.Stack(
  "LoglaneShop",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const checkout = yield* Checkout;
    return { shop: checkout.url.as<string>() };
  }),
);
