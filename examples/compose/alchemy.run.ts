import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Loglane from "@loglane/alchemy";
import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import Shop from "./src/Shop.ts";
import Split from "./src/Split.ts";

/** A page that sends its telemetry through its own Worker, and Workers that Cloudflare itself reports on. */
export default Alchemy.Stack(
  "LoglaneCompose",
  { providers: Layer.mergeAll(Cloudflare.providers(), Loglane.providers()), state: Alchemy.localState() },
  Effect.gen(function* () {
    const { stage } = yield* Alchemy.Stack;
    const { api, ingest, web, ingestToken, workspaceId } = yield* Loglane.resources({ ownerEmail: "owner@example.com", retention: false }).pipe(RemovalPolicy.destroy());

    const destination = (id: string, signal: "traces" | "logs") =>
      Cloudflare.Workers.ObservabilityDestination(id, {
        url: Output.interpolate`${ingest.url.as<string>()}/otel/v1/${signal}`,
        headers: { "x-loglane-token": ingestToken, "x-loglane-dataset": `${stage}-cloudflare` },
        logpushDataset: `opentelemetry-${signal}`,
        // Loglane only knows the token once it is all deployed, and Cloudflare would try it before.
        skipPreflightCheck: true,
      });
    const traces = yield* destination("CloudflareTraces", "traces");
    const logs = yield* destination("CloudflareLogs", "logs");

    const plain = yield* Cloudflare.Worker("Plain", {
      main: new URL("./src/Plain.ts", import.meta.url).pathname,
      compatibility: { date: "2026-11-01" },
      limits: { cpuMs: 50 },
      observability: {
        enabled: true,
        traces: { enabled: true, persist: false, destinations: [traces.slug] },
        logs: { enabled: true, invocationLogs: true, persist: false, destinations: [logs.slug] },
      },
    });
    const shop = yield* Shop;
    const split = yield* Split;
    return { console: web.url, api: api.url, ingest: ingest.url, workspaceId, shop: shop.url, plain: plain.url, split: split.url };
  }),
);
