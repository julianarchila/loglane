import * as logger from "@loglane/core/logger";
import { RUNAWAY_CALLS } from "@loglane/telemetry/ai";
import { AI_FILTERS, type AiEvent, toAiPoint } from "./ai";
import type { TelemetryLakeRow } from "./lake";

// Workers Analytics Engine accepts 250 data points per invocation, and the receptor metrics write some.
export const FAST_PATH_POINTS_PER_REQUEST = 200;
// How many of those points AI spans may take for their own dataset. A request without any leaves them all to the events.
export const AI_POINTS_PER_REQUEST = 100;
// How many of those are held for runs that sampling leaves out whole, the longest first.
const RUN_POINTS = 25;

// Column map of the telemetry Analytics Engine dataset. index1 is the workspace id (Analytics Engine samples
// per index, so one busy workspace cannot thin out another's points); blob1 is the dataset.
// Positions are fixed for the life of the dataset: add new columns at the end, never reorder. Every value is
// read from the event's lake row, so the two stores hold the same text for the same event.
//
// Two blobs changed meaning. `kind` (blob6) was the retired `pattern`, written empty since the first
// release, and `system` (blob16) held `requestId`. `message`, `error`, `path` and `spanName` were written empty
// for a while too. FAST_PATH_COLUMNS_SINCE says from when each of these holds its value: a query that reads
// one of them over an earlier window goes to the lake.
export const FAST_PATH_BLOBS = [
  "dataset",
  "type",
  "service",
  "level",
  "spanName",
  "kind",
  "error",
  "message",
  "traceId",
  "spanId",
  "parentSpanId",
  "metricName",
  "method",
  "path",
  "fingerprint",
  "system",
  "route",
  "targetType",
  "target",
  "spanMethod",
] as const;
export const FAST_PATH_DOUBLES = ["timestampMs", "durationMs", "statusCode", "weight", "isError", "sampleInterval", "traceDurationMs", "metricValue"] as const;
export type FastPathBlob = (typeof FAST_PATH_BLOBS)[number];
export type FastPathDouble = (typeof FAST_PATH_DOUBLES)[number];

// When the columns that are new, or that changed meaning, started holding their value (ms since epoch).
// Before it, Analytics Engine has nothing (or something else) in them, so queries over earlier windows read
// the lake. A new deployment has no earlier points, so the date only matters to a dataset older than it.
export const FAST_PATH_COLUMNS_SINCE_MS = Date.UTC(2026, 11, 7, 20, 30);
export const FAST_PATH_COLUMNS_SINCE: Partial<Record<FastPathBlob | FastPathDouble, number>> = Object.fromEntries(
  (["spanName", "kind", "error", "message", "path", "system", "route", "targetType", "target", "spanMethod", "traceDurationMs", "metricValue"] as const).map((name) => [
    name,
    FAST_PATH_COLUMNS_SINCE_MS,
  ]),
);

// Analytics Engine keeps points for three months.
export const FAST_PATH_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
// Analytics Engine has no NULL: an absent durationMs, statusCode, traceDurationMs or metricValue is written as this value.
export const FAST_PATH_ABSENT = -1;
export const FAST_PATH_NULLABLE_DOUBLES = ["durationMs", "statusCode", "traceDurationMs"] as const satisfies ReadonlyArray<FastPathDouble>;
// A metric value can be negative, so its absence is this sentinel instead (an integer literal in SQL, which no gauge reports).
export const FAST_PATH_ABSENT_VALUE = Number.MIN_SAFE_INTEGER;

function measured(value: number | undefined): number {
  return value !== undefined && value !== null && Number.isFinite(value) && value >= 0 ? value : FAST_PATH_ABSENT;
}

interface PendingEntry {
  workspaceId: string;
  dataset: string;
  row: TelemetryLakeRow;
}

function numericAttribute(row: TelemetryLakeRow, name: string): number | undefined {
  const index = row.numAttrNames.indexOf(name);
  const value = index === -1 ? undefined : row.numAttrValues[index];
  return value !== undefined && Number.isFinite(value) ? value : undefined;
}

export function toDataPoint(pending: PendingEntry, weight: number): AnalyticsEngineDataPoint {
  const { row } = pending;
  const blobs: Record<FastPathBlob, string> = {
    dataset: pending.dataset,
    type: row.type,
    service: row.service ?? "",
    level: row.level ?? "",
    spanName: row.spanName ?? "",
    kind: row.kind ?? "",
    error: row.error ?? "",
    message: row.message ?? "",
    traceId: row.traceId ?? "",
    spanId: row.spanId ?? "",
    parentSpanId: row.parentSpanId ?? "",
    metricName: row.metricName ?? "",
    method: row.method ?? "",
    path: row.path ?? "",
    fingerprint: row.fingerprint ?? "",
    system: row.system ?? "",
    route: row.route ?? "",
    targetType: row.targetType ?? "",
    target: row.target ?? "",
    spanMethod: row.spanMethod ?? "",
  };
  const doubles: Record<FastPathDouble, number> = {
    timestampMs: Date.parse(row.timestamp),
    durationMs: measured(row.durationMs),
    statusCode: (row.statusCode ?? 0) > 0 ? measured(row.statusCode) : FAST_PATH_ABSENT,
    weight,
    isError: row.isError ? 1 : 0,
    sampleInterval: row.sampleInterval || 1,
    traceDurationMs: measured(row.traceDurationMs),
    metricValue: numericAttribute(row, "value") ?? FAST_PATH_ABSENT_VALUE,
  };
  return {
    indexes: [pending.workspaceId],
    blobs: FAST_PATH_BLOBS.map((name) => blobs[name]),
    doubles: FAST_PATH_DOUBLES.map((name) => doubles[name]),
  };
}

function evenlySpaced<T>(items: T[], count: number): T[] {
  if (count >= items.length) return items;
  const step = items.length / count;
  return Array.from({ length: count }, (_, i) => items[Math.floor(i * step)] as T);
}

// Splits the budget across strata so that a rare error, service or operation survives a large export. The
// finest grouping (type, error state, service and span name) is used when it leaves every stratum at least
// a couple of points, else a coarser one. Each written point carries weight = stratum size / points written for it.
const STRATA_KEYS: Array<(pending: PendingEntry) => string> = [
  ({ row }) => `${row.type}:${row.isError ? 1 : 0}:${row.service ?? ""}:${row.spanName ?? row.metricName ?? ""}`,
  ({ row }) => `${row.type}:${row.isError ? 1 : 0}:${row.service ?? ""}`,
  ({ row }) => `${row.type}:${row.isError ? 1 : 0}`,
];

function strataOf<T>(items: T[], budget: number, keys: ReadonlyArray<(item: T) => string>): T[][] {
  let strata = new Map<string, T[]>();
  for (const key of keys) {
    strata = new Map();
    for (const item of items) {
      const name = key(item);
      const stratum = strata.get(name);
      if (stratum) stratum.push(item);
      else strata.set(name, [item]);
    }
    if (strata.size * 2 <= budget) break;
  }
  return [...strata.values()];
}

export function sampleForFastPath(pending: PendingEntry[], budget: number): Array<{ pending: PendingEntry; weight: number }> {
  return pending.length <= budget ? pending.map((p) => ({ pending: p, weight: 1 })) : sampleStrata(strataOf(pending, budget, STRATA_KEYS), budget);
}

function sampleStrata<T>(strata: T[][], budget: number): Array<{ pending: T; weight: number }> {
  const ordered = strata.sort((a, b) => a.length - b.length);
  const out: Array<{ pending: T; weight: number }> = [];
  let remaining = budget;
  ordered.forEach((stratum, i) => {
    const share = Math.floor(remaining / (ordered.length - i));
    const kept = evenlySpaced(stratum, Math.max(0, share));
    remaining -= kept.length;
    const weight = kept.length ? stratum.length / kept.length : 0;
    for (const p of kept) out.push({ pending: p, weight });
  });
  return out;
}

type PendingAi = { workspaceId: string; event: AiEvent };

// As for events: the finest grouping that leaves every group a couple of points, so that no group is left out whole.
const failedKey = ({ event }: PendingAi) => (event.record.error ? 1 : 0);
const CALL_STRATA: Array<(item: PendingAi) => string> = [
  (item) => `${failedKey(item)}:${item.event.record.model ?? ""}`,
  (item) => `${failedKey(item)}:${item.event.record.provider ?? ""}`,
  (item) => `${failedKey(item)}`,
];
const STEP_STRATA: Array<(item: PendingAi) => string> = [(item) => `${failedKey(item)}:${item.event.record.kind}`];

// Model calls carry the cost and tokens, so they are left out last: tools and agents share what the calls do not need.
function sampleAi(pending: PendingAi[], budget: number): Array<{ pending: PendingAi; weight: number }> {
  if (pending.length <= budget) return pending.map((item) => ({ pending: item, weight: 1 }));
  const calls = pending.filter(({ event }) => event.record.kind === "model");
  const others = pending.filter(({ event }) => event.record.kind !== "model");
  const forCalls = Math.min(calls.length, others.length ? Math.floor(budget * 0.75) : budget);
  return [...sampleStrata(strataOf(calls, forCalls, CALL_STRATA), forCalls), ...sampleStrata(strataOf(others, budget - forCalls, STEP_STRATA), budget - forCalls)];
}

interface AiPoint {
  pending: PendingAi;
  weight: number;
  traceCalls: number;
}

const MINUTE_MS = 60_000;

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const name = key(item);
    const group = groups.get(name);
    if (group) group.push(item);
    else groups.set(name, [item]);
  }
  return groups;
}

const isCall = ({ event }: PendingAi) => event.record.kind === "model";
const traceOf = ({ event }: PendingAi) => event.record.traceId;
// The calls of a run that no view tells apart: the same for every filter, and in the same minute.
const partOf = ({ event }: PendingAi) =>
  JSON.stringify([
    event.record.traceId,
    Math.floor(event.record.startMs / MINUTE_MS),
    ...AI_FILTERS.map((name) => (name === "environment" ? event.environment : event.record[name])),
  ]);

/**
 * The points to write. Each carries its share of its run's own model calls, which add up to the calls that arrived: a
 * weight cannot say, as it also stands for calls of other traces. A share is only of calls that every filter and window
 * takes together with the point. A part of a run that sampling leaves out is written once more, as its last call with a
 * weight of 0, so that it changes no total and a stuck agent is still seen. Past the points held for that, the longest
 * runs first, a run reads shorter than it was, never longer.
 */
function aiPoints(pending: PendingAi[], budget: number): AiPoint[] {
  const calls = pending.filter(isCall);
  const lengths = new Map([...groupBy(calls, traceOf)].map(([trace, own]) => [trace, own.length]));
  const lengthOf = (part: PendingAi[]) => lengths.get(traceOf(part[0] as PendingAi)) ?? 0;
  const parts = groupBy(calls, partOf);
  const long = [...parts.values()].filter((part) => lengthOf(part) > RUNAWAY_CALLS).length;
  const held = pending.length <= budget ? 0 : Math.min(parts.size, Math.max(RUN_POINTS, long), Math.floor(budget / 2));
  const sampled = sampleAi(pending, budget - held);
  const written = groupBy(sampled.map((point) => point.pending).filter(isCall), partOf);
  const points = sampled.map(({ pending: item, weight }): AiPoint => {
    if (!isCall(item)) return { pending: item, weight, traceCalls: 0 };
    const part = partOf(item);
    return { pending: item, weight, traceCalls: (parts.get(part)?.length ?? 0) / (written.get(part)?.length ?? 1) };
  });
  const missing = [...parts].flatMap(([part, own]) => (written.has(part) ? [] : [own])).sort((a, b) => lengthOf(b) - lengthOf(a) || b.length - a.length);
  for (const own of missing.slice(0, held)) points.push({ pending: own.at(-1) as PendingAi, weight: 0, traceCalls: own.length });
  return points;
}

export class TelemetryFastPath {
  private readonly pending: PendingEntry[] = [];
  private readonly pendingAi: PendingAi[] = [];

  constructor(
    private readonly dataset: AnalyticsEngineDataset | undefined,
    private readonly budget = FAST_PATH_POINTS_PER_REQUEST,
    private readonly aiDataset?: AnalyticsEngineDataset,
  ) {}

  /** The fast path of a request, with every dataset the worker is bound to. */
  static of(env: { TELEMETRY_EVENTS?: AnalyticsEngineDataset; AI_SPANS?: AnalyticsEngineDataset }): TelemetryFastPath {
    return new TelemetryFastPath(env.TELEMETRY_EVENTS, undefined, env.AI_SPANS);
  }

  addAi(workspaceId: string, events: AiEvent[]) {
    for (const event of events) this.pendingAi.push({ workspaceId, event });
  }

  private flushAi(): number {
    if (!this.aiDataset || !this.pendingAi.length) return 0;
    const pending = this.pendingAi.splice(0);
    const points = aiPoints(pending, Math.min(AI_POINTS_PER_REQUEST, Math.floor(this.budget / 2)));
    let written = 0;
    try {
      for (const { pending: item, weight, traceCalls } of points) {
        this.aiDataset.writeDataPoint(toAiPoint(item.workspaceId, item.event, weight, traceCalls));
        written++;
      }
    } catch (error) {
      logger.error("Could not write AI spans to the fast path", { count: points.length, written }, error);
    }
    return written;
  }

  add(workspaceId: string, dataset: string, rows: TelemetryLakeRow[]) {
    for (const row of rows) this.pending.push({ workspaceId, dataset, row });
  }

  flush(): { received: number; written: number } {
    const budget = this.budget - this.flushAi();
    const received = this.pending.length;
    if (!this.dataset || received === 0) return { received, written: 0 };
    const sampled = sampleForFastPath(this.pending.splice(0), budget);
    let written = 0;
    // The rows are in the pipeline by now, so a point Analytics Engine refuses must not fail the request.
    try {
      for (const { pending, weight } of sampled) {
        this.dataset.writeDataPoint(toDataPoint(pending, weight));
        written++;
      }
    } catch (error) {
      logger.error("Could not write to the fast path", { count: sampled.length, written }, error);
    }
    return { received, written };
  }
}
