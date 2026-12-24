import { Exception } from "@loglane/core";
import * as logger from "@loglane/core/logger";
import {
  type AiKind,
  type AiRecord,
  aiTracePrefix,
  buildThread,
  mainFailure,
  RUNAWAY_CALLS,
  readExchange,
  type Thread,
  type ThreadCall,
  unresolvedFailures,
} from "@loglane/telemetry/ai";
import type { Timeframe } from "@loglane/telemetry/query";
import type { Bindings } from "../bindings";
import { bucketStarts, trailingBucketPlan } from "../engine/buckets";
import type { WaeExecutor } from "../engine/clients";
import { toNumber } from "../engine/mapping";
import { type AiFailure, type AiHealth, type AiProblem, findProblems, type RatedDown, type Rating, readHealth, runKey } from "./health";
import {
  type AiBreakdown,
  type AiFilters,
  type AiScope,
  breakdownSql,
  type ConversationSort,
  conversationsSql,
  conversationTracesSql,
  idBatches,
  longTracesSql,
  MAX_SERIES_MODELS,
  membersSql,
  seriesSql,
  totalsSql,
} from "./sql";

type Row = Record<string, unknown>;

export interface AiDeps {
  wae: WaeExecutor;
  table: string;
  earliestMs?: number;
  /** The latest thumbs down given since a time. */
  ratedDown: (from: number) => Promise<Rating[]>;
}

const n = (value: unknown) => toNumber(value) ?? 0;
const whole = (value: unknown) => Math.round(n(value));
const name = (value: unknown) => (typeof value === "string" && value ? value : null);

export interface AiMeasures {
  calls: number;
  errors: number;
  errorRate: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  /** US dollars, over the calls whose price is known. */
  cost: number;
  /** Calls whose price is not known; their cost is missing from `cost`. */
  unpricedCalls: number;
}

export interface AiLatency {
  p50Ms: number | null;
  p95Ms: number | null;
  firstTokenMs: number | null;
}

function measures(row: Row): AiMeasures {
  const calls = whole(row.calls);
  const errors = whole(row.callErrors);
  return {
    calls,
    errors,
    errorRate: calls > 0 ? errors / calls : 0,
    inputTokens: whole(row.inputTokens),
    outputTokens: whole(row.outputTokens),
    cacheReadTokens: whole(row.cacheReadTokens),
    cost: n(row.cost),
    unpricedCalls: whole(row.unpriced),
  };
}

function latency(row: Row): AiLatency {
  const some = whole(row.calls) > 0;
  return { p50Ms: some ? n(row.p50) : null, p95Ms: some ? n(row.p95) : null, firstTokenMs: n(row.firstTokenCount) > 0 ? n(row.firstToken) : null };
}

const scopeOf = (deps: AiDeps, workspaceId: string, timeframe: Timeframe, filters?: AiFilters): AiScope => ({
  workspaceId,
  table: deps.table,
  timeframe,
  earliestMs: deps.earliestMs,
  filters,
});

export type AiTotals = AiMeasures & AiLatency & { toolCalls: number; toolErrors: number; conversations: number; failedConversations: number };
export interface AiSeries {
  model: string | null;
  points: Array<{ time: number } & Pick<AiMeasures, "calls" | "errors" | "cost" | "inputTokens" | "outputTokens">>;
}

export async function aiOverview(
  deps: AiDeps,
  workspaceId: string,
  timeframe: Timeframe,
  options: { filters?: AiFilters; bucketMs?: number } = {},
): Promise<{ timeframe: Timeframe; bucketMs: number; totals: AiTotals; previous: AiTotals; problems: AiProblem[]; series: AiSeries[] }> {
  const plan = trailingBucketPlan(timeframe, options.bucketMs ? undefined : 60, options.bucketMs);
  const before = { from: timeframe.from - (timeframe.to - timeframe.from), to: timeframe.from };
  const scope = scopeOf(deps, workspaceId, timeframe, options.filters);
  const ratings = await deps.ratedDown(before.from);
  const earlierScope = { ...scope, timeframe: before };
  const [now, earlier, buckets, health, earlierHealth, tools, models, long] = await Promise.all([
    deps.wae.query(totalsSql(scope)),
    deps.wae.query(totalsSql(earlierScope)),
    deps.wae.query(seriesSql(scope, plan)),
    readHealth(deps.wae, scope, ratings),
    readHealth(deps.wae, earlierScope, ratings),
    aiBreakdown(deps, workspaceId, timeframe, "tool", { filters: options.filters, limit: 200 }),
    aiBreakdown(deps, workspaceId, timeframe, "model", { filters: options.filters, limit: 200 }),
    deps.wae.query(longTracesSql(scope, RUNAWAY_CALLS)),
  ]);
  const totals = (row: Row = {}, { failed }: AiHealth): AiTotals => ({
    ...measures(row),
    ...latency(row),
    toolCalls: whole(row.toolCalls),
    toolErrors: whole(row.toolErrors),
    conversations: whole(row.conversations),
    failedConversations: failed.size,
  });
  return {
    timeframe,
    bucketMs: plan.grainMs,
    totals: totals(now[0], health),
    previous: totals(earlier[0], earlierHealth),
    problems: findProblems({ health, tools, models, long: long.map((row) => ({ traceId: String(row.trace), conversationId: name(row.conversation), calls: whole(row.calls) })) }),
    series: toSeries(buckets, bucketStarts(plan)),
  };
}

// One line per model, the ones that cost most first; the rest are added up as "Other".
export function toSeries(rows: Row[], starts: number[]): AiSeries[] {
  const byModel = new Map<string, Row[]>();
  for (const row of rows) {
    const model = String(row.model ?? "");
    byModel.set(model, [...(byModel.get(model) ?? []), row]);
  }
  const weight = (items: Row[]) => items.reduce((total, row) => total + n(row.cost), 0) * 1e6 + items.reduce((total, row) => total + n(row.calls), 0);
  const ranked = [...byModel].sort(([, a], [, b]) => weight(b) - weight(a));
  const shown: Array<[string | null, Row[]]> = ranked.slice(0, MAX_SERIES_MODELS).map(([model, items]) => [model || null, items]);
  const rest = ranked.slice(MAX_SERIES_MODELS).flatMap(([, items]) => items);
  if (rest.length) shown.push(["Other", rest]);
  return shown.map(([model, items]) => ({
    model,
    points: starts.map((time) => {
      const here = items.filter((row) => n(row.bucket) === time).map(measures);
      const add = (key: "calls" | "errors" | "cost" | "inputTokens" | "outputTokens") => here.reduce((total, item) => total + item[key], 0);
      return { time, calls: add("calls"), errors: add("errors"), cost: add("cost"), inputTokens: add("inputTokens"), outputTokens: add("outputTokens") };
    }),
  }));
}

export type AiBreakdownRow = { name: string; provider: string | null } & AiMeasures & AiLatency;

export async function aiBreakdown(
  deps: AiDeps,
  workspaceId: string,
  timeframe: Timeframe,
  by: AiBreakdown,
  options: { filters?: AiFilters; limit?: number } = {},
): Promise<AiBreakdownRow[]> {
  const rows = await deps.wae.query(breakdownSql(scopeOf(deps, workspaceId, timeframe, options.filters), by, options.limit ?? 50));
  return rows.map((row) => ({ name: String(row.name), provider: name(row.provider), ...measures(row), ...latency(row) }));
}

export interface AiConversation extends AiMeasures {
  /** Null for a run whose spans name no conversation: `traceId` says which run it is. */
  conversationId: string | null;
  traceId: string | null;
  startedAt: number;
  lastAt: number;
  traces: number;
  /** Failed spans of any kind, tools included, and those a retry made up for. */
  failures: number;
  /** Something failed and never worked afterwards, or a person gave it a thumbs down. */
  failed: boolean;
  /** What failed for good. */
  failure: AiFailure | null;
  ratedDown: RatedDown | null;
  /** It cost far more than the others listed. */
  expensive: boolean;
  /** Model calls of its longest run when there are more than RUNAWAY_CALLS: its agent may be going round in circles. */
  stuckCalls: number | null;
  toolCalls: number;
  model: string | null;
  agent: string | null;
  user: string | null;
  service: string | null;
  /** Everything it used, not only the latest. */
  models: string[];
  agents: string[];
  tools: string[];
  /** The start of what the person asked first, in this window. */
  preview: string | null;
}

// How many failed or stuck conversations older than the listed ones are looked up.
const MAX_OLDER = 200;
const EXPENSIVE = { times: 5, dollars: 0.05, among: 10 };

export async function aiConversations(
  deps: AiDeps,
  workspaceId: string,
  timeframe: Timeframe,
  options: { filters?: AiFilters; sort?: ConversationSort; limit?: number; failedOnly?: boolean } = {},
): Promise<AiConversation[]> {
  const scope = scopeOf(deps, workspaceId, timeframe, options.filters);
  const everything = scopeOf(deps, workspaceId, timeframe);
  const sort = options.sort ?? "worst";
  const limit = options.limit ?? 100;
  const ratings = await deps.ratedDown(timeframe.from);
  const [listed, health, members, long] = await Promise.all([
    deps.wae.query(conversationsSql(scope, { sort, limit })),
    readHealth(deps.wae, everything, ratings),
    deps.wae.query(membersSql(everything)),
    deps.wae.query(longTracesSql(everything, RUNAWAY_CALLS)),
  ]);
  // By runKey, the longest run of each: they come longest first.
  const stuck = new Map<string, { id: string; calls: number }>();
  for (const row of long) {
    const key = runKey(row.conversation, row.trace);
    if (!stuck.has(key)) stuck.set(key, { id: String(row.conversation || row.trace), calls: whole(row.calls) });
  }
  const rows = new Map(listed.map((row) => [runKey(row.conversation, row.trace), row]));
  // The list is cut by time, and the ones worth reading must not be what is cut.
  if (sort === "worst" || options.failedOnly) {
    const wanted = new Map<string, { id: string }>([...health.failed, ...(options.failedOnly ? [] : stuck)]);
    const missing = [...wanted].filter(([key]) => !rows.has(key)).slice(0, MAX_OLDER);
    const batches = idBatches(missing.map(([, item]) => item.id));
    const older = await Promise.all(batches.map((ids) => deps.wae.query(conversationsSql(scope, { sort, limit: ids.length * 2, ids }))));
    for (const row of older.flat()) {
      const key = runKey(row.conversation, row.trace);
      if (wanted.has(key) && !rows.has(key)) rows.set(key, row);
    }
  }
  const used = new Map<string, Record<"model" | "agent" | "tool", Set<string>>>();
  for (const row of members) {
    const key = runKey(row.conversation, row.trace);
    const sets = used.get(key) ?? { model: new Set(), agent: new Set(), tool: new Set() };
    used.set(key, sets);
    for (const kind of ["model", "agent", "tool"] as const) if (name(row[kind])) sets[kind].add(String(row[kind]));
  }
  const costs = [...rows.values()]
    .map((row) => n(row.cost))
    .filter((cost) => cost > 0)
    .sort((a, b) => a - b);
  const usual = costs[Math.floor(costs.length / 2)] ?? 0;
  const isExpensive = (cost: number) => costs.length >= EXPENSIVE.among && cost >= EXPENSIVE.dollars && cost >= usual * EXPENSIVE.times;
  const conversations = [...rows].map(([key, row]): AiConversation => {
    const outcome = health.failed.get(key);
    const all = (kind: "model" | "agent" | "tool", latest: unknown) => [...(used.get(key)?.[kind] ?? (name(latest) ? [String(latest)] : []))];
    return {
      conversationId: name(row.conversation),
      traceId: name(row.trace),
      startedAt: n(row.firstMs),
      lastAt: n(row.lastMs),
      traces: whole(row.traces),
      ...measures(row),
      // A long run can be known by its summary alone, which counts for nothing in the totals.
      calls: Math.max(whole(row.calls), stuck.get(key)?.calls ?? 0),
      failures: whole(row.errors),
      failed: !!outcome,
      failure: outcome?.failure ?? null,
      ratedDown: outcome?.ratedDown ?? null,
      expensive: isExpensive(n(row.cost)),
      stuckCalls: stuck.get(key)?.calls ?? null,
      toolCalls: whole(row.toolCalls),
      model: name(row.model),
      agent: name(row.agent),
      user: name(row.user),
      service: name(row.service),
      models: all("model", row.model),
      agents: all("agent", row.agent),
      tools: all("tool", undefined),
      preview: name(row.preview),
    };
  });
  const kept = options.failedOnly ? conversations.filter((item) => item.failed) : conversations;
  if (sort !== "worst") return kept;
  const rank = (item: AiConversation) => (item.failed ? 3 : item.stuckCalls ? 2 : item.expensive ? 1 : 0);
  return kept.sort((a, b) => rank(b) - rank(a) || (rank(a) === 1 ? b.cost - a.cost : b.lastAt - a.lastAt));
}

// ---------- one conversation, from the records kept in R2 ----------

export const MAX_THREAD_TRACES = 100;
// A worker has 128 MB, and a record is held as text, then as objects.
const MAX_THREAD_BYTES = 16 * 1024 * 1024;

function contentBucket(env: Pick<Bindings, "AI_CONTENT">): R2Bucket {
  if (!env.AI_CONTENT) throw new Exception("Conversations are not set up: the api worker has no AI_CONTENT bucket. Run `loglane deploy` to add it.", 503);
  return env.AI_CONTENT;
}

/** Every AI span of a trace, as ingest kept it. An export sent twice is read once. */
export async function readTrace(
  env: Pick<Bindings, "AI_CONTENT">,
  workspaceId: string,
  traceId: string,
  budget = { bytes: MAX_THREAD_BYTES },
): Promise<{ records: AiRecord[]; complete: boolean }> {
  const bucket = contentBucket(env);
  const records = new Map<string, AiRecord>();
  let complete = true;
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: aiTracePrefix(workspaceId, traceId), cursor });
    for (const object of page.objects) {
      if (object.size > budget.bytes) {
        complete = false;
        continue;
      }
      budget.bytes -= object.size;
      try {
        const body = await (await bucket.get(object.key))?.json<{ spans: AiRecord[] }>();
        for (const record of body?.spans ?? []) records.set(record.spanId, record);
      } catch (error) {
        logger.warn("Could not read a trace's AI spans", { workspaceId, key: object.key }, error);
        complete = false;
      }
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return { records: [...records.values()].sort((a, b) => a.startMs - b.startMs), complete };
}

export interface AiThread extends Thread {
  conversationId: string | null;
  traceIds: string[];
  startedAt: number | null;
  endedAt: number | null;
  user: string | null;
  totals: { calls: number; toolCalls: number; failures: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cost: number; unpricedCalls: number };
  /** What failed and never worked afterwards, the main cause first. Empty when every failure was made up for. */
  unresolved: Array<AiFailure & { traceId: string; spanId: string }>;
  /** Every AI span, without its text. */
  spans: ThreadCall[];
  /** False when some of it was left out, because the conversation is too long to show at once. */
  complete: boolean;
}

export function toThread(records: AiRecord[], conversationId: string | null, complete: boolean): AiThread {
  const calls = records.filter((record) => record.kind === "model");
  const add = (pick: (record: AiRecord) => number | undefined) => records.reduce((total, record) => total + (pick(record) ?? 0), 0);
  const unresolved = unresolvedFailures(records).map((record) => ({
    kind: record.kind,
    name: (record.kind === "tool" ? record.tool : record.kind === "agent" ? record.agent : record.model) ?? record.kind,
    error: record.error ?? "",
    at: record.startMs,
    traceId: record.traceId,
    spanId: record.spanId,
  }));
  const main = mainFailure(unresolved);
  return {
    conversationId,
    traceIds: [...new Set(records.map((record) => record.traceId))],
    startedAt: records.length ? Math.min(...records.map((record) => record.startMs)) : null,
    endedAt: records.length ? Math.max(...records.map((record) => record.startMs + record.durationMs)) : null,
    user: records.find((record) => record.user)?.user ?? null,
    totals: {
      calls: calls.length,
      toolCalls: records.filter((record) => record.kind === "tool").length,
      failures: records.filter((record) => record.error).length,
      inputTokens: add((record) => record.usage?.inputTokens),
      outputTokens: add((record) => record.usage?.outputTokens),
      cacheReadTokens: add((record) => record.usage?.cacheReadTokens),
      cost: add((record) => record.cost),
      unpricedCalls: calls.filter((record) => record.costSource === "unpriced").length,
    },
    ...buildThread(records),
    unresolved: main ? [main, ...unresolved.filter((item) => item !== main)] : [],
    spans: records.map(({ content: _content, ...rest }) => rest),
    complete,
  };
}

export async function aiConversationThread(
  deps: AiDeps,
  env: Pick<Bindings, "AI_CONTENT">,
  workspaceId: string,
  conversationId: string,
  timeframe: Timeframe,
): Promise<AiThread | null> {
  contentBucket(env);
  // One more than is shown, to know whether some were left out.
  const rows = await deps.wae.query(conversationTracesSql(scopeOf(deps, workspaceId, timeframe), conversationId, MAX_THREAD_TRACES + 1));
  const budget = { bytes: MAX_THREAD_BYTES };
  let complete = rows.length <= MAX_THREAD_TRACES;
  const records: AiRecord[] = [];
  // The latest first, so that a conversation too long to show loses its start.
  for (const row of rows.slice(0, MAX_THREAD_TRACES)) {
    const trace = await readTrace(env, workspaceId, String(row.trace), budget);
    if (!trace.complete) complete = false;
    // A trace may hold more than one conversation; a span that names none belongs to its trace's.
    records.push(...trace.records.filter((record) => !record.conversation || record.conversation === conversationId));
  }
  return records.length
    ? toThread(
        records.sort((a, b) => a.startMs - b.startMs),
        conversationId,
        complete,
      )
    : null;
}

export async function aiTraceThread(env: Pick<Bindings, "AI_CONTENT">, workspaceId: string, traceId: string): Promise<AiThread | null> {
  const { records, complete } = await readTrace(env, workspaceId, traceId);
  if (!records.length) return null;
  const conversations = new Set(records.flatMap((record) => record.conversation ?? []));
  return toThread(records, conversations.size === 1 ? ([...conversations][0] ?? null) : null, complete);
}

export async function aiSpanDetail(env: Pick<Bindings, "AI_CONTENT">, workspaceId: string, traceId: string, spanId: string) {
  const { records } = await readTrace(env, workspaceId, traceId);
  const record = records.find((item) => item.spanId === spanId);
  if (!record) return null;
  const { content, ...span } = record;
  return { span, exchange: content ? readExchange(content, record.kind as AiKind) : null };
}
