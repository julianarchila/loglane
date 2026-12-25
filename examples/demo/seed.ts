// Fills a deployed demo with two days of history, and with what people set up in the panel: dashboards, queries,
// alerts, markers and the rest. Run it once after `alchemy deploy`:
// `bun seed.ts <stage> [until]`, where `until` is when the Traffic Worker started, if it was a while ago.

import { readFile } from "node:fs/promises";
import { converse } from "./src/traffic/agents.ts";
import { goingInCircles } from "./src/traffic/conversations.ts";
import { Random } from "./src/traffic/otlp.ts";
import { minute, type Period, requestsOf } from "./src/traffic/send.ts";
import { storyBefore } from "./src/traffic/shop.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// Loglane refuses what is older than two days.
const HISTORY = 47 * HOUR;
const AT_ONCE = 6;

const stage = process.argv[2] ?? "demo";
const now = Math.floor(Date.now() / MINUTE) * MINUTE;
const until = process.argv[3] ? Date.parse(process.argv[3]) : now;
const story = storyBefore(now);

const stateOf = async (name: string) => JSON.parse(await readFile(new URL(`.alchemy/state/LoglaneDemo/${stage}/Loglane__${name}.json`, import.meta.url), "utf8")).attr;
const secretOf = async (name: string): Promise<string> => (await stateOf(name)).text.__redacted__;
const ingest: string = (await stateOf("LoglaneIngest")).url;
const api: string = (await stateOf("Api")).url;
const ingestToken = `lli_${await secretOf("LoglaneIngestToken")}`;
const apiKey = `llk_${await secretOf("ApiKey")}`;

async function request(url: string, init: { method?: string; headers?: Record<string, string>; body?: BodyInit }): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, init).catch((error: unknown) => error as Error);
    if (response instanceof Response && response.ok) return response;
    const retry = response instanceof Error || response.status === 429 || response.status >= 500;
    if (!retry || attempt === 5)
      throw new Error(
        `${init.method ?? "GET"} ${new URL(url).pathname}: ${response instanceof Error ? response.message : `${response.status} ${(await response.text()).slice(0, 300)}`}`,
      );
    await Bun.sleep(500 * 2 ** attempt);
  }
}

async function call<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await request(`${api}/api/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return (response.status === 204 ? undefined : await response.json()) as T;
}

async function all(jobs: Array<() => Promise<unknown>>) {
  const left = [...jobs].reverse();
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let job = left.pop(); job; job = left.pop()) await job();
    }),
  );
}

// ---------- history ----------

let rejected = 0;
const send = async (path: string, headers: Record<string, string>, body: unknown) => {
  const response = await request(`${ingest}${path}`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json", "content-encoding": "gzip", "x-loglane-token": ingestToken },
    body: Bun.gzipSync(JSON.stringify(body)),
  });
  const answer = await response.text();
  if (/reject/i.test(answer)) {
    rejected++;
    console.warn(path, answer.slice(0, 200));
  }
};

const whole: Period = { traces: [], staging: [], logs: [], metrics: [], pages: [], scores: [] };
for (let at = now - HISTORY; at < until; at += MINUTE) {
  // A reading every 5 minutes draws the same charts as one every minute.
  const part = minute(at, { story, readings: Math.floor(at / MINUTE) % 5 === 0 });
  for (const key of Object.keys(whole) as Array<keyof Period>) (whole[key] as unknown[]).push(...part[key]);
}
for (const at of [now - 31 * HOUR, now - 50 * MINUTE]) whole.traces.push(...converse(new Random(at), at, story, goingInCircles).traces);

const { workspaces } = await call<{ workspaces: Array<{ id: string }> }>("GET", "/workspaces");
const workspace = workspaces[0]?.id;
if (!workspace) throw new Error("The key opens no workspace");

const requests = requestsOf(whole, story, send);
console.log(`Sending ${whole.traces.length} traces in ${requests.length} requests`);
// Analytics Engine keeps a sample of what arrives too fast, and a conversation with calls left out reads as if they never
// happened. So the agents' spans go one request at a time.
const slowly = async () => {
  for (const { ai, run } of requests) if (ai) await Promise.all([run(), Bun.sleep(2000)]);
};
await Promise.all([slowly(), all(requests.filter(({ ai }) => !ai).map(({ run }) => run))]);
console.log(`Sent, ${rejected} with something refused`);
await all(whole.scores.map((score) => () => call("POST", `/ai-scores/${workspace}`, score)));
console.log(`${whole.scores.length} scores`);

// ---------- what people set up ----------

/** Creates what is not there yet, by name. */
async function ensure<T extends { name: string }>(path: string, list: string, items: T[]): Promise<Array<{ id: string; name: string } & Record<string, unknown>>> {
  const existing = (await call<Record<string, Array<{ id: string; name: string }>>>("GET", path))[list] ?? [];
  const made = [];
  for (const item of items) made.push(existing.find(({ name }) => name === item.name) ?? (await call<{ id: string; name: string }>("POST", path, item)));
  console.log(`${items.length} ${list}`);
  return made;
}

type Filter = { key: string; operation: string; value?: string | number; type?: string };
const is = (key: string, value: string): Filter => ({ key, operation: "eq", type: "string", value });
const isAny = (key: string, value: string): Filter => ({ key, operation: "in", type: "string", value });
const query = (operator: string, key: string | undefined, options: { filters?: Filter[]; by?: string[]; hours?: number; view?: string; limit?: number; alias?: string } = {}) => {
  const alias = options.alias ?? (key ? `${operator}(${key})` : operator);
  return {
    view: options.view ?? "calculations",
    range: { kind: "relative", ms: (options.hours ?? 24) * HOUR },
    datasets: ["production"],
    calculations: [{ operator, ...(key ? { key, keyType: "number" } : {}), ...(options.alias ? { alias: options.alias } : {}) }],
    filters: options.filters ?? [],
    filterCombination: "and",
    groupBys: (options.by ?? []).map((value) => ({ type: value === "$metadata.statusCode" ? "number" : "string", value })),
    ...(options.by ? { orderBy: { value: alias, order: "desc" } } : {}),
    limit: options.limit ?? 10,
  };
};
const entry = isAny("$span.kind", "server,consumer");
const failed: Filter = { key: "$metadata.level", operation: "eq", type: "string", value: "error" };
const model = is("$ai.kind", "model");
const range = { kind: "relative", ms: 24 * HOUR };

await ensure(`/dashboards/${workspace}`, "dashboards", [
  {
    name: "Shop overview",
    description: "Traffic, errors and orders across the shop.",
    defaultRange: range,
    widgets: [
      { title: "Requests", type: "statistic", width: 4, query: query("count", undefined, { filters: [entry] }) },
      { title: "Failed requests", type: "statistic", width: 4, query: query("count", undefined, { filters: [entry, failed] }) },
      { title: "p95 of the storefront (ms)", type: "statistic", width: 4, query: query("p95", "$metadata.duration", { filters: [is("$metadata.service", "storefront"), entry] }) },
      { title: "Requests by service", type: "timeseries", width: 12, query: query("count", undefined, { filters: [entry], by: ["$metadata.service"] }) },
      { title: "Errors by service", type: "stacked", width: 6, query: query("count", undefined, { filters: [failed], by: ["$metadata.service"] }) },
      { title: "Checkout latency, p95 (ms)", type: "timeseries", width: 6, query: query("p95", "$metadata.duration", { filters: [is("$span.route", "/v1/orders"), entry] }) },
      { title: "Slowest routes, p95 (ms)", type: "bar", width: 6, query: query("p95", "$metadata.duration", { filters: [entry], by: ["$metadata.transactionName"] }) },
      { title: "How long requests take", type: "heatmap", width: 6, query: query("heatmap", "$metadata.duration", { filters: [is("$metadata.service", "api-gateway"), entry] }) },
      { title: "Latest errors", type: "list", width: 12, query: query("count", undefined, { filters: [failed], view: "events" }) },
    ],
  },
  {
    name: "AI agents",
    description: "What the agents cost and how they answer.",
    defaultRange: range,
    widgets: [
      { title: "Cost (USD)", type: "statistic", width: 4, query: query("sum", "$ai.cost", { filters: [model] }) },
      { title: "Model calls", type: "statistic", width: 4, query: query("count", undefined, { filters: [model] }) },
      { title: "Tokens", type: "statistic", width: 4, query: query("sum", "$ai.totalTokens", { filters: [model] }) },
      { title: "Cost by model (USD)", type: "stacked", width: 6, query: query("sum", "$ai.cost", { filters: [model], by: ["$ai.model"] }) },
      { title: "Time to first token, p95 (ms)", type: "timeseries", width: 6, query: query("p95", "$ai.timeToFirstTokenMs", { filters: [model], by: ["$ai.model"] }) },
      { title: "Tools", type: "table", width: 6, query: query("count", undefined, { filters: [is("$ai.kind", "tool")], by: ["$ai.tool"] }) },
      { title: "Cost by agent (USD)", type: "bar", width: 6, query: query("sum", "$ai.cost", { filters: [model], by: ["$ai.agent"] }) },
    ],
  },
]);

await ensure(`/queries/${workspace}`, "queries", [
  {
    name: "Slowest database queries",
    description: "p95 by statement",
    query: query("p95", "$metadata.duration", { filters: [is("$span.targetType", "database")], by: ["db.query.text"] }),
  },
  {
    name: "Errors by version of billing",
    description: "Shows the bad deploy of 2.14.0",
    query: query("count", undefined, { filters: [is("$metadata.service", "billing"), failed], by: ["$metadata.version"], hours: 48 }),
  },
  { name: "Conversations that cost the most", query: query("sum", "$ai.cost", { filters: [model], by: ["$ai.conversation"], hours: 48 }) },
  { name: "Requests by country", query: { ...query("count", undefined, { by: ["country"] }), datasets: ["web"] } },
  { name: "LCP by page and device", description: "From the browser, p75", query: { ...query("p75", "vitals.lcp", { by: ["page", "device"] }), datasets: ["web"] } },
]);

const rule = { evaluationIntervalMinutes: 1, consecutiveBreaches: 2, consecutiveHealthy: 2, noData: "zero", comparator: "gt" };
await ensure(`/alerts/${workspace}/rules`, "rules", [
  {
    ...rule,
    name: "The carrier is not answering",
    severity: "critical",
    query: query("count", undefined, { filters: [is("$metadata.service", "shipping"), failed] }),
    threshold: 6,
    windowMinutes: 5,
  },
  {
    ...rule,
    name: "A service is failing",
    severity: "warning",
    query: query("count", undefined, { filters: [failed, entry], by: ["$metadata.service"] }),
    threshold: 8,
    windowMinutes: 10,
    evaluationIntervalMinutes: 2,
  },
  {
    ...rule,
    name: "Search is slow",
    severity: "warning",
    query: query("p95", "$metadata.duration", { filters: [is("$metadata.service", "search"), entry] }),
    threshold: 900,
    windowMinutes: 15,
    evaluationIntervalMinutes: 3,
    noData: "skip",
  },
  {
    ...rule,
    name: "The agents cost more than $5 an hour",
    severity: "warning",
    query: query("sum", "$ai.cost", { filters: [model] }),
    threshold: 5,
    windowMinutes: 60,
    evaluationIntervalMinutes: 12,
  },
]);

await ensure(`/alerts/${workspace}/destinations`, "destinations", [{ name: "On-call webhook (off)", type: "webhook", url: "https://example.com/hooks/on-call", enabled: false }]);

const heartbeats = await ensure(`/alerts/${workspace}/heartbeats`, "heartbeats", [
  { name: "Nightly backup of orders", intervalSeconds: 86_400, graceSeconds: 7200 },
  { name: "Weekly report", intervalSeconds: 7 * 86_400, graceSeconds: 86_400 },
  { name: "Supplier price import", intervalSeconds: 86_400, graceSeconds: 3600 },
]);
for (const { name, pingUrl } of heartbeats) if (typeof pingUrl === "string") await request(name === "Supplier price import" ? `${pingUrl}/fail` : pingUrl, {});

await ensure(`/alerts/${workspace}/endpoints`, "endpoints", [
  { name: "Example home page", group: "Website", url: "https://example.com", conditions: ["[STATUS] == 200", "[BODY] == pat(*Example Domain*)"], intervalSeconds: 300 },
  {
    name: "GitHub",
    group: "Providers",
    url: "https://www.githubstatus.com/api/v2/status.json",
    conditions: ["[STATUS] == 200", "[BODY].status.indicator == none"],
    intervalSeconds: 300,
  },
  {
    name: "Cloudflare",
    group: "Providers",
    url: "https://www.cloudflarestatus.com/api/v2/status.json",
    conditions: ["[STATUS] == 200", "has([BODY].status) == true"],
    intervalSeconds: 300,
  },
  { name: "Old landing page", group: "Website", url: "https://example.com/landing-2025", conditions: ["[STATUS] == 200"], intervalSeconds: 300 },
]);

const repository = "acme/shop";
await ensure(`/markers/${workspace}`, "markers", [
  ...story.deploys.map(({ service, version, at }) => {
    const back = service === "billing" && at === story.badDeploy.to;
    return {
      name: back ? `Roll back ${service} to ${version}` : `Deploy ${service} ${version}`,
      type: "deployment",
      service,
      environment: "production",
      release: version,
      repository,
      commit: new Random(at).hex(40),
      ref: "main",
      author: back ? "nadia" : "github-actions",
      source: "ci",
      status: at === story.badDeploy.from ? "rolled_back" : "succeeded",
      tags: back ? ["rollback"] : [],
      startTime: at,
    };
  }),
  {
    name: "Checkout fails in Quebec",
    type: "incident",
    service: "billing",
    environment: "production",
    description: "billing 2.14.0 has no tax rate for CA-QC.",
    startTime: story.badDeploy.from + 6 * MINUTE,
    endTime: story.badDeploy.to,
    tags: ["sev2"],
  },
  {
    name: "Stock database under a lock",
    type: "incident",
    service: "inventory",
    environment: "production",
    description: "A migration held stock_levels.",
    startTime: story.slowInventory.from,
    endTime: story.slowInventory.to,
    tags: ["sev3"],
  },
  { name: "Holiday sale", type: "campaign", description: "Twice the usual traffic.", startTime: story.sale.from, endTime: story.sale.to, tags: ["marketing"] },
]);
