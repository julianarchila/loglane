import { expect, test } from "bun:test";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Output from "alchemy/Output";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { Self } from "alchemy/Self";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { Telemetry, type TelemetryOptions } from "./Telemetry.ts";

type Bind = { bindings: unknown[]; env: { LOGLANE_TOKEN: Output.Output<Redacted.Redacted<string>> } };

/** Provides `Telemetry` to a pretend Worker, as a deploy does, and then runs an event of it. */
async function run(options: Pick<TelemetryOptions, "dataset"> = {}) {
  const env: Record<string, unknown> = {};
  const bound: Bind[] = [];
  const runtime: { telemetry?: Layer.Layer<never> } = {};
  const host = { LogicalId: "Checkout", bind: (_: string, data: Bind) => Effect.sync(() => void bound.push(data)) };
  const telemetry = Telemetry({
    ingest: Effect.succeed({ workerName: "ingest-prod" } as never),
    token: Effect.succeed({ text: Output.literal(Redacted.make("secret")) } as never),
    ...options,
  });
  await Effect.runPromise(
    Effect.void.pipe(
      Effect.provide(telemetry),
      Effect.provideService(Self("Cloudflare.Worker") as never, host as never),
      Effect.provideService(Cloudflare.WorkerEnvironment, env as never),
      Effect.provideService(RuntimeContext, runtime as never),
    ) as Effect.Effect<void>,
  );
  const [{ bindings, env: variables }] = bound as [Bind];
  const token = await Effect.runPromise(Output.evaluate(variables.LOGLANE_TOKEN, {}) as Effect.Effect<Redacted.Redacted<string>>);

  const requests: Array<{ url: string; headers: Headers }> = [];
  const fetch = async (url: string | URL, init?: RequestInit) => {
    requests.push({ url: String(url), headers: new Headers(init?.headers) });
    return new Response(null, { status: 200 });
  };
  // The Worker gets its environment only once it is running.
  Object.assign(env, { LOGLANE: { fetch }, LOGLANE_TOKEN: Redacted.value(token), ALCHEMY_STACK_NAME: "Shop", ALCHEMY_STAGE: "prod" });
  await Effect.runPromise(Effect.void.pipe(Effect.withSpan("order"), Effect.provide(runtime.telemetry as Layer.Layer<never>)));
  return { bindings, token, requests };
}

test("binds the ingest Worker, and sends the traces through it", async () => {
  const { bindings, token, requests } = await run();
  expect(bindings).toEqual([{ type: "service", name: "LOGLANE", service: "ingest-prod" }]);
  expect(Redacted.isRedacted(token)).toBe(true);
  expect(requests.map(({ url }) => url)).toEqual(["http://loglane/otel/v1/traces"]);
  expect(requests[0]?.headers.get("x-loglane-token")).toBe("lli_secret");
  expect(requests[0]?.headers.get("x-loglane-dataset")).toBe("prod");
});

test("the app names its dataset", async () => {
  const { requests } = await run({ dataset: ({ stack, stage }) => `${stack}-${stage}`.toLowerCase() });
  expect(requests[0]?.headers.get("x-loglane-dataset")).toBe("shop-prod");
});
