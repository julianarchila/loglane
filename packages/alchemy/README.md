# @loglane/alchemy

Loglane as [Alchemy](https://alchemy.run) resources. It has two parts, and the rest is plain Alchemy.

## Deploy it

`resources` declares a Loglane in your stack and returns what you may want from it. `providers` goes with Cloudflare's:

```ts
export default Alchemy.Stack(
  "Loglane",
  { providers: Layer.mergeAll(Cloudflare.providers(), Loglane.providers()), state: Cloudflare.state() },
  Effect.gen(function* () {
    const { web, api, ingest, ingestToken } = yield* Loglane.resources({ ownerEmail: "you@example.com" });
    return { console: web.url };
  }),
);
```

Without `Loglane.providers()` it compiles, but the deploy stops with `Provider not found for Loglane.UnfinishedUploads`.

It can go in the stack of an app or in one of its own. Each one uses one of the 20 Basin Pipelines that a Cloudflare account has by default, so with many stages it is better to share.

## Destroy it

What holds data is protected: `alchemy destroy`, or a change that would replace it, stops before it touches anything. For the stages that can go, give Loglane Alchemy's own `RemovalPolicy`:

```ts
const { stage } = yield* Alchemy.Stack;
const loglane = Loglane.resources();
const { web } = yield* stage === "prod" ? loglane : loglane.pipe(RemovalPolicy.destroy());
```

- Your policy counts for all of Loglane. With `RemovalPolicy.retain()`, `destroy` leaves it running and forgets it.
- The policy is the one of the last deploy. To destroy a protected Loglane, deploy it with `RemovalPolicy.destroy()` first.
- `destroy` then deletes all the telemetry, also with traffic coming in.
- `RemovalPolicy.protect(stage === "prod")` is not enough: with `false` it says nothing, and the other stages stay protected.

## Send traces to it

`Telemetry` sends the traces of an Effect Worker through a service binding. It takes the ingest Worker and its token, as references:

```ts
// loglane.ts
const from = { stack: "Loglane", stage: "prod" };

export const Telemetry = Loglane.Telemetry({
  ingest: Cloudflare.Worker.ref(Loglane.INGEST, from),
  token: Alchemy.Random.ref(Loglane.INGEST_TOKEN, from),
});
```

```ts
Effect.gen(function* () {
  // your Worker
}).pipe(Effect.provide(Telemetry));
```

- Without `stage`, it is the stage being deployed. Without `stack`, the same stack: this works from the first deploy.
- Another stack has to be deployed first, in the same Cloudflare account and with the same state store.
- Traces go to a dataset named after the stage. When several apps share a Loglane, keep them apart with `dataset: ({ stack, stage }) => ...`.

`Loglane.httpClient(OtherWorker)` calls another Worker in the same trace.

## From anywhere else

To a Loglane in another account, or deployed with the installer, use Alchemy's own `Telemetry.layerOtlp`:

```ts
Alchemy.Telemetry.layerOtlp({
  url: "https://otel.example.com",
  headers: { "x-loglane-token": token, "x-loglane-dataset": "prod" },
  serviceName: "checkout",
});
```

To a `workers.dev` address of the same account, Cloudflare answers with error 1042 unless the Worker has the `global_fetch_strictly_public` compatibility flag.

A Worker that is not written with Effect binds the resources itself: `env: { LOGLANE: ingest, LOGLANE_TOKEN: ingestToken }`.

`examples/demo` has both cases: `alchemy.run.ts` deploys Loglane with the app, and `connect.run.ts` uses that one from another stack.
