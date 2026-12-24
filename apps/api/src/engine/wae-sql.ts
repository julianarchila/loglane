import { Exception } from "@loglane/core";
import { AUDIT_DATASET } from "@loglane/telemetry/datasets";
import type { AlignedBuckets } from "@loglane/core/bucketing";
import { HAVING_COMPARATORS, havingIndex, waeAggregateSql, waeCalculationColumn, waeWeightSql } from "./aggregates";
import { waeBucketSql } from "./buckets";
import { resolveKey, type ResolvedKey, waeBlob, waeColumn, waeDouble, waePresenceSql } from "./fields";
import { waeFiltersSql } from "./filters";
import { type CalculationShape, type GroupTuple, groupMatchSql, writeTimeWindow } from "./lake-sql";
import { quoteIdentifier, sqlNumber, sqlString, workspaceClause } from "./sql";
import type { Calculation, FilterNode, Timeframe } from "@loglane/telemetry/query";

export type WaeScope = {
  // The workspace whose points are read (index1): always the first clause of the WHERE.
  workspaceId: string;
  dataset: string;
  timeframe: Timeframe;
  datasets?: string[];
  filters?: FilterNode[];
  filterCombination?: "and" | "or";
  // The retention floor: Analytics Engine keeps points the lake's retention already removed.
  earliestMs?: number;
};

const EVENT_TIME = waeDouble("timestampMs");

// `timestamp` is the write time and bounds the scan; the event time double gives the exact window.
export function waeWhere(scope: WaeScope, extra: string[] = []): string {
  const to = scope.timeframe.to;
  const from = Math.min(to, Math.max(scope.timeframe.from, scope.earliestMs ?? 0));
  const written = writeTimeWindow({ ...scope.timeframe, from });
  const clauses = [
    workspaceClause(scope.workspaceId, "wae"),
    `timestamp >= toDateTime(${Math.floor(written.from / 1000)})`,
    `timestamp < toDateTime(${Math.ceil(written.to / 1000)})`,
    `${EVENT_TIME} >= ${sqlNumber(from)}`,
    `${EVENT_TIME} < ${sqlNumber(to)}`,
  ];
  // index1 is the workspace (the sampling key); the dataset is a blob.
  // A query over every dataset leaves out the audit trail, which is read by naming it.
  if (scope.datasets?.length) clauses.push(`${waeBlob("dataset")} IN (${scope.datasets.map((dataset) => sqlString(dataset, "wae")).join(", ")})`);
  else clauses.push(`${waeBlob("dataset")} != ${sqlString(AUDIT_DATASET, "wae")}`);
  const filters = waeFiltersSql(scope.filters, scope.filterCombination);
  if (filters) clauses.push(filters);
  clauses.push(...extra);
  return clauses.join("\n  AND ");
}

function from(scope: WaeScope): string {
  return quoteIdentifier(scope.dataset);
}

export function waeCountSeriesSql(scope: WaeScope, plan: AlignedBuckets): string {
  return `SELECT ${waeBucketSql(plan, EVENT_TIME)} AS bucket, SUM(${waeWeightSql()}) AS n, count() AS r\nFROM ${from(scope)}\nWHERE ${waeWhere(scope)}\nGROUP BY bucket\nORDER BY bucket\nLIMIT ${plan.count}\nFORMAT JSON`;
}

// How many events the scope's points stand for (n) and how many points there are (r), whatever the filters:
// n above r means events were left out, so a filter that matches few of them may match no point. The ingest
// rules' own sample interval is not part of it, because the lake does not hold those events either.
export function waeSamplingSql(scope: WaeScope): string {
  const unfiltered = { ...scope, filters: undefined, filterCombination: undefined };
  return `SELECT SUM(${waeDouble("weight")} * _sample_interval) AS n, count() AS r\nFROM ${from(scope)}\nWHERE ${waeWhere(unfiltered)}\nFORMAT JSON`;
}

function waeGroupExpressions(shape: CalculationShape): Array<{ sql: string; numeric: boolean }> {
  return (shape.groupBys ?? []).map((groupBy) => {
    const column = waeColumn(resolveKey(groupBy.value, groupBy.type));
    if (!column) throw new Exception("Telemetry group key is not in the fast path column map", 500, { key: groupBy.value });
    return { sql: column.column, numeric: column.valueType === "number" };
  });
}

export type WaeCalculationOptions = {
  series?: { plan: AlignedBuckets; groups: GroupTuple[] };
  within?: GroupTuple[];
};

// One query per calculation, because a calculation over a double also requires the double to be
// present, where the lake skips NULL. The ordering calculation selects the groups, and `within`
// restricts every other calculation to them.
export function waeCalculationSql(scope: WaeScope, shape: CalculationShape, index: number, options: WaeCalculationOptions = {}): string {
  const { series, within } = options;
  const calculation = shape.calculations[index] as Calculation;
  const column = waeCalculationColumn(calculation);
  const groups = waeGroupExpressions(shape);
  const aggregate = waeAggregateSql(calculation);
  const select = [
    ...(series ? [`${waeBucketSql(series.plan, EVENT_TIME)} AS bucket`] : []),
    ...groups.map((group, i) => `${group.sql} AS g${i}`),
    `${aggregate} AS c0`,
    `SUM(${waeWeightSql()}) AS n`,
    `count() AS r`,
  ];
  const extra: string[] = [];
  if (column) extra.push(waePresenceSql(column));
  const restrictTo = series?.groups ?? within;
  if (restrictTo && groups.length > 0 && restrictTo.length > 0) extra.push(groupMatchSql(groups, restrictTo, "wae"));
  const groupColumns = [...(series ? ["bucket"] : []), ...groups.map((_, i) => `g${i}`)];
  const lines = [`SELECT ${select.join(", ")}`, `FROM ${from(scope)}`, `WHERE ${waeWhere(scope, extra)}`];
  if (groupColumns.length) lines.push(`GROUP BY ${groupColumns.join(", ")}`);
  const havings = (shape.havings ?? []).filter((having) => havingIndex(having, shape.calculations) === index);
  if (!series && !within && groups.length && havings.length) {
    lines.push(`HAVING ${havings.map((having) => `${aggregate} ${HAVING_COMPARATORS[having.operation]} ${sqlNumber(having.value)}`).join(" AND ")}`);
  }
  if (series) {
    lines.push("ORDER BY bucket");
    lines.push(`LIMIT ${series.plan.count * Math.max(1, series.groups.length)}`);
  } else if (within) {
    if (groups.length) lines.push(`LIMIT ${Math.max(1, within.length)}`);
  } else if (groups.length) {
    lines.push(`ORDER BY c0 ${shape.orderBy?.order === "asc" ? "ASC" : "DESC"}`);
    lines.push(`LIMIT ${shape.limit}`);
  }
  lines.push("FORMAT JSON");
  return lines.join("\n");
}

export function waeValuesSql(scope: WaeScope, resolved: ResolvedKey, limit: number): string {
  const column = waeColumn(resolved);
  if (!column) throw new Exception("Telemetry value key is not in the fast path column map", 500, { key: resolved.key });
  return `SELECT ${waeBlob("dataset")} AS ds, ${column.column} AS v, SUM(${waeWeightSql()}) AS n\nFROM ${from(scope)}\nWHERE ${waeWhere(scope, [waePresenceSql(column)])}\nGROUP BY ds, v\nORDER BY n DESC\nLIMIT ${limit}\nFORMAT JSON`;
}
