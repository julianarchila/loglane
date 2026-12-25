import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Loglane from "@loglane/alchemy";
import * as Alchemy from "alchemy";

/** The Loglane that the shop sends its traces to: the one `alchemy.run.ts` deploys, from that stack or from any other. */
const from = { stack: "LoglaneDemo" };

export const Telemetry = Loglane.Telemetry({
  ingest: Cloudflare.Worker.ref(Loglane.INGEST, from),
  token: Alchemy.Random.ref(Loglane.INGEST_TOKEN, from),
  dataset: ({ stack, stage }) => (stack === from.stack ? stage : `${stack}-${stage}`.toLowerCase()),
});
