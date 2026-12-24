import { Exception } from "@loglane/core";
import type { AlignedBuckets } from "@loglane/core/bucketing";
import type { Calculation, CalculationOperator, Engine, HeatmapResult } from "@loglane/telemetry/query";
import { LAKE_COUNT, lakeCountIfSql, waeWeightSql } from "./aggregates";
import { lakeBucketSql, waeBucketSql } from "./buckets";
import { engineForCalculations, type Scope } from "./choose";
import type { QueryRunner } from "./clients";
import type { SparseFallback } from "./sparse";
import { lakePresenceSql, lakeValueSql, resolveKey, type ResolvedKey, valueTypeOf, waeColumn, waeDouble, waePresenceSql } from "./fields";
import { LAKE_FROM, type LakeScope, lakeWhere } from "./lake-sql";
import { toNumber } from "./mapping";
import { quoteIdentifier, sqlNumber } from "./sql";
import { type WaeScope, waeWhere } from "./wae-sql";

// HEATMAP(key): the distribution of a number over time. One query finds the value
// range, a second counts the events per time bucket and value bin. The value axis starts at zero unless a
// value is negative, and is cut into HEATMAP_BINS equal bins; the maximum falls in the last bin.

export const HEATMAP_BINS = 50;

type Row = Record<string, unknown>;

export function heatmapKey(calculation: Calculation): ResolvedKey {
  if (!calculation.key) throw new Exception("A heatmap needs a numeric key", 400, { operator: "heatmap" });
  return resolveKey(calculation.key, calculation.keyType ?? "number");
}

// The lake reads a string-typed key as a number where it parses; Analytics Engine has numbers only in doubles.
function lakeNumberSql(resolved: ResolvedKey): string {
  const value = lakeValueSql(resolved);
  return valueTypeOf(resolved) === "number" ? value : `TRY_CAST(${value} AS DOUBLE)`;
}

export type HeatmapRange = { lo: number; hi: number; width: number; count: number };

// Zero-based unless a value is negative; a range of one value gets one-wide bins.
export function heatmapRange(min: number | undefined, max: number | undefined, count: number, bins = HEATMAP_BINS): HeatmapRange | null {
  if (min === undefined || max === undefined || count <= 0) return null;
  const lo = Math.min(0, min);
  const hi = Math.max(max, lo);
  const width = hi > lo ? (hi - lo) / bins : 1;
  return { lo, hi, width, count };
}

export function lakeHeatmapRangeSql(scope: LakeScope, resolved: ResolvedKey): string {
  const value = lakeNumberSql(resolved);
  return `SELECT MIN(${value}) AS "lo", MAX(${value}) AS "hi", ${lakeCountIfSql(`${value} IS NOT NULL`)} AS "n"\nFROM ${LAKE_FROM}\nWHERE ${lakeWhere(scope, [lakePresenceSql(resolved)])}`;
}

export function lakeHeatmapSql(scope: LakeScope, resolved: ResolvedKey, plan: AlignedBuckets, range: HeatmapRange, bins = HEATMAP_BINS): string {
  const value = lakeNumberSql(resolved);
  const bin = `CAST(FLOOR((${value} - ${sqlNumber(range.lo)}) / ${sqlNumber(range.width)}) AS BIGINT)`;
  return [
    `SELECT ${lakeBucketSql(plan)} AS "bucket", ${bin} AS "bin", ${LAKE_COUNT} AS "n"`,
    `FROM ${LAKE_FROM}`,
    `WHERE ${lakeWhere(scope, [lakePresenceSql(resolved), `${value} IS NOT NULL`])}`,
    `GROUP BY "bucket", "bin"`,
    `LIMIT ${plan.count * (bins + 1)}`,
  ].join("\n");
}

function waeNumber(resolved: ResolvedKey) {
  const column = waeColumn(resolved);
  if (column?.valueType !== "number") throw new Exception("Telemetry heatmap key is not in the fast path column map", 500, { key: resolved.key });
  return column;
}

const EVENT_TIME = waeDouble("timestampMs");

export function waeHeatmapRangeSql(scope: WaeScope, resolved: ResolvedKey): string {
  const column = waeNumber(resolved);
  return `SELECT min(${column.column}) AS lo, max(${column.column}) AS hi, SUM(${waeWeightSql()}) AS n, count() AS r\nFROM ${quoteIdentifier(scope.dataset)}\nWHERE ${waeWhere(scope, [waePresenceSql(column)])}\nFORMAT JSON`;
}

export function waeHeatmapSql(scope: WaeScope, resolved: ResolvedKey, plan: AlignedBuckets, range: HeatmapRange, bins = HEATMAP_BINS): string {
  const column = waeNumber(resolved);
  return [
    `SELECT ${waeBucketSql(plan, EVENT_TIME)} AS bucket, floor((${column.column} - ${sqlNumber(range.lo)}) / ${sqlNumber(range.width)}) AS bin, SUM(${waeWeightSql()}) AS n`,
    `FROM ${quoteIdentifier(scope.dataset)}`,
    `WHERE ${waeWhere(scope, [waePresenceSql(column)])}`,
    "GROUP BY bucket, bin",
    `LIMIT ${plan.count * (bins + 1)}`,
    "FORMAT JSON",
  ].join("\n");
}

// The maximum computes to bin `bins` exactly; it belongs in the last bin. Cells of one bucket and bin merge.
export function heatmapCells(rows: Row[], bins = HEATMAP_BINS): HeatmapResult["cells"] {
  const merged = new Map<string, { bucketMs: number; bin: number; count: number }>();
  for (const row of rows) {
    const bucketMs = toNumber(row.bucket);
    const raw = toNumber(row.bin);
    const count = toNumber(row.n) ?? 0;
    if (bucketMs === undefined || raw === undefined || count <= 0) continue;
    const bin = Math.min(bins - 1, Math.max(0, Math.floor(raw)));
    const id = `${bucketMs}:${bin}`;
    const cell = merged.get(id);
    if (cell) cell.count += count;
    else merged.set(id, { bucketMs, bin, count });
  }
  return [...merged.values()].map((cell) => ({ ...cell, count: Math.round(cell.count) })).sort((a, b) => a.bucketMs - b.bucketMs || a.bin - b.bin);
}

// What the table under a heatmap shows of its key: how many events have it, and its exact percentiles. The count
// comes first: run-query rounds it.
export const HEATMAP_SUMMARY = ["count", "median", "p95", "p99", "max"] as const satisfies CalculationOperator[];

export function heatmapSummaryCalculations(calculation: Calculation): Calculation[] {
  const key = heatmapKey(calculation).key;
  return HEATMAP_SUMMARY.map((operator) => ({ operator, key, keyType: calculation.keyType ?? "number" }));
}

export function heatmapEngine(scope: Scope, calculation: Calculation): Engine {
  // A heatmap needs the same column as MAX of the key.
  return engineForCalculations({ ...scope, calculations: [{ operator: "max", key: calculation.key, keyType: calculation.keyType ?? "number" }] });
}

export async function runHeatmap(
  runner: QueryRunner,
  engine: Engine,
  scopes: { lake: LakeScope; wae: WaeScope },
  calculation: Calculation,
  plan: AlignedBuckets,
  sparse: SparseFallback,
): Promise<HeatmapResult> {
  const resolved = heatmapKey(calculation);
  const empty: HeatmapResult = { min: 0, max: 0, bins: HEATMAP_BINS, startMs: plan.startMs, grainMs: plan.grainMs, buckets: plan.count, count: 0, cells: [] };
  const [bounds] = engine === "fast-path" ? await runner.runWae(waeHeatmapRangeSql(scopes.wae, resolved)) : await runner.runLake(lakeHeatmapRangeSql(scopes.lake, resolved));
  if (engine === "fast-path") {
    const fromLake = await sparse.read(toNumber(bounds?.r) ?? 0, async () => {
      const answer = await runHeatmap(runner, "lake", scopes, calculation, plan, sparse);
      return { answer, events: answer.count };
    });
    if (fromLake) return fromLake;
  }
  const range = heatmapRange(toNumber(bounds?.lo), toNumber(bounds?.hi), toNumber(bounds?.n) ?? 0);
  if (!range) return empty;
  const rows =
    engine === "fast-path" ? await runner.runWae(waeHeatmapSql(scopes.wae, resolved, plan, range)) : await runner.runLake(lakeHeatmapSql(scopes.lake, resolved, plan, range));
  return { ...empty, min: range.lo, max: range.hi, count: Math.round(range.count), cells: heatmapCells(rows) };
}
