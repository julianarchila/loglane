# @loglane/alchemy

Loglane as [Alchemy](https://alchemy.run) resources, and the telemetry of your Effect Workers in it. There are few pieces, and what is around them is plain Alchemy.

| Piece            | What it is                                                   |
| ---------------- | ------------------------------------------------------------ |
| `resources(...)` | A whole Loglane, declared in your stack                      |
| `providers()`    | What Alchemy needs to deploy it, next to Cloudflare's        |
| `Telemetry(...)` | A layer that sends the traces, logs and metrics of a Worker  |
| `exporters(...)` | The same three, for what outlives an event                   |
| `logger`         | Loglane as one more logger, next to your own                 |
| `relay(...)`     | Passes on the telemetry of a page                            |
| `ref(...)`       | A Loglane of this or another stack: its ingest and its token |

## Install it

It is not on npm: each version is a file in the [releases](https://github.com/julianarchila/loglane/releases), with the Workers and the console already built. To change version, install the URL of another one.

```sh
bun add https://github.com/julianarchila/loglane/releases/download/alchemy-v0.2.0/loglane-alchemy.tgz
bun add alchemy@2.0.0-beta.88 @alchemy.run/cloudflare@2.0.0-beta.88 effect@4.2.2 @effect/platform-bun @effect/platform-node
```

Alchemy 2 is a beta: these are the versions this is tested with, and a newer one may break it.

To try a change of this repository in another project, `bun run pack` in `packages/alchemy` leaves the same file in `dist`.

## Deploy it

```ts
// alchemy.run.ts
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Loglane from "@loglane/alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export default Alchemy.Stack(
  "Loglane",
  { providers: Layer.mergeAll(Cloudflare.providers(), Loglane.providers()), state: Cloudflare.state() },
  Effect.gen(function* () {
    const { web } = yield* Loglane.resources({ ownerEmail: "you@example.com" });
    return { console: web.url };
  }),
);
```

You need:

- A Cloudflare account with the Workers Paid plan.
- Docker on the machine that deploys, the first time: it builds the image that deletes old telemetry. With `retention: false` you do not.
- An Alchemy profile that can create account API tokens. With an OAuth login, it is the scopes `account_api_tokens:create` and `r2-catalog.write`. Or bring your own token, with `apiToken`.

Then sign in to the console with your email and the password that Alchemy generated:

```sh
bunx alchemy deploy --stage prod
bunx alchemy state read Loglane/prod/Loglane/OwnerPassword --reveal | jq -r .attr.text.__redacted__
```

The path is `<stack>/<stage>/Loglane/OwnerPassword`. That is the owner's password for good: if you change it in the console, a deploy that changes `ownerEmail` or `domain` puts it back.

### One for production, and one for everything else

What we suggest is a stack only for Loglane, with two stages that all your apps share: `prod`, and `dev` for local development, previews and tests.

```ts
const { stage } = yield* Alchemy.Stack;
const { web } = yield* Loglane.resources({ ownerEmail: "you@example.com", retention: stage === "prod" ? "30 days" : "7 days" });
```

Each app then [chooses one](#send-telemetry-to-it) by its own stage, and has a dataset in it.

- Production is apart because Loglane groups issues by service and error, whatever their dataset: together, an error of someone's laptop would open again an issue that you resolved in production.
- A dataset is a label, not a wall: whoever is in the workspace sees all of them, and they are kept for the same days.
- Its name has only `a-z`, `0-9`, `.`, `_` and `-`, and a workspace makes up to 100 on its own. Use one for each app, not for each pull request.

It can also go in the stack of an app, and then each stage has its own. Each one takes one of the 20 Basin Pipelines that an account has by default.

### Options

| Option        | Default       |                                                                                                                                                       |
| ------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ownerEmail`  |               | Who signs in first, and invites the others                                                                                                            |
| `domain`      | `workers.dev` | Serves the console at this name, and the ingest at `events.`, `otel.` and `otel-grpc.` before it                                                      |
| `retention`   | `"30 days"`   | How long to keep the telemetry. Whole days, at least 2; `false` keeps everything                                                                      |
| `emailFrom`   | no email      | The sender of sign-in codes, invites and alerts. Its domain has to be onboarded to Cloudflare's Email Service                                         |
| `ingestLimit` | `100_000`     | Requests a minute, of all the apps together. An event of a Worker makes up to 3, one for each signal, or more past 1,000 spans or logs. More are lost |
| `apiToken`    | one is made   | Your own Cloudflare token. Choose it in the first deploy: it cannot change later                                                                      |

`domain` can be added, or taken off, later. The first time, Cloudflare takes a few minutes to make the certificates: until then the names do not answer.

For `emailFrom`, Alchemy can onboard a subdomain in the same stack. An email in the first minute after that can still fail:

```ts
const zone = Cloudflare.Zone.Zone.lookup({ name: "example.com" });
yield* Cloudflare.Email.SendingSubdomain("Mail", { zoneId: zone.zoneId, name: "loglane.example.com" });
```

`retention` runs every night in a small container that lives for the minutes it needs. Cloudflare's Analytics Engine keeps its own copy, for the charts, for three months, whatever this says.

The token that Alchemy makes writes files only in Loglane's bucket, but Cloudflare gives its other permissions for a whole account: it can read the Analytics Engine and the R2 SQL tables, and write the R2 catalogs. If the account has others of those, consider one just for Loglane.

Your own `apiToken` needs these permissions: `Account Analytics Read`, `Workers R2 Data Catalog Write` and `Workers R2 SQL Read` on the account, and `Workers R2 Storage Write`. After the first deploy, the last one can be just `Workers R2 Storage Bucket Item Write` on the `Lake` bucket.

What `resources` returns are the Alchemy resources themselves (`web`, `api`, `ingest`) and the secrets it made (`ingestToken`, `apiKey`, `ownerPassword`), to use as any other. In the state, the two keys are without their prefix: `llk_` for `Loglane/ApiKey`, and `lli_` for `Loglane/LoglaneIngestToken`. A setting of the api that is not an option, such as signing in with GitHub, is a binding:

```ts
const { api } = yield* Loglane.resources({ ownerEmail });
yield* api.bind("GitHub", { env: { GITHUB_CLIENT_ID: id, GITHUB_CLIENT_SECRET: secret } });
```

## Send telemetry to it

`Telemetry` is a layer for an Effect Worker. Make it once and give it to each one:

```ts
// loglane.ts
import * as Loglane from "@loglane/alchemy";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";

export const Telemetry = Loglane.Telemetry({
  from: Effect.flatMap(Stage, (stage) => Loglane.ref({ stack: "Loglane", stage: stage === "prod" ? "prod" : "dev" })),
  dataset: "shop",
  serviceName: ({ worker }) => `shop-${worker}`.toLowerCase(),
});
```

```ts
// Shop.ts
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Metric from "effect/Metric";
import { Telemetry } from "./loglane.ts";

const orders = Metric.counter("orders", { incremental: true });

export default class Shop extends Cloudflare.Worker<Shop>()(
  "Shop",
  { main: import.meta.url },
  Effect.succeed({
    fetch: Effect.gen(function* () {
      yield* Effect.logInfo("order taken");
      yield* Metric.update(orders, 1);
      return HttpServerResponse.text("ok");
    }).pipe(Effect.withSpan("order")),
  }).pipe(Effect.provide(Telemetry)),
) {}
```

There is no more to it: `yield* Shop` in your stack deploys it. Effect's own spans, logs and metrics are what it sends, also from the Durable Objects of that Worker. A span that fails becomes an issue, and so does an error in a log.

An issue shows in seconds. The rest can take about a minute, so an empty console right after a deploy is normal. To check it without the console, `POST <console>/api/v1/telemetry/<workspaceId>/sql` with the API key: `workspaceId` is another thing that `resources` returns, and `<console>/api/openapi.json` has every route.

| Option        | Default                |                                                                                                                                                                                                         |
| ------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `from`        | this stack, this stage | Which Loglane: `Loglane.ref({ stack, stage })`, or an Effect that chooses it. In this same stack, both can go in the first deploy. Another has to be there already, in the same account and state store |
| `dataset`     | the stage              | Where in it: a name, or `({ stack, stage }) => ...`                                                                                                                                                     |
| `serviceName` | the id of the Worker   | Its name in Loglane: a text, or `({ stack, stage, worker }) => ...`. Two apps with a Worker `Api` need it, or their issues mix                                                                          |
| `signals`     | all                    | Any of `"traces"`, `"logs"` and `"metrics"`                                                                                                                                                             |
| `redact`      |                        | Changes what is sent, for what Loglane must not store                                                                                                                                                   |

```ts
Loglane.Telemetry({
  from: Loglane.ref({ stack: "Loglane", stage: "prod" }),
  dataset: ({ stack, stage }) => `${stack}-${stage}`.toLowerCase(),
  redact: (text, attribute) => (attribute === "email" ? "[email]" : text.replace(/\b\d{16}\b/g, "[card]")),
});
```

The stage of the app is in every event, as `$metadata.environment`, and the stack as `alchemy.stack`: filter by them to see a single preview, or only what is yours.

`redact` gets every text and number that the app wrote: the values of attributes, with the name of the attribute, and also, without one, messages, errors, names and descriptions. Only what a metric measured stays as it is. An object is a single text: with `annotateLogs({ customer: { email } })`, it gets the whole customer, for the attribute `customer`.

Loglane then masks cards, tokens and keys on its own, so a value can also arrive as `******`.

It does not change what the Worker writes to its console, which Cloudflare keeps in Workers Logs: turn those off with `observability` if they must not be there either.

What it does not do:

- It never makes the app fail or wait. If Loglane does not answer, that isolate drops its telemetry for 30 seconds and says so in the console.
- It sends nothing from the constructor of a Durable Object, nor from a fiber that goes on after the event that started it: [`exporters` does](#what-outlives-its-event).
- An attribute is cut at 2,048 characters, and an event at 16 KB. The conversations of an agent are kept apart, with up to 1 MB of text per span.
- When Cloudflare stops the Worker, for its CPU or memory limit, it sends nothing. [Cloudflare can tell](#what-a-worker-cannot-tell).

### With a logger of your own

An app that sets its loggers replaces the ones there are, Loglane's too. `Loglane.logger` goes next to yours, and sends each log with the event it is from:

```ts
export const Logs = Logger.layer([Logger.withLeveledConsole(mine), Loglane.logger]);
```

Provide it to your handlers. Provide it also under the other layers of the Worker, with `Layer.provideMerge(Logs)` at the end, if they keep the context they are built with: the tools of an agent do.

Do not add another exporter of logs or metrics, such as `Axiom.Telemetry`, to the same Worker: only one of them gets those.

### What outlives its event

`Telemetry` ends with each event. For what goes on after it, such as the run of an agent in a Durable Object, `exporters` gives the same exporters as a plain layer of Effect, which lives as long as what builds it. It takes its options from `Telemetry`, and does not compile without it:

```ts
const exporters = yield* Loglane.exporters(); // Layer.Layer<OtlpExporter.Flusher>
```

It sends traces and logs every five seconds while there are any, so it does not keep an idle object awake. Metrics go only when its `Flusher` is told to, or when the layer's scope closes. So flush at the end of each event of the object, alarms included, and of what goes on after one:

```ts
yield* OtlpExporter.Flusher.use(({ flush }) => flush);
```

A counter or a histogram sends what changed since the last time; a gauge and a summary, all they have. If Cloudflare evicts the object, what was not sent yet is lost, and so are the spans still open.

Loglane shows as a conversation the spans with the same `gen_ai.conversation.id`, of the [GenAI conventions](https://opentelemetry.io/docs/specs/semconv/gen-ai/), also when they are of several traces.

### In local development

`alchemy dev` runs your Workers on your machine, and they send to the Loglane that `from` says, which has to be deployed: Loglane itself does not run there, as its storage is only in Cloudflare. Nothing else changes, and `$metadata.environment` is your own stage, such as `dev_ana`.

### From anywhere else

A Worker that is not written with Effect takes the resources as bindings, and posts OTLP to `http://loglane/otel/v1/traces` through them:

```ts
const { ingest, ingestToken } = yield* Loglane.ref({ stack: "Loglane", stage: "prod" });
yield* Cloudflare.Worker("Plain", { main, env: { LOGLANE: ingest, LOGLANE_TOKEN: ingestToken } });
```

To a Loglane of another account, or deployed with the installer, use Alchemy's own `Telemetry.layerOtlp`:

```ts
Alchemy.Telemetry.layerOtlp({
  url: "https://otel.example.com",
  headers: { "x-loglane-token": token, "x-loglane-dataset": "prod" },
  serviceName: "checkout",
});
```

A Worker cannot call the `workers.dev` address of another one of its account: Cloudflare answers with error 1042. That is why `Telemetry` uses a binding.

## From the browser

`relay` takes what a page sends to its own Worker, and passes it on to the Loglane of its `Telemetry`. The page never has the token.

```ts
const isTelemetry = (url: string) => new URL(url, "http://worker").pathname.startsWith("/telemetry/v1/");

// Without this, every batch of the page is one more trace of the Worker.
const quiet = Alchemy.Telemetry.layer(Layer.succeed(HttpMiddleware.TracerDisabledWhen, ({ url }) => isTelemetry(url)));

Effect.gen(function* () {
  const telemetry = yield* Loglane.relay({
    // It is a public endpoint. Better than this, let in only who has signed in.
    authorize: Effect.map(HttpServerRequest, ({ headers }) => headers["sec-fetch-site"] === "same-origin"),
  });
  return {
    fetch: Effect.gen(function* () {
      const { url } = yield* HttpServerRequest;
      if (isTelemetry(url)) return yield* telemetry;
      // the rest of your Worker
    }),
  };
}).pipe(Effect.provide(Layer.mergeAll(Telemetry, quiet)));
```

In the page, use Effect's own exporters. A call to your API with Effect's `HttpClient` continues in the same trace:

```ts
Otlp.layerJson({ baseUrl: `${location.origin}/telemetry`, resource: { serviceName: "shop-web" } });
```

- It sends to the Loglane of the Worker's own `Telemetry`, so it needs it. It takes a `dataset`, and the options of Alchemy's `Telemetry.relay`, except `route`.
- It passes on what the page sends as it is: `redact` does not change it. Give it a `dataset` of its own to keep it apart from what your Worker says.
- It spends the same `ingestLimit` as your Workers, and whoever gets past `authorize` can use it up. Check a session there, or a `Cloudflare.RateLimit`.
- An error that fails a span becomes an issue. Its stack trace is the minified one.
- For readable stack traces, or a page without Effect, use the [Sentry SDK](https://loglane.dev/docs/send-data/sentry). Its DSN has an ingest token that anyone can read: create one for it.

## What a Worker cannot tell

When Cloudflare stops a Worker, for its CPU limit for example, what the Worker had to send is lost. Cloudflare can send its own logs:

```ts
const { ingest, ingestToken } = yield* Loglane.resources({ ownerEmail });

const logs = yield* Cloudflare.Workers.ObservabilityDestination("Logs", {
  url: Output.interpolate`${ingest.url.as<string>()}/otel/v1/logs`,
  headers: { "x-loglane-token": ingestToken, "x-loglane-dataset": "prod" },
  logpushDataset: "opentelemetry-logs",
  // In the stack that creates Loglane: it learns the token at the end of the deploy, and Cloudflare tries it before.
  skipPreflightCheck: true,
});
```

```ts
observability: { enabled: true, logs: { enabled: true, persist: false, destinations: [logs.slug] } },
```

- An uncaught error or a stopped Worker becomes an issue. It takes from 2 to 5 minutes to show.
- The service is the Worker's name in Cloudflare, not the id that `Telemetry` uses.
- `persist: false` keeps no copy in Cloudflare.
- What the Worker prints arrives twice: from `Telemetry` and from Cloudflare. A dataset of its own keeps the copies apart. To have only one, use `Loglane.Telemetry({ signals: ["traces", "metrics"] })`: the logs then have Cloudflare's trace id instead of yours, and Effect's all have level `info`.
- Leave Cloudflare's `traces` off next to `Telemetry`: they are the same requests again, in another trace. They are useful for a Worker with no telemetry of its own, with one more destination for `opentelemetry-traces`.
- With `domain`, the URL is `https://otel.<domain>/v1/logs`.
- Never set it on Loglane's own Workers: each log that arrives would cause another.

## Only for your team

With `domain`, Cloudflare Access can ask who opens the console. The account needs a Zero Trust organization: it is free for up to 50 users, an account has only one, and it cannot be deleted.

```ts
// The more specific path wins. These check a key of their own: the deploy, the API, the CLI and the agents.
yield* Cloudflare.Access.Application("ConsoleKeys", {
  type: "self_hosted",
  destinations: ["api/setup", "api/v1", "mcp"].map((path) => ({ type: "public" as const, uri: `${domain}/${path}` })),
  policies: [{ decision: "bypass", include: ["everyone"] }],
});
yield* Cloudflare.Access.Application("Console", {
  type: "self_hosted",
  domain,
  policies: [{ decision: "allow", include: [{ emailDomain: "example.com" }] }],
});
```

- The ingest is at other names (`events.`, `otel.` and `otel-grpc.`), so it stays open.
- Loglane still asks for its own sign-in after Access.
- To share dashboards outside the team, add `share`, `snapshot`, `api/public` and `_nuxt` to the paths.

These three are in [examples/compose](../../examples/compose).

## Upgrade it

Update the package and deploy again, to the same stage and with the same state store:

```sh
bunx alchemy plan --stage prod
bunx alchemy deploy --stage prod
```

- It updates what is there, with traffic coming in. The data, the accounts, the password and the keys stay the same.
- Read the plan first. A `replace` or a `delete` of something that holds data does not go ahead: the deploy stops with `Refusing to replace ...`, before it touches anything.
- **Do not take the protection off to get past that message.** Loglane cannot write to its table with other fields: the deploy would succeed and the ingest would keep answering 200, but nothing new would be stored. Stay on the version you have, or move to a new deployment as below.

### Go back

Deploy the previous version again. Before you do, know that:

- It only works between versions with the same database migrations. When the newer one added some, in `packages/store`, the deploy of the previous one fails with `RewrittenMigrationHistoryError`, and the way out is a newer version.
- A version from before a feature may not be able to remove it, and the deploy then stops halfway. What was running keeps running. Deploy the newer version again to repair it.

### When a version needs a new deployment

It is when the plan wants to replace the `Stream` or the `Sink`. The telemetry is not copied:

1. Deploy the new version as another stack or stage, next to the one you have.
2. Point your apps to it, with `from` in `Telemetry`.
3. Keep the old one to look at its history, and destroy it when you no longer need it. Dashboards and alerts have to be made again.

## Destroy it

What holds data is protected: `alchemy destroy`, or a change that would replace it, stops before it touches anything. For the stages that can go, give Loglane Alchemy's own `RemovalPolicy`:

```ts
import * as RemovalPolicy from "alchemy/RemovalPolicy";

const { stage } = yield* Alchemy.Stack;
const loglane = Loglane.resources({ ownerEmail });
const { web } = yield* stage === "prod" ? loglane : loglane.pipe(RemovalPolicy.destroy());
```

- Deploy with it, and then `bunx alchemy destroy --stage <stage>`.
- Your policy counts for all of Loglane. With `RemovalPolicy.retain()`, `destroy` leaves it running and forgets it.
- The policy is the one of the last deploy. To destroy a protected Loglane, deploy it with `RemovalPolicy.destroy()` first.
- `destroy` then deletes all the telemetry, also with traffic coming in.
- `RemovalPolicy.protect(stage === "prod")` is not enough: with `false` it says nothing, and the other stages stay protected.

## Limits

- Every deploy updates the api and its container, also when nothing changed. It is Alchemy's doing, and does no harm.
- Alchemy cannot choose where Cloudflare keeps the data, such as only in the EU, for all the places Loglane writes to. If you need that, this is not for you yet.
