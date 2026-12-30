import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";
import { identity } from "effect/Function";
import * as Tracer from "effect/Tracer";
import { type RelayOptions, relay } from "./relay.ts";
import { Ingest } from "./Telemetry.ts";

const BODY = '{"resourceSpans":[]}';

/** Yields the relay in a pretend Worker and posts to it, once for each status that Loglane answers with. */
async function post(path: string, options: RelayOptions = {}, statuses = [200], client?: HttpClient.HttpClient) {
  const requests: Array<{ url: string; headers: Headers; body: string }> = [];
  const answers = [...statuses];
  const fetch = async (url: string | URL, init?: RequestInit) => {
    requests.push({ url: String(url), headers: new Headers(init?.headers), body: Buffer.from(init?.body as Uint8Array).toString() });
    return new Response(null, { status: answers.shift() });
  };
  const env: Record<string, unknown> = {};
  const handler = await Effect.runPromise(
    relay(options).pipe(
      Effect.provideService(Ingest, { env: env as never, worker: "Web", dataset: ({ stage }) => stage, serviceName: "web", signals: [], redact: undefined }),
    ) as Effect.Effect<Effect.Effect<HttpServerResponse.HttpServerResponse, never, HttpServerRequest.HttpServerRequest>>,
  );
  // The Worker gets its environment only once it is running.
  Object.assign(env, { LOGLANE: { fetch }, LOGLANE_TOKEN: "lli_secret", ALCHEMY_STACK_NAME: "Shop", ALCHEMY_STAGE: "prod" });

  const spans: string[] = [];
  const tracer = Tracer.make({
    span: (span) => {
      spans.push(span.name);
      return new Tracer.NativeSpan(span);
    },
  });
  const answered: number[] = [];
  for (const _ of statuses) {
    const request = new Request(`https://shop.example.com${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: BODY });
    const response = await Effect.runPromise(
      handler.pipe(
        Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(request)),
        Effect.withTracer(tracer),
        client ? Effect.provideService(HttpClient.HttpClient, client) : identity,
      ),
    );
    answered.push(response.status);
  }
  return { requests, answered, spans };
}

test("passes the body on through the ingest binding, with the token, and adds no span", async () => {
  const { requests, answered, spans } = await post("/telemetry/v1/traces");
  expect(answered).toEqual([200]);
  expect(requests.map(({ url, body }) => [url, body])).toEqual([["http://loglane/otel/v1/traces", BODY]]);
  expect(requests[0]?.headers.get("x-loglane-token")).toBe("lli_secret");
  expect(requests[0]?.headers.get("x-loglane-dataset")).toBe("prod");
  expect(requests[0]?.headers.get("content-type")).toBe("application/json");
  expect(spans).toEqual([]);
});

test("keeps the options of Alchemy's relay, and the dataset", async () => {
  expect((await post("/telemetry/v1/logs", { signals: ["traces"] })).answered).toEqual([404]);
  expect((await post("/telemetry/v1/logs", { maxBytes: 5 })).answered).toEqual([413]);
  const refused = await post("/telemetry/v1/logs", { authorize: Effect.succeed(false) });
  expect([refused.answered, refused.requests.length]).toEqual([[403], 0]);
  expect((await post("/telemetry/v1/logs", { dataset: ({ stack }) => `${stack}-web` })).requests[0]?.headers.get("x-loglane-dataset")).toBe("Shop-web");
});

test("what the app does to authorize goes with its own client", async () => {
  const asked: string[] = [];
  const session = HttpClient.make((request) => {
    asked.push(request.url);
    return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 401 })));
  });
  const authorize = HttpClient.get("https://auth.example.com/me").pipe(
    Effect.map(({ status }) => status === 200),
    Effect.orDie,
  );
  const { requests, answered } = await post("/telemetry/v1/traces", { authorize: authorize as never }, [200], session);
  expect([asked, answered, requests.length]).toEqual([["https://auth.example.com/me"], [403], 0]);
});

test("a batch that Loglane refuses does not stop the next one", async () => {
  expect((await post("/telemetry/v1/traces", {}, [400, 200])).answered).toEqual([502, 200]);
});
