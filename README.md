<p align="center">
  <a href="https://loglane.dev">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="apps/docs/public/logo-dark.svg">
      <img src="apps/docs/public/logo-light.svg" alt="Loglane" height="56">
    </picture>
  </a>
</p>

<h3 align="center">Open-source, OpenTelemetry-native observability, built for agents</h3>

<p align="center">
  Logs, traces and metrics for your services and your AI agents, on your own Cloudflare account.
</p>

<p align="center">
  <a href="https://loglane.dev">Website</a> ·
  <a href="https://loglane.dev/docs">Docs</a> ·
  <a href="https://loglane.dev/docs/get-started/quickstart">Quickstart</a> ·
  <a href="https://loglane.dev/docs/agents/mcp">MCP server</a> ·
  <a href="https://loglane.dev/docs/api">API reference</a> ·
  <a href="https://console.loglane.dev">Loglane Cloud</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/outliers-dark.webp">
    <img src=".github/readme/outliers-light.webp" alt="Loglane's latency heatmap with the slow requests boxed. Outliers shows that 86% of them are in eu-west, against 24% of the rest.">
  </picture>
</p>

<p align="center">
  <a href="https://ply.link/discord"><img src="https://img.shields.io/badge/Discord-join%20us-5865F2?logo=discord&logoColor=white" alt="Join us on Discord"></a>
  <a href="https://github.com/coreplanelabs/loglane/releases/latest"><img src="https://img.shields.io/github/v/release/coreplanelabs/loglane" alt="Latest release"></a>
  <a href="https://loglane.polystatus.dev"><img src="https://polystatus.dev/badge/loglane.svg?style=rounded&amp;kind=polystatus" alt="Loglane status"></a>
  <a href="https://github.com/coreplanelabs/loglane/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fcoreplanelabs%2Floglane%2Fbadges%2Fcoverage.json" alt="Test coverage"></a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/coreplanelabs/loglane"><img src="https://api.scorecard.dev/projects/github.com/coreplanelabs/loglane/badge" alt="OpenSSF Scorecard"></a>
</p>

Loglane is a self-hosted observability platform that runs on Cloudflare Workers. Send it OpenTelemetry or plain JSON, then search logs, follow traces, chart metrics, track errors, see what your AI agents do and cost, and set alerts. Events are stored as Apache Iceberg tables in your own R2 bucket.

Coding agents such as Claude Code, Cursor and Codex get the same access through an MCP server, so they can find what broke in production and check that a fix worked.

## Features

- **[Logs, traces and metrics](https://loglane.dev/docs/send-data)** over OTLP/HTTP, OTLP/gRPC or JSON, from any OpenTelemetry SDK, the Collector, Vector, Fluent Bit or `curl`. Already on a [Sentry SDK](https://loglane.dev/docs/send-data/sentry)? Change its DSN.
- **[Explorer](https://loglane.dev/docs/explore/explorer)**: filter, group and calculate over any field, with full-text search and [log patterns](https://loglane.dev/docs/explore/patterns).
- **[SQL](https://loglane.dev/docs/query/sql)** over your events, with joins, CTEs and window functions, from the Explorer, the API, the CLI or your agent.
- **[Heatmaps and outliers](https://loglane.dev/docs/explore/outliers)**: draw a box over the slow requests and see what they have in common.
- **[Distributed tracing](https://loglane.dev/docs/explore/traces)**: a waterfall and a diagram of every service, database and API a request touched.
- **[Services and service map](https://loglane.dev/docs/monitor/services)**: latency, error rate and throughput per service, endpoint and dependency.
- **[Agents observability](https://loglane.dev/docs/monitor/agents)**: read every conversation your agents have, with its cost, tool calls, failures and scores.
- **[Error tracking](https://loglane.dev/docs/monitor/issues)**: errors grouped into issues as they arrive, reopened when they come back.
- **[Alerts](https://loglane.dev/docs/monitor/alerts) and [cron monitoring](https://loglane.dev/docs/monitor/heartbeats)**, sent to Slack, Discord, email or a webhook.
- **[Dashboards](https://loglane.dev/docs/monitor/dashboards), [deploy markers](https://loglane.dev/docs/monitor/markers) and [snapshots](https://loglane.dev/docs/monitor/snapshots)**, shared with a link or embedded in another page.
- **[MCP server](https://loglane.dev/docs/agents/mcp), [CLI](https://loglane.dev/docs/agents/cli) and [agent skills](https://loglane.dev/docs/agents/skills)** that cover the whole API. An agent can only change what its API key's scopes allow.
- **[Secret scrubbing and ingest rules](https://loglane.dev/docs/send-data/ingest-rules)**: mask, drop, sample or extract before anything is stored.
- **Workspaces** with members, roles, invites, API keys and an [audit trail](https://loglane.dev/docs/concepts/audit-trail).

| Service map                                                                                                                                                                                                                                                       | Trace view                                                                                                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| <picture><source media="(prefers-color-scheme: dark)" srcset="apps/site/public/screens/dark/map.webp"><img src="apps/site/public/screens/light/map.webp" alt="Loglane's service map, with payments and its calls to api.stripe.com marked as degraded"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="apps/site/public/screens/dark/trace.webp"><img src="apps/site/public/screens/light/trace.webp" alt="A checkout trace across five services in Loglane, with the call to Stripe taking most of the request"></picture> |

| Agent trace                                                                                                                                                                                                                                                                                                  | Cost by model                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| <picture><source media="(prefers-color-scheme: dark)" srcset="apps/site/public/screens/dark/agent.webp"><img src="apps/site/public/screens/light/agent.webp" alt="A support agent's trace in Loglane: its model calls, the tools it ran, and the Qdrant, PostgreSQL and Stripe calls behind them"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset=".github/readme/agent-models-dark.webp"><img src=".github/readme/agent-models-light.webp" alt="Cost per model over a day in Loglane, with a deploy marked where the cost goes up"></picture> |

## Deploy

You need a Cloudflare account on the **Workers Paid** plan ($5 a month) with **R2 enabled**, a domain on that account, [bun](https://bun.sh), and Docker running with [buildx](https://docs.docker.com/build/install-buildx/).

```sh
bunx loglane install
```

The installer downloads Loglane into `./loglane`, signs in to Cloudflare, asks for your domain, creates the storage and deploys the workers. To update later, run `git pull && bun install && bun run loglane deploy` in that folder. The [deploy guide](https://loglane.dev/docs/get-started/deploy) covers each step, and [configuration](https://loglane.dev/docs/self-host/configuration) lists every setting and limit.

The installer sends an [anonymous install count](https://loglane.dev/docs/self-host/configuration#install-count): a random id, the command, whether it started, finished or stopped (and at which step), and the version. Set `LOGLANE_TELEMETRY=0` to turn it off.

If you'd rather not run it yourself, [Loglane Cloud](https://console.loglane.dev) is the same app, hosted.

## Send data

Create an ingest token in **Settings → Tokens**. These examples send to Loglane Cloud. On your own deployment, use your domain in place of `loglane.dev`, and in place of `console.loglane.dev` for the MCP server.

**OpenTelemetry**, from any SDK or the Collector:

```sh
OTEL_EXPORTER_OTLP_ENDPOINT=https://otel.loglane.dev
OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
OTEL_EXPORTER_OTLP_HEADERS=x-loglane-token=lli_...,x-loglane-dataset=prod
OTEL_SERVICE_NAME=checkout
```

**JSON events**, sent to `/v1/<dataset>/<service>`:

```sh
curl https://events.loglane.dev/v1/prod/checkout \
  -H "x-loglane-token: lli_..." \
  -d '[{"level":"error","message":"payment declined","user.id":42,"duration":120}]'
```

More in [Send data](https://loglane.dev/docs/send-data), including gRPC, Vector, Fluent Bit and syslog.

## Connect your coding agent

Create an API key in **Settings → API keys**. In Claude Code, add the skills and the MCP server:

```sh
claude plugin marketplace add coreplanelabs/loglane
claude plugin install loglane@loglane
claude mcp add --scope user --transport http loglane https://console.loglane.dev/mcp \
  --header "Authorization: Bearer llk_..."
```

For Cursor, Codex, OpenCode and others, run `npx skills add coreplanelabs/loglane` and add the [MCP server](https://loglane.dev/docs/agents/mcp) to the agent's configuration. Then ask:

- "Checkout's error rate jumped after lunch. What broke?"
- "Which endpoint got slower since yesterday's deploy?"
- "Add OpenTelemetry to this service and check the traces arrive."

A coding agent can also [do the whole setup](https://loglane.dev/docs/get-started/agents), from instrumenting your project to checking that events arrive.

## How it works

```
             events.<domain>    ┐
             otel.<domain>      ├─▶ ingest worker ─▶ Basin Pipelines ─▶ Basin Catalog (Iceberg on R2)
             otel-grpc.<domain> ┘        │                                    ▲
                                         └─▶ Analytics Engine                 │ Basin SQL
                                                   ▲                          │
  <domain> ─▶ web worker (Nuxt UI) ──service binding──▶ api worker ───────────┘
                                                          ├─ D1 (people, workspaces, members, keys)
                                                          ├─ a Durable Object per workspace (dashboards, alerts, issues…)
                                                          └─ lake-ops container (daily retention)
```

Event lists, traces and full-text search read the Iceberg tables. Charts, counts and alert checks run on a sampled copy in Analytics Engine, which is faster. You choose how long data is kept (30 days by default). See [Architecture](https://loglane.dev/docs/self-host/architecture) and [Storage and retention](https://loglane.dev/docs/concepts/storage).

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) explains how to run Loglane locally and where everything is. Report bugs and ask for features in [issues](https://github.com/coreplanelabs/loglane/issues), and report vulnerabilities [privately](SECURITY.md).

## License

[MIT](LICENSE)

Loglane is made by [Polylane](https://polylane.com/?ref=loglane).
