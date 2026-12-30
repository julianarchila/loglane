import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as RpcServer from "effect/rpc/RpcServer";
import * as Schema from "effect/Schema";
import { Telemetry } from "./loglane.ts";

const Mode = Schema.Literals(["ok", "error", "slow"]);

export class BankDown extends Schema.TaggedError<BankDown>()("BankDown", {}) {}

/** What `Payments` does for the others. A call goes on in the trace of who makes it: Effect's RPC sees to that. */
export class PaymentsRpc extends RpcGroup.make(Rpc.make("charge", { payload: { mode: Mode, card: Schema.String }, error: BankDown })) {}

const charges = Metric.counter("charges", { description: "Charges, by how they ended", incremental: true });

/** A pretend bank: `mode` decides how it behaves. */
const authorize = Effect.fn("bank.authorize")(
  function* (mode: typeof Mode.Type) {
    yield* Effect.sleep(mode === "slow" ? "2 seconds" : "20 millis");
    if (mode === "error") return yield* new BankDown();
  },
  Effect.onExit((exit) => Metric.update(Metric.withAttributes(charges, { outcome: exit._tag }), 1)),
);

const handlers = PaymentsRpc.toLayer({
  charge: ({ mode, card }) =>
    Effect.logInfo("charging").pipe(
      Effect.annotateLogs({ card }),
      Effect.andThen(authorize(mode)),
      Effect.tapError((error) => Effect.logError("charge failed", error)),
    ),
});

/** Charges for orders. It has no public url: only `Checkout` calls it. */
export default class Payments extends Cloudflare.RpcWorker<Payments>()(
  "Payments",
  { main: import.meta.url, workersDev: false, schema: PaymentsRpc },
  Effect.succeed(RpcServer.toHttpEffect(PaymentsRpc).pipe(Effect.provide(Layer.mergeAll(handlers, RpcSerialization.layerNdjson)))).pipe(Effect.provide(Telemetry)),
) {}
