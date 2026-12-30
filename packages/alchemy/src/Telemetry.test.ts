import { expect, spyOn, test } from "bun:test";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Output from "alchemy/Output";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { Self } from "alchemy/Self";
import { Stack } from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import { inMemoryState } from "alchemy/State/InMemoryState";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Metric from "effect/Metric";
import * as OtlpExporter from "effect/observability/OtlpExporter";
import * as Redacted from "effect/Redacted";
import * as Scope from "effect/Scope";
import { ref } from "./ref.ts";
import { exporters, logger, send, Telemetry, type TelemetryOptions } from "./Telemetry.ts";

type Bind = { bindings: Array<{ service: Output.Output<string> }>; env: { LOGLANE_TOKEN: Output.Output<Redacted.Redacted<string>> }; devRemote?: Record<string, boolean> };

/** What a deployed Loglane leaves in Alchemy's state. */
const deployed = (stack: string, stage: string) => ({
  "Loglane/LoglaneIngest": { attr: { workerName: `ingest-of-${stack}-${stage}` } },
  "Loglane/LoglaneIngestToken": { attr: { text: Redacted.make(`${stack}-${stage}`) } },
});
const state = inMemoryState({
  Shop: { prod: deployed("Shop", "prod") },
  Loglane: { prod: deployed("Loglane", "prod"), shared: deployed("Loglane", "shared") },
} as never);

/** Runs `init` in a pretend Worker of the stack `Shop` in `prod`, as a deploy does, and then puts it to work. */
async function deploy<A>(init: Effect.Effect<A, unknown, unknown>) {
  const env: Record<string, unknown> = {};
  const bound: Bind[] = [];
  const runtime: { telemetry?: Layer.Layer<never> } = {};
  const host = { LogicalId: "Checkout", bind: (_: string, data: Bind) => Effect.sync(() => void bound.push(data)) };
  const made = await Effect.runPromise(
    init.pipe(
      Effect.provideService(Self("Cloudflare.Worker") as never, host as never),
      Effect.provideService(Cloudflare.WorkerEnvironment, env as never),
      Effect.provideService(RuntimeContext, runtime as never),
      Effect.provideService(Stack, { name: "Shop", stage: "prod" } as never),
      Effect.provideService(Stage, "prod"),
    ) as Effect.Effect<A>,
  );
  const [binding] = bound as [Bind];
  const { bindings, env: variables } = (await Effect.runPromise(
    Output.evaluate(binding as never, {}).pipe(
      Effect.provide(state),
      Effect.provideService(Stack, { name: "Shop", stage: "prod" } as never),
      Effect.provideService(Stage, "prod"),
    ) as unknown as Effect.Effect<unknown>,
  )) as { bindings: unknown[]; env: { LOGLANE_TOKEN: Redacted.Redacted<string> } };
  const token = variables.LOGLANE_TOKEN;

  const requests: Array<{ url: string; headers: Headers; body: Buffer }> = [];
  const fetch = async (url: string | URL, init?: RequestInit) => {
    requests.push({ url: String(url), headers: new Headers(init?.headers), body: Buffer.from(init?.body as Uint8Array) });
    return new Response(null, { status: 200 });
  };
  // The Worker gets its environment only once it is running.
  Object.assign(env, { LOGLANE: { fetch }, LOGLANE_TOKEN: Redacted.value(token), ALCHEMY_STACK_NAME: "Shop", ALCHEMY_STAGE: "prod" });
  return { made, runtime, bindings, token, requests, devRemote: binding.devRemote };
}

/** Provides `Telemetry` to that Worker, and runs two events of it. */
async function run(options?: TelemetryOptions, event: Effect.Effect<unknown> = Effect.void) {
  const { runtime, ...deployed } = await deploy(Effect.void.pipe(Effect.provide(Telemetry(options))));
  // Alchemy builds the layer again for each event. In a Durable Object, it does so with the layers of the isolate at
  // hand, which have a client of their own.
  await Effect.runPromise(
    Effect.gen(function* () {
      const memo = yield* Layer.makeMemoMap;
      const isolate = yield* Layer.buildWithMemoMap(FetchHttpClient.layer, memo, yield* Effect.scope);
      for (let events = 0; events < 2; events++) {
        const scope = yield* Scope.make();
        const exporters = yield* Layer.buildWithMemoMap(runtime.telemetry as Layer.Layer<never>, memo, scope).pipe(Effect.provideContext(isolate));
        yield* event.pipe(Effect.exit, Effect.withSpan("order"), Effect.provideContext(exporters));
        yield* Scope.close(scope, Exit.void);
      }
    }).pipe(Effect.scoped),
  );
  return deployed;
}

test("binds the ingest Worker, and sends the traces through it", async () => {
  const { bindings, token, requests } = await run();
  expect(bindings).toEqual([{ type: "service", name: "LOGLANE", service: "ingest-of-Shop-prod" }]);
  expect(Redacted.isRedacted(token)).toBe(true);
  expect(requests.map(({ url }) => url)).toEqual(["http://loglane/otel/v1/traces", "http://loglane/otel/v1/traces"]);
  expect(requests[0]?.headers.get("x-loglane-token")).toBe("lli_Shop-prod");
  expect(requests[0]?.headers.get("x-loglane-dataset")).toBe("prod");
});

test("sends to the Loglane of another stack, and of another stage", async () => {
  const to = async (options: TelemetryOptions) => (await run(options)).requests[0]?.headers.get("x-loglane-token");
  expect(await to({ from: ref({ stack: "Loglane" }) })).toBe("lli_Loglane-prod");
  expect(await to({ from: ref({ stack: "Loglane", stage: "shared" }) })).toBe("lli_Loglane-shared");
});

test("the app chooses its Loglane", async () => {
  const { requests } = await run({ from: Effect.flatMap(Stage, (stage) => ref({ stack: "Loglane", stage: stage === "prod" ? "shared" : "other" })) });
  expect(requests[0]?.headers.get("x-loglane-token")).toBe("lli_Loglane-shared");
});

test("in local development, Loglane is the deployed one", async () => {
  expect((await run()).devRemote).toEqual({ LOGLANE: true });
});

test("says the service and the environment in the three signals", async () => {
  for (const [options, service] of [
    [{}, "Checkout"],
    [{ serviceName: "till" }, "till"],
    [{ serviceName: ({ stack, stage, worker }) => `${stack}-${stage}-${worker}` }, "Shop-prod-Checkout"],
  ] as Array<[TelemetryOptions, string]>) {
    const { requests } = await run(options, work);
    expect(requests).toHaveLength(6);
    for (const { body } of requests) {
      // Protobuf writes the length of a text before it.
      const text = (value: string) => Buffer.concat([Buffer.from([value.length]), Buffer.from(value)]);
      expect(body.includes(text(service))).toBe(true);
      expect(body.includes("deployment.environment.name")).toBe(true);
    }
  }
});

test("the app names its dataset", async () => {
  const { requests } = await run({ dataset: ({ stack, stage }) => `${stack}-${stage}`.toLowerCase() });
  expect(requests[0]?.headers.get("x-loglane-dataset")).toBe("shop-prod");
  expect((await run({ dataset: "shops" })).requests[0]?.headers.get("x-loglane-dataset")).toBe("shops");
});

const orders = Metric.counter("orders", { incremental: true });
const work = Effect.gen(function* () {
  yield* Metric.update(orders, 1);
  yield* Effect.logInfo("charged ana@example.com").pipe(Effect.annotateLogs({ customer: { email: "ana@example.com" }, order: "o-1" }));
  yield* Effect.fail(new Error("no card for ana@example.com")).pipe(Effect.withSpan("charge", { attributes: { email: "ana@example.com" } }));
}).pipe(Effect.ignore);

test("sends the three signals, or the ones asked for", async () => {
  const signalsOf = (requests: Array<{ url: string }>) => [...new Set(requests.map(({ url }) => url.replace(/^.*\//, "")))].sort();
  expect(signalsOf((await run({}, work)).requests)).toEqual(["logs", "metrics", "traces"]);
  expect(signalsOf((await run({ signals: ["logs", "metrics"] }, work)).requests)).toEqual(["logs", "metrics"]);
});

test("each event sends only what it counted", async () => {
  const { requests } = await run({ signals: ["metrics"] }, work);
  const double = (value: number) => Buffer.from(new Float64Array([value]).buffer);
  expect(requests.map(({ body }) => [body.includes("orders"), body.includes(double(1)), body.includes(double(2))])).toEqual([
    [true, true, false],
    [true, true, false],
  ]);
});

test("a log of several things is a single text", async () => {
  const { requests } = await run({ signals: ["logs"] }, Effect.logError("not charged", { order: 7 }, [1, "two"], new Error("no card")));
  expect(requests[0]?.body.toString()).toContain('not charged {"order":7} 1 two Error: no card');
});

test("an app with loggers of its own sends its logs too, once", async () => {
  const written: unknown[] = [];
  const mine = Logger.make(({ message }) => void written.push(message));
  const event = Effect.logInfo("order taken");
  const times = async (layer: Layer.Layer<never>) => {
    const { requests } = await run({ signals: ["logs"] }, event.pipe(Effect.provide(layer)));
    return requests.map(({ body }) => body.toString().split("order taken").length - 1);
  };
  expect(await times(Logger.layer([mine]))).toEqual([]);
  expect(await times(Logger.layer([mine, logger]))).toEqual([1, 1]);
  expect(await times(Logger.layer([mine, logger], { mergeWithExisting: true }))).toEqual([1, 1]);
  expect(written).toHaveLength(6);
});

test("the exporters send what goes on after the event that started it", async () => {
  const { made, bindings, requests } = await deploy(exporters().pipe(Effect.provide(Telemetry({ dataset: "agents" }))));
  expect(bindings).toHaveLength(1);
  await Effect.runPromise(
    Effect.gen(function* () {
      const object = yield* Layer.build(made);
      const { flush } = yield* OtlpExporter.Flusher.pipe(Effect.provideContext(object));
      const step = (name: string) => Effect.logInfo(name).pipe(Effect.withSpan(name));
      // An event starts a run and ends: its span is still open, and there is no other event.
      const run = yield* step("model").pipe(Effect.delay(50), Effect.withSpan("run"), Effect.provideContext(object), Effect.forkChild);
      yield* step("submit").pipe(Effect.provideContext(object));
      yield* flush;
      const sent = () => requests.map(({ body }) => body.toString()).join("");
      expect(sent()).toContain("submit");
      expect(sent()).not.toContain("model");
      yield* Fiber.join(run);
      yield* flush;
      expect(sent()).toContain("model");
      expect(sent()).toContain("run");
    }).pipe(Effect.scoped),
  );
  expect(new Set(requests.map(({ url }) => url))).toEqual(new Set(["http://loglane/otel/v1/traces", "http://loglane/otel/v1/logs"]));
  expect(requests[0]?.headers.get("x-loglane-dataset")).toBe("agents");
});

test("the exporters send what was measured since the last flush", async () => {
  const { made, requests } = await deploy(exporters({ signals: ["metrics"] }).pipe(Effect.provide(Telemetry())));
  const double = (value: number) => Buffer.from(new Float64Array([value]).buffer);
  await Effect.runPromise(
    Effect.gen(function* () {
      const object = yield* Layer.build(made);
      const { flush } = yield* OtlpExporter.Flusher.pipe(Effect.provideContext(object));
      yield* Metric.update(orders, 3).pipe(Effect.provideContext(object));
      yield* flush;
      yield* flush;
      yield* Metric.update(orders, 2).pipe(Effect.provideContext(object));
    }).pipe(Effect.scoped),
  );
  // The second flush had nothing to send, and the end sends the rest.
  expect(requests.map(({ body }) => [body.includes(double(3)), body.includes(double(2))])).toEqual([
    [true, false],
    [false, true],
  ]);
});

test("the metrics of the exporters leave no timer behind, so that a Durable Object can sleep", async () => {
  const { made } = await deploy(exporters().pipe(Effect.provide(Telemetry())));
  const timers = spyOn(globalThis, "setTimeout");
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const object = yield* Layer.build(made);
        yield* Metric.update(orders, 1).pipe(Effect.provideContext(object));
        yield* Effect.promise(() => new Promise((resolve) => setImmediate(resolve)));
        expect(timers.mock.calls.filter(([, delay]) => (delay ?? 0) > 0)).toEqual([]);
      }).pipe(Effect.scoped),
    );
  } finally {
    timers.mockRestore();
  }
});

test("the exporters of two apps stay apart, also when one is built inside the other", async () => {
  const [a, b] = [await deploy(exporters().pipe(Effect.provide(Telemetry()))), await deploy(exporters().pipe(Effect.provide(Telemetry({ from: ref({ stack: "Loglane" }) }))))];
  await Effect.runPromise(
    Effect.gen(function* () {
      const outer = yield* Layer.build(a.made);
      const inner = yield* Layer.build(b.made).pipe(Effect.provideContext(outer));
      yield* work.pipe(Effect.withSpan("inner"), Effect.provideContext(inner));
      yield* OtlpExporter.Flusher.use(({ flush }) => flush).pipe(Effect.provideContext(inner));
      expect(a.requests).toHaveLength(0);
      expect(new Set(b.requests.map(({ headers }) => headers.get("x-loglane-token")))).toEqual(new Set(["lli_Loglane-prod"]));
      expect(b.requests).toHaveLength(3);
    }).pipe(Effect.scoped),
  );
});

test("the exporters send a gauge once per flush", async () => {
  const { made, requests } = await deploy(exporters().pipe(Effect.provide(Telemetry())));
  await Effect.runPromise(
    Effect.gen(function* () {
      const object = yield* Layer.build(made);
      yield* Effect.logInfo("full").pipe(Effect.andThen(Metric.update(Metric.gauge("queued"), 0)), Effect.withSpan("queue"), Effect.provideContext(object));
      yield* OtlpExporter.Flusher.use(({ flush }) => flush).pipe(Effect.provideContext(object));
      expect(requests.filter(({ body }) => body.includes("queued"))).toHaveLength(1);
    }).pipe(Effect.scoped),
  );
});

test("the exporters send what `Telemetry` does, unless told otherwise", async () => {
  const sent = async (options?: Parameters<typeof exporters>[0]) => {
    const { made, requests } = await deploy(exporters(options).pipe(Effect.provide(Telemetry({ signals: ["traces"] }))));
    await Effect.runPromise(work.pipe(Effect.withSpan("order"), Effect.provide(made)) as Effect.Effect<unknown>);
    return requests.map(({ url }) => url.replace(/^.*\//, "")).sort();
  };
  expect(await sent()).toEqual(["traces"]);
  expect(await sent({ signals: ["logs"] })).toEqual(["logs"]);
});

test("the exporters always have the `Flusher` that they say", async () => {
  const { made } = await deploy(exporters({ signals: [] }).pipe(Effect.provide(Telemetry())));
  await Effect.runPromise(OtlpExporter.Flusher.pipe(Effect.provide(made)));
});

test("redacts every text, wherever it is", async () => {
  const attributes = new Set<string | undefined>();
  const redact = (text: string, attribute?: string) => {
    if (text.includes("ana@example.com")) attributes.add(attribute);
    return text.replaceAll("ana@example.com", "[email]");
  };
  const everywhere = Effect.gen(function* () {
    yield* work;
    yield* Metric.update(Metric.counter("seen", { description: "of ana@example.com" }), 1);
    yield* Effect.annotateCurrentSpan({ "ana@example.com": 1, tags: ["ana@example.com"] });
  });
  const { requests } = await run({ redact }, everywhere);
  const sent = requests.map(({ body }) => body.toString()).join("");
  expect(sent).toContain("[email]");
  expect(sent).toContain("o-1");
  expect(sent).not.toContain("ana@example.com");
  // An object is a text of its own attribute, and what is not the value of one comes without a name.
  expect([...attributes].sort()).toEqual(["customer", "email", "exception.message", "exception.stacktrace", "tags", undefined]);
});

test("redacts numbers, and leaves the others as numbers", async () => {
  const { requests } = await run(
    { signals: ["traces"], redact: (text) => (text === "4242424242424242" ? "[card]" : text) },
    Effect.annotateCurrentSpan({ card: 4242424242424242, total: 12345 }),
  );
  const sent = requests[0]?.body.toString();
  expect(sent).toContain("[card]");
  expect(sent).not.toContain("12345");
});

test("when Loglane does not answer, it waits before it sends again, and the app never hears of it", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => undefined);
  const answers = ["down", 429, 413, 200];
  let now = 0;
  let sent = 0;
  const ingest = async () => {
    const answer = answers[sent++];
    if (typeof answer !== "number") throw new Error(answer);
    return new Response(null, { status: answer });
  };
  const post = send(
    () => ingest as never,
    () => now * 1000,
  );
  const sentBy: number[] = [];
  // The 413 is about what was sent, so the next one goes right after.
  for (now of [0, 29, 30, 59, 60, 60]) {
    expect((await post("http://loglane", { body: "x" })).status).toBe(200);
    sentBy.push(sent);
  }
  expect(sentBy).toEqual([1, 1, 2, 2, 3, 4]);
  expect(warn).toHaveBeenCalledTimes(3);
  warn.mockRestore();
});
