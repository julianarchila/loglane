import type { AlignedBuckets } from "@loglane/core/bucketing";
import { AI_BLOBS, AI_DOUBLES, AI_FILTERS, type AiBlob, type AiDouble } from "@loglane/receptors/processor/ai";
import type { Timeframe } from "@loglane/telemetry/query";
import { waeBucketSql } from "../engine/buckets";
import { writeTimeWindow } from "../engine/lake-sql";
import { quoteIdentifier, sqlNumber, sqlString, workspaceClause } from "../engine/sql";

// SQL for the AI pages, over the Analytics Engine dataset that holds one point per AI span. Every sum is weighted by how
// many spans a point stands for. The dataset is as old as the spans it describes, so there is no lake twin.

const blob = (name: AiBlob) => `blob${AI_BLOBS.indexOf(name) + 1}`;
const double = (name: AiDouble) => `double${AI_DOUBLES.indexOf(name) + 1}`;

export { AI_FILTERS };
export type AiFilters = Partial<Record<(typeof AI_FILTERS)[number], string>>;

export interface AiScope {
  workspaceId: string;
  /** The Analytics Engine dataset. */
  table: string;
  timeframe: Timeframe;
  /** The oldest event the deployment keeps: Analytics Engine holds points for longer. */
  earliestMs?: number;
  filters?: AiFilters;
}

const WEIGHT = `${double("weight")} * ${double("sampleInterval")} * _sample_interval`;
const text = (value: string) => sqlString(value, "wae");
const IS_MODEL = `${blob("kind")} = 'model'`;
const IS_ERROR = `${double("isError")} = 1`;
const both = (...conditions: string[]) => conditions.join(" AND ");
const countIf = (condition: string) => `SUM(if(${condition}, ${WEIGHT}, 0.0))`;
const sum = (name: AiDouble) => `SUM(${double(name)} * ${WEIGHT})`;
// Weights are at least 1 and rarely whole; a percentile needs whole ones, so they are scaled first.
const quantileIf = (q: number, value: string, condition: string) =>
  `quantileExactWeighted(${q})(${value}, if(${condition}, toUInt32(round(${double("weight")} * 100)), toUInt32(0)) * toUInt32(${double("sampleInterval")}) * _sample_interval)`;

function where(scope: AiScope, extra: string[] = []): string {
  const { to } = scope.timeframe;
  const from = Math.min(to, Math.max(scope.timeframe.from, scope.earliestMs ?? 0));
  const written = writeTimeWindow({ from, to });
  const clauses = [
    workspaceClause(scope.workspaceId, "wae"),
    `timestamp >= toDateTime(${Math.floor(written.from / 1000)})`,
    `timestamp < toDateTime(${Math.ceil(written.to / 1000)})`,
    `${double("timestampMs")} >= ${sqlNumber(from)}`,
    `${double("timestampMs")} < ${sqlNumber(to)}`,
  ];
  for (const name of AI_FILTERS) {
    const value = scope.filters?.[name];
    if (value !== undefined) clauses.push(`${blob(name)} = ${text(value)}`);
  }
  return [...clauses, ...extra].join("\n  AND ");
}

const from = (scope: AiScope) => `FROM ${quoteIdentifier(scope.table)}`;

// What every group and the totals are measured by.
const MEASURES = [
  `${countIf(IS_MODEL)} AS calls`,
  `${countIf(both(IS_MODEL, IS_ERROR))} AS callErrors`,
  `${sum("inputTokens")} AS inputTokens`,
  `${sum("outputTokens")} AS outputTokens`,
  `${sum("cacheReadTokens")} AS cacheReadTokens`,
  `${sum("cost")} AS cost`,
  `${countIf(`${blob("costSource")} = 'unpriced'`)} AS unpriced`,
];
const LATENCY = [
  `${quantileIf(0.5, double("durationMs"), IS_MODEL)} AS p50`,
  `${quantileIf(0.95, double("durationMs"), IS_MODEL)} AS p95`,
  `${quantileIf(0.5, double("timeToFirstTokenMs"), `${double("timeToFirstTokenMs")} >= 0`)} AS firstToken`,
  `${countIf(`${double("timeToFirstTokenMs")} >= 0`)} AS firstTokenCount`,
];

export function totalsSql(scope: AiScope): string {
  const select = [
    ...MEASURES,
    ...LATENCY,
    `${countIf(`${blob("kind")} = 'tool'`)} AS toolCalls`,
    `${countIf(both(`${blob("kind")} = 'tool'`, IS_ERROR))} AS toolErrors`,
    `count(DISTINCT if(${blob("conversation")} = '', ${blob("traceId")}, ${blob("conversation")})) AS conversations`,
  ];
  return `SELECT ${select.join(", ")}\n${from(scope)}\nWHERE ${where(scope)}\nFORMAT JSON`;
}

export const MAX_SERIES_MODELS = 8;

export function seriesSql(scope: AiScope, plan: AlignedBuckets): string {
  const select = [`${waeBucketSql(plan, double("timestampMs"))} AS bucket`, `${blob("model")} AS model`, ...MEASURES];
  return `SELECT ${select.join(", ")}\n${from(scope)}\nWHERE ${where(scope, [IS_MODEL])}\nGROUP BY bucket, model\nORDER BY bucket\nLIMIT ${plan.count * 100}\nFORMAT JSON`;
}

export const AI_BREAKDOWNS = ["model", "agent", "user", "tool", "service", "environment"] as const;
export type AiBreakdown = (typeof AI_BREAKDOWNS)[number];

export function breakdownSql(scope: AiScope, by: AiBreakdown, limit: number): string {
  if (by === "tool") {
    const select = [
      `${blob("tool")} AS name`,
      `SUM(${WEIGHT}) AS calls`,
      `${countIf(IS_ERROR)} AS callErrors`,
      `${quantileIf(0.5, double("durationMs"), `${double("durationMs")} >= 0`)} AS p50`,
      `${quantileIf(0.95, double("durationMs"), `${double("durationMs")} >= 0`)} AS p95`,
    ];
    return `SELECT ${select.join(", ")}\n${from(scope)}\nWHERE ${where(scope, [`${blob("kind")} = 'tool'`, `${blob("tool")} != ''`])}\nGROUP BY name\nORDER BY calls DESC\nLIMIT ${limit}\nFORMAT JSON`;
  }
  const select = [`${blob(by)} AS name`, ...(by === "model" ? [`argMax(${blob("provider")}, ${double("timestampMs")}) AS provider`] : []), ...MEASURES, ...LATENCY];
  return `SELECT ${select.join(", ")}\n${from(scope)}\nWHERE ${where(scope, [IS_MODEL, `${blob(by)} != ''`])}\nGROUP BY name\nORDER BY cost DESC, calls DESC\nLIMIT ${limit}\nFORMAT JSON`;
}

const RUN = [`${blob("conversation")} AS conversation`, `if(${blob("conversation")} = '', ${blob("traceId")}, '') AS trace`];
const STEP = `if(${blob("kind")} = 'tool', ${blob("tool")}, if(${blob("kind")} = 'agent', ${blob("agent")}, ''))`;
export const MAX_FAILURES = 5_000;

// The steps of each conversation that failed and never worked afterwards. A model call is made up for by a later one to
// any model, a tool or an agent by itself: the same rule as unresolvedFailures (@loglane/telemetry/ai).
export function failuresSql(scope: AiScope): string {
  const at = double("timestampMs");
  const failed = (value: string) => `argMax(${value}, if(${IS_ERROR}, ${at}, 0.0))`;
  const select = [
    ...RUN,
    `${blob("kind")} AS kind`,
    `${STEP} AS step`,
    `${failed(blob("model"))} AS model`,
    `${failed(blob("error"))} AS error`,
    `max(if(${IS_ERROR}, ${at}, 0.0)) AS lastError`,
    `max(if(${IS_ERROR}, 0.0, ${at})) AS lastOk`,
  ];
  return `SELECT ${select.join(", ")}\n${from(scope)}\nWHERE ${where(scope)}\nGROUP BY conversation, trace, kind, step\nHAVING lastError > lastOk\nORDER BY lastError DESC\nLIMIT ${MAX_FAILURES}\nFORMAT JSON`;
}

/** What each conversation used, the latest first. */
export function membersSql(scope: AiScope): string {
  const select = [...RUN, ...(["model", "agent", "tool"] as const).map((name) => `${blob(name)} AS ${name}`), `max(${double("timestampMs")}) AS lastMs`];
  return `SELECT ${select.join(", ")}\n${from(scope)}\nWHERE ${where(scope)}\nGROUP BY conversation, trace, model, agent, tool\nORDER BY lastMs DESC\nLIMIT 10000\nFORMAT JSON`;
}

// Analytics Engine takes a query of 10,000 characters at most, and each id is written twice.
const MAX_IDS_LENGTH = 3_500;
/** Splits ids into lists that each fit in one query. */
export function idBatches(ids: readonly string[]): string[][] {
  const batches: string[][] = [];
  let room = 0;
  for (const id of ids) {
    if (id.length > MAX_IDS_LENGTH / 4) continue;
    const size = text(id).length + 2;
    if (size > room) {
      batches.push([]);
      room = MAX_IDS_LENGTH;
    }
    batches.at(-1)?.push(id);
    room -= size;
  }
  return batches;
}
const isOneOf = (ids: readonly string[]) => {
  const list = ids.map(text).join(", ");
  return `(${blob("conversation")} IN (${list}) OR ${blob("traceId")} IN (${list}))`;
};

/** Which of these conversations and traces were active in the window. `ids` is one of idBatches. */
export function activeSql(scope: AiScope, ids: readonly string[]): string {
  return `SELECT ${blob("conversation")} AS conversation, ${blob("traceId")} AS trace\n${from(scope)}\nWHERE ${where(scope, [isOneOf(ids)])}\nGROUP BY conversation, trace\nLIMIT 10000\nFORMAT JSON`;
}

/**
 * Traces in which a model was called more than `calls` times: an agent that may go round in circles. These are the calls
 * that arrived, not weighted by a sampling rule or by Analytics Engine, which stand for calls of other traces. Only those
 * in the window and under the filters count, give or take the minute the window starts and ends in.
 */
export function longTracesSql(scope: AiScope, calls: number): string {
  return `SELECT ${blob("traceId")} AS trace, argMax(${blob("conversation")}, if(${blob("conversation")} = '', 0.0, ${double("timestampMs")})) AS conversation, SUM(${double("traceCalls")}) AS calls\n${from(scope)}\nWHERE ${where(scope, [IS_MODEL, `${blob("traceId")} != ''`])}\nGROUP BY trace\nHAVING calls > ${calls}\nORDER BY calls DESC\nLIMIT 100\nFORMAT JSON`;
}

export const CONVERSATION_SORTS = ["worst", "recent", "cost", "tokens", "errors"] as const;
export type ConversationSort = (typeof CONVERSATION_SORTS)[number];

// A run whose spans name no conversation is one by itself, known by its trace.
export function conversationsSql(scope: AiScope, options: { sort: ConversationSort; limit: number; ids?: readonly string[] }): string {
  const latest = (name: AiBlob) => `argMax(${blob(name)}, if(${blob(name)} = '', 0.0, ${double("timestampMs")})) AS ${name}`;
  const order = { worst: "lastMs", recent: "lastMs", cost: "cost", tokens: "tokens", errors: "errors" }[options.sort];
  const select = [
    ...RUN,
    `min(${double("timestampMs")}) AS firstMs`,
    `max(${double("timestampMs")}) AS lastMs`,
    `count(DISTINCT ${blob("traceId")}) AS traces`,
    ...MEASURES,
    `SUM((${double("inputTokens")} + ${double("outputTokens")}) * ${WEIGHT}) AS tokens`,
    `${countIf(IS_ERROR)} AS errors`,
    `${countIf(`${blob("kind")} = 'tool'`)} AS toolCalls`,
    latest("model"),
    latest("agent"),
    latest("user"),
    latest("service"),
    // What the person asked first names a conversation better than its last "yes please". Analytics Engine has no argMin.
    `argMax(${blob("preview")}, if(${blob("preview")} = '', 0.0, 10000000000000.0 - ${double("timestampMs")})) AS preview`,
  ];
  // A filter picks the conversations that used something; what they cost is still counted whole.
  const { filters, ...whole } = scope;
  const used = AI_FILTERS.flatMap((name) => (filters?.[name] === undefined ? [] : [`SUM(if(${blob(name)} = ${text(filters[name])}, 1, 0)) > 0`]));
  const having = used.length ? `\nHAVING ${used.join(" AND ")}` : "";
  return `SELECT ${select.join(", ")}\n${from(scope)}\nWHERE ${where(whole, options.ids ? [isOneOf(options.ids)] : [])}\nGROUP BY conversation, trace${having}\nORDER BY ${order} DESC\nLIMIT ${options.limit}\nFORMAT JSON`;
}

export function conversationTracesSql(scope: AiScope, conversation: string, limit: number): string {
  return `SELECT ${blob("traceId")} AS trace, min(${double("timestampMs")}) AS firstMs\n${from(scope)}\nWHERE ${where(scope, [`${blob("conversation")} = ${text(conversation)}`])}\nGROUP BY trace\nORDER BY firstMs DESC\nLIMIT ${limit}\nFORMAT JSON`;
}
