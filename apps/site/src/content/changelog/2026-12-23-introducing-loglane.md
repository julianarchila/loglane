---
title: "Loglane: open-source observability built for agents"
lede: "Loglane keeps your logs, traces and metrics in one place, on your own Cloudflare account, with an MCP server your coding agent can query."
description: "Loglane is open-source, OpenTelemetry-native observability on your own Cloudflare account, with an MCP server your coding agent can query. MIT licensed."
date: 2026-12-23
why: |
  A coding agent can only find what broke in production if it can read the telemetry. Loglane gives the agent the same logs, traces and metrics you have, so it can find the cause and check that the fix worked.
howTo: |
  1. Run `bunx loglane install` and follow the steps. You need git, bun and Docker, plus a Cloudflare account on the Workers Paid plan with R2 enabled and a domain on it.
  2. Create an ingest token in **Settings → Ingest tokens**, then point any OpenTelemetry SDK at your Loglane domain. The [OpenTelemetry guide](/docs/send-data/opentelemetry) lists the variables to set.
  3. Create an API key on the **MCP** page and add the server at `https://<your domain>/mcp` to your coding agent.
related:
  - { label: "Deploy Loglane", href: "/docs/get-started/deploy" }
  - { label: "Quickstart", href: "/docs/get-started/quickstart" }
  - { label: "MCP server", href: "/docs/agents/mcp" }
---

Loglane takes [OpenTelemetry](/docs/send-data/opentelemetry) and [plain JSON](/docs/send-data/json-events), and gives you search, traces, error tracking, alerts and dashboards over the same events.

### Built for agents

Every Loglane comes with an [MCP server](/docs/agents/mcp) that covers its whole API. Ask your coding agent which service had the most errors in the last hour, and it queries your telemetry to answer.

### Works with the Sentry SDKs

If your app already uses a Sentry SDK, [change its DSN](/docs/send-data/sentry). Its errors become issues, and its logs and traces go to Explorer.

### Runs on your Cloudflare account

Loglane is MIT licensed and free to self-host. You pay Cloudflare for what it uses, your events stay in your own R2 bucket and you choose how long to keep them. If you would rather not run it, Loglane Cloud is the same app hosted by us, in early access.
