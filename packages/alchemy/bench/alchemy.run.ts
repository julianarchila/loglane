import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import { resources } from "../src/Loglane.ts";

/** Loglane on its own, to measure it. */
export default Alchemy.Stack(
  "LoglaneBench",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const { api, ingest, workspaceId } = yield* resources();
    return { api: api.url, ingest: ingest.url, workspaceId };
  }),
);
