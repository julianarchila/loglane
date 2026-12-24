---
title: "See what your AI agents do and cost"
lede: "The new Agents page shows every conversation your AI agents have, what failed and what it cost, from the OpenTelemetry traces you already send."
description: "Read your AI agents' conversations, find the failed ones and track their cost. Plus HTTP endpoint checks on the new Status page, and read-only SQL queries."
date: 2026-12-24
why: |
  An agent can answer with no error and still get it wrong, loop on a tool or cost far more than it should. Seeing the conversation beside its model calls, tools and cost shows which of those happened.
howTo: |
  1. Send your agent's traces as [OpenTelemetry](/docs/send-data/opentelemetry). OpenTelemetry's `gen_ai.*` conventions, the Vercel AI SDK, OpenLLMetry and OpenInference all work as they are.
  2. Add `gen_ai.conversation.id` to group turns into a conversation, and `user.id` to see cost per user.
  3. Open **Agents**. Prompts and replies show if your SDK sends them, and many SDKs need a setting for it.
related:
  - { label: "Agents", href: "/docs/monitor/agents" }
  - { label: "Status", href: "/docs/monitor/status" }
  - { label: "SQL", href: "/docs/query/sql" }
lists:
  - title: Improvements
    items:
      - { area: MCP, text: "An agent can change what its [API key's scopes](/docs/agents/mcp) allow, with no extra header. Keys made on the MCP page are read-only by default" }
      - { area: Explorer, text: "Filter to a group, exclude it or copy its value from the table under a chart" }
      - { area: Services, text: "Service cards are quieter: the shape of the traffic, one line of figures, and colour only for errors" }
      - { area: Releases, text: "Every release is signed and carries its packages and build provenance" }
  - title: Fixes
    items:
      - { area: Alerts, text: "Slack, Discord and webhook notifications are delivered. Before this fix, every one of them failed" }
      - { area: Explorer, text: "Counts include rare events that sampling used to leave out" }
      - { area: Traces, text: "Cloudflare Workers logs are named by their request's method and URL" }
      - { area: Traces, text: "The trace diagram fills the page, and its lines export correctly to PNG" }
---

[Agents](/docs/monitor/agents) shows your agents' conversations, with the tools they ran, the steps that failed and the cost of each one. It also breaks cost, tokens and errors down by model, agent, tool and user.

![A support agent's trace: its model calls, the tools it ran, and the Qdrant, PostgreSQL and Stripe calls behind them](/changelog/agent-trace-light.webp)

A conversation is marked as failed when a step failed and never worked on a later try, or when someone gave it a thumbs down. It is marked as stuck when one run makes more than 50 model calls. You can score conversations yourself or send your users' ratings through the API.

Prompts and replies are stored with secrets scrubbed. To store none, turn off **AI prompts and replies** in the dataset's settings.

### Check your HTTP endpoints

[Status](/docs/monitor/status) calls your endpoints on a schedule and shows their uptime, response times and why a check failed. Build the conditions for a healthy answer from the status code, the response time or the body. When checks keep failing, Loglane opens an incident and notifies the destinations you picked.

![Status shows four endpoints with their latest checks, uptime and response time. The payments API is unhealthy](/changelog/status-light.webp)

### Query your events with SQL

Run a read-only `SELECT` over your workspace's events for joins, funnels and retention. [SQL](/docs/query/sql) works from the API, from the MCP server and with `loglane sql`.
