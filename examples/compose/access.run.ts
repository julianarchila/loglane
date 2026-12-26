import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Loglane from "@loglane/alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

const domain = "loglane.example.com";

/** A console that only your team can open. The account needs a Zero Trust organization first. */
export default Alchemy.Stack(
  "LoglaneAccess",
  { providers: Layer.mergeAll(Cloudflare.providers(), Loglane.providers()), state: Cloudflare.state() },
  Effect.gen(function* () {
    // The more specific path wins. These have a key of their own, and no person to sign in: the deploy, API keys, agents.
    yield* Cloudflare.Access.Application("ConsoleKeys", {
      type: "self_hosted",
      destinations: ["api/setup", "api/v1", "mcp"].map((path) => ({ type: "public" as const, uri: `${domain}/${path}` })),
      policies: [{ decision: "bypass", include: ["everyone"] }],
    });
    yield* Cloudflare.Access.Application("Console", {
      type: "self_hosted",
      domain,
      policies: [{ decision: "allow", include: [{ emailDomain: "example.com" }] }],
    });
    const { web } = yield* Loglane.resources({ domain, ownerEmail: "you@example.com" });
    return { console: web.url };
  }),
);
