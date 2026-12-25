import { converse, moderate, type Score } from "./agents.ts";
import { type Log, logsJson, type Metric, metricsJson, Random, type Trace, tracesJson } from "./otlp.ts";
import { chatter, load, nightlySync, pageView, readings, resourceOf, type Story, visit } from "./shop.ts";

const MINUTE = 60_000;
// Conversations are sent whole, so those of a minute are the ones that started this long before and are over.
const CONVERSATION_LASTS = 12 * MINUTE;

/** Everything that happened from one moment to another. */
export interface Period {
  traces: Trace[];
  staging: Trace[];
  logs: Log[];
  metrics: Metric[];
  pages: Record<string, unknown>[];
  scores: Score[];
}

/** One minute of the shop. The same minute always looks the same, except for its ids. */
export function minute(from: number, options: { story?: Story; readings: boolean }): Period {
  const { story } = options;
  const random = new Random(Math.floor(from / MINUTE));
  const busy = load(from, story);
  const times = (perMinute: number) => {
    const wanted = perMinute * busy;
    return Array.from({ length: Math.floor(wanted) + (random.chance(wanted % 1) ? 1 : 0) }, () => from + random.next() * MINUTE);
  };
  const visits = times(5.5).map((at) => visit(random, at, { story }));
  const traces = [...visits, ...times(0.25).map((at) => moderate(random, at))];
  const scores: Score[] = [];
  for (const at of times(0.16)) {
    const conversation = converse(random, at - CONVERSATION_LASTS, story);
    traces.push(...conversation.traces);
    scores.push(...conversation.scores);
  }
  if (Math.floor(from / MINUTE) % 60 === 5) traces.push(nightlySync(random, from));
  return {
    traces,
    staging: times(0.4).map((at) => visit(random, at, { calm: true })),
    logs: chatter(random, from),
    metrics: options.readings ? readings(random, from + MINUTE, MINUTE, visits, story) : [],
    pages: times(3).map((at) => pageView(random, at, story)),
    scores,
  };
}

export interface Request {
  ai: boolean;
  run(): Promise<void>;
}
export type Send = (path: string, headers: Record<string, string>, body: unknown) => Promise<void>;

// Analytics Engine takes 250 points per request: more than that and Loglane keeps a sample of them.
const ROWS = 200;
const AI_ROWS = 80;

const rowsOf = (trace: Trace) => trace.spans.length + trace.spans.filter((span) => span.failure?.stack).length;
const isAi = (trace: Trace) => trace.spans.some((span) => "gen_ai.operation.name" in span.attributes);

/** Groups items until a group is full. An item is never split. */
function chunks<T>(items: readonly T[], max: number, sizeOf: (item: T) => number = () => 1): T[][] {
  const groups: T[][] = [];
  let left = 0;
  for (const item of items) {
    const size = sizeOf(item);
    if (!groups.length || size > left) {
      groups.push([]);
      left = max;
    }
    groups.at(-1)?.push(item);
    left -= size;
  }
  return groups;
}

/** The requests that send a period, to run in whatever order. Those with `ai` hold the agents' spans. */
export function requestsOf(period: Period, story: Story | undefined, send: Send): Request[] {
  const requests: Request[] = [];
  for (const [environment, traces, loose] of [
    ["production", period.traces, period.logs],
    ["staging", period.staging, []],
  ] as const) {
    const resource = resourceOf(environment, story);
    const headers = { "x-loglane-dataset": environment };
    const ai = traces.filter(isAi);
    const plain = traces.filter((trace) => !isAi(trace));
    for (const group of chunks(ai, AI_ROWS, rowsOf)) requests.push({ ai: true, run: () => send("/otel/v1/traces", headers, tracesJson(group, resource)) });
    for (const group of chunks(plain, ROWS, rowsOf)) requests.push({ ai: false, run: () => send("/otel/v1/traces", headers, tracesJson(group, resource)) });
    for (const group of chunks([...loose, ...traces.flatMap((trace) => trace.logs)], ROWS))
      requests.push({ ai: false, run: () => send("/otel/v1/logs", headers, logsJson(group, resource)) });
  }
  const resource = resourceOf("production", story);
  for (const group of chunks(period.metrics, ROWS))
    requests.push({ ai: false, run: () => send("/otel/v1/metrics", { "x-loglane-dataset": "production" }, metricsJson(group, resource)) });
  for (const group of chunks(period.pages, ROWS)) requests.push({ ai: false, run: () => send("/events/v1/web/storefront-browser", {}, group) });
  return requests;
}
