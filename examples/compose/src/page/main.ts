import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Metric from "effect/Metric";
import * as Otlp from "effect/observability/Otlp";

/** Sends to the page's own Worker, which knows the token. */
const Telemetry = Otlp.layerJson({
  baseUrl: `${location.origin}/telemetry`,
  resource: { serviceName: "shop-web" },
  tracerExportInterval: "1 second",
  loggerExportInterval: "1 second",
  metricsExportInterval: "2 seconds",
});
const runtime = ManagedRuntime.make(Layer.provideMerge(Telemetry, FetchHttpClient.layer));

const clicks = Metric.counter("shop.clicks", { incremental: true });
const order = Effect.gen(function* () {
  yield* Metric.update(clicks, 1);
  yield* Effect.logInfo("ordering");
  const { status } = yield* HttpClient.post(`${location.origin}/orders`);
  if (new URLSearchParams(location.search).has("fail")) return yield* Effect.fail(new Error("lost in the browser"));
  return status;
}).pipe(Effect.withSpan("order.click"));

document.querySelector("button")?.addEventListener("click", async () => {
  const exit = await runtime.runPromiseExit(order);
  (document.querySelector("output") as HTMLOutputElement).value = Exit.isSuccess(exit) ? String(exit.value) : "failed";
});
