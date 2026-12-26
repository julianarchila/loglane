import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Loglane from "@loglane/alchemy";
import * as Effect from "effect/Effect";
import { answer } from "./answer.ts";

/** Sends its traces and metrics, and leaves the logs to Cloudflare, which also knows when it kills the Worker. */
export default class Split extends Cloudflare.Worker<Split>()(
  "Split",
  Effect.gen(function* () {
    const logs = yield* Cloudflare.Workers.ObservabilityDestination.ref("CloudflareLogs");
    return {
      main: import.meta.url,
      limits: { cpuMs: 50 },
      observability: {
        enabled: true,
        logs: { enabled: true, invocationLogs: true, persist: false, destinations: [logs.slug] },
      },
    };
  }),
  Effect.succeed({ fetch: answer }).pipe(Effect.provide(Loglane.Telemetry({ signals: ["traces", "metrics"] }))),
) {}
