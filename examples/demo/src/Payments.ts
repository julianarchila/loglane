import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Metric from "effect/Metric";
import { Telemetry } from "./loglane.ts";

class BankDown extends Data.TaggedError("BankDown") {}

const charges = Metric.counter("charges", { description: "Charges, by how they ended", incremental: true });

/** A pretend bank: `mode` decides how it behaves. */
const authorize = Effect.fn("bank.authorize")(
  function* (mode: string | null) {
    yield* Effect.sleep(mode === "slow" ? "2 seconds" : "20 millis");
    if (mode === "error") return yield* new BankDown();
  },
  Effect.onExit((exit) => Metric.update(Metric.withAttributes(charges, { outcome: exit._tag }), 1)),
);

/** Charges for orders. It has no public url: only `Checkout` calls it. */
export default class Payments extends Cloudflare.Worker<Payments>()(
  "Payments",
  { main: import.meta.url, workersDev: false },
  Effect.gen(function* () {
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        yield* Effect.logInfo("charging").pipe(Effect.annotateLogs({ card: request.headers["x-card"] ?? "none" }));
        yield* authorize(new URL(request.url, "http://payments").searchParams.get("mode"));
        return HttpServerResponse.jsonUnsafe({ charged: true });
      }).pipe(
        Effect.tapError((error) => Effect.logError("charge failed", error)),
        Effect.catchTag("BankDown", () => Effect.succeed(HttpServerResponse.jsonUnsafe({ error: "The bank does not answer" }, { status: 502 }))),
      ),
    };
  }).pipe(Effect.provide(Telemetry)),
) {}
