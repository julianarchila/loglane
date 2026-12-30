import * as Loglane from "@loglane/alchemy";

/** The Loglane that the shop sends its telemetry to: the one `alchemy.run.ts` deploys, from that stack or from any other. */
const stack = "LoglaneDemo";

export const Telemetry = Loglane.Telemetry({
  from: Loglane.ref({ stack }),
  dataset: (app) => (app.stack === stack ? app.stage : `${app.stack}-${app.stage}`.toLowerCase()),
  // Card numbers never reach Loglane.
  redact: (text) => text.replace(/\b(?:\d{4}[ -]?){3}\d{4}\b/g, "[card]"),
});
