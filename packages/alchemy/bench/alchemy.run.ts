import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { providers, resources } from "../src/index.ts";

/** Loglane on its own, to measure it. */
export default Alchemy.Stack(
  "LoglaneBench",
  { providers: Layer.mergeAll(Cloudflare.providers(), providers()), state: Alchemy.localState() },
  Effect.gen(function* () {
    const { api, ingest, workspaceId } = yield* resources({ ownerEmail: "owner@example.com" }).pipe(RemovalPolicy.destroy());
    return { api: api.url, ingest: ingest.url, workspaceId };
  }),
);
