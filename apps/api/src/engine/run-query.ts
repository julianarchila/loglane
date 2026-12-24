import type { AlignedBuckets } from "@loglane/core/bucketing";
import { calculationAlias, calculationLabel, havingHolds, havingIndex, orderIndex, zeroFills } from "./aggregates";
import { type BucketRow, bucketPlan, toSeries } from "./buckets";
import { engineForCalculations, engineForCountSeries } from "./choose";
import { type LakeExecutor, QueryRunner, type WaeExecutor } from "./clients";
import { resolveKey, waeColumn } from "./fields";
import {
  type CalculationShape,
  type EventCursor,
  type LakeScope,
  lakeCalculationSql,
  lakeCountSeriesSql,
  lakeEventsSql,
  lakeInvocationEventsSql,
  lakePatternSeriesSql,
  lakePatternsSql,
  lakeRequestIdsSql,
  lakeTraceCursorSql,
  lakeTraceIdsSql,
  lakeTraceSummariesSql,
} from "./lake-sql";
import { eventFields, groupKeyOf, groupsOf, groupTupleOf, lakeRowToEvent, parseEventCursor, toNumber } from "./mapping";
import type {
  Aggregate,
  Calculation,
  CalculationResult,
  Engine,
  GroupBy,
  InWorkspace,
  PatternResult,
  QueryRequest,
  QueryResult,
  SeriesPoint,
  TelemetryEvent,
  TraceSummary,
} from "@loglane/telemetry/query";
import { heatmapEngine, heatmapSummaryCalculations, runHeatmap } from "./heatmap";
import { pointsOf, SparseFallback } from "./sparse";
import { clamp, validateScope } from "./validate";
import { mergeTemplates, patternFilter, type TemplateCount } from "./patterns";
import { type WaeCalculationOptions, waeCalculationSql, waeCountSeriesSql, type WaeScope } from "./wae-sql";

type Row = Record<string, unknown>;

export type EngineDeps = {
  lake: LakeExecutor;
  wae: WaeExecutor;
  waeDataset: string;
  // The oldest event time the lake keeps when retention runs; Analytics Engine queries start no earlier.
  waeEarliestMs?: number;
  newRunId?: () => string;
  now?: () => number;
};

export const DEFAULT_EVENTS_LIMIT = 100;
export const MAX_EVENTS_LIMIT = 2000;
export const DEFAULT_GROUP_LIMIT = 10;
export const MAX_GROUP_LIMIT = 100;
const DEFAULT_INVOCATIONS = 20;
const MAX_INVOCATIONS = 100;
const DEFAULT_PATTERNS = 20;
// The most templates the patterns view reads and merges.
const PATTERN_TEMPLATES = 300;

export type WorkspaceQueryRequest = InWorkspace<QueryRequest>;

type Context = {
  request: WorkspaceQueryRequest;
  runner: QueryRunner;
  plan: AlignedBuckets;
  lakeScope: LakeScope;
  waeScope: WaeScope;
  sparse: SparseFallback;
};

export async function runQuery(deps: EngineDeps, request: WorkspaceQueryRequest): Promise<QueryResult> {
  validateScope(request);
  const now = deps.now ?? Date.now;
  const started = now();
  const params = request.parameters ?? {};
  const runner = new QueryRunner(deps.lake, deps.wae, request.dry ?? false);
  const waeScope: WaeScope = {
    workspaceId: request.workspaceId,
    dataset: deps.waeDataset,
    timeframe: request.timeframe,
    datasets: params.datasets,
    filters: params.filters,
    filterCombination: params.filterCombination,
    earliestMs: deps.waeEarliestMs,
  };
  const context: Context = {
    request,
    runner,
    plan: bucketPlan(request.timeframe, request.granularity, request.bucketMs),
    lakeScope: {
      workspaceId: request.workspaceId,
      timeframe: request.timeframe,
      datasets: params.datasets,
      filters: params.filters,
      filterCombination: params.filterCombination,
      needle: params.needle,
    },
    waeScope,
    sparse: new SparseFallback(runner, waeScope),
  };

  const partial: Omit<QueryResult, "run" | "statistics"> = {};
  let engine: Engine = "lake";
  switch (request.view) {
    case "events":
      partial.events = await eventsView(context);
      break;
    case "calculations": {
      const result = await calculationsView(context);
      partial.calculations = result.calculations;
      engine = result.engine;
      break;
    }
    case "traces":
      partial.traces = await tracesView(context);
      break;
    case "invocations":
      partial.invocations = await invocationsView(context);
      break;
    case "patterns":
      partial.patterns = await patternsView(context);
      break;
  }

  const dry = request.dry ?? false;
  return {
    run: {
      id: deps.newRunId ? deps.newRunId() : crypto.randomUUID(),
      view: request.view,
      granularity: context.plan.count,
      timeframe: request.timeframe,
      status: "COMPLETED",
      dry,
      ...(dry ? { sql: context.runner.sql } : {}),
    },
    statistics: { elapsed: now() - started, rows_read: context.runner.rowsRead, bytes_read: 0, abr_level: 1, engine },
    ...partial,
  };
}

function eventCursor(request: QueryRequest): EventCursor | undefined {
  const parsed = parseEventCursor(request.offset);
  return parsed === undefined ? undefined : { ...parsed, direction: request.offsetDirection ?? "next" };
}

async function countSeries(context: Context): Promise<SeriesPoint[]> {
  const { runner, plan, request } = context;
  const params = request.parameters ?? {};
  const interval = plan.grainMs / 1000;
  const engine = engineForCountSeries({ filters: params.filters, needle: params.needle, timeframe: request.timeframe, earliestMs: context.waeScope.earliestMs });
  const toBuckets = (rows: Row[]): BucketRow[] =>
    rows.map((row) => {
      const weighted = toNumber(row.n) ?? 0;
      const points = toNumber(row.r) ?? 0;
      const count = Math.round(weighted);
      return {
        bucketMs: toNumber(row.bucket) ?? 0,
        groupKey: "[]",
        aggregate: { value: count, count, interval, sampleInterval: points > 0 ? weighted / points : 1, groups: [] },
      };
    });
  const readLake = () => runner.runLake(lakeCountSeriesSql(context.lakeScope, plan));
  const readFastPath = async () => {
    const sampled = await runner.runWae(waeCountSeriesSql(context.waeScope, plan));
    const fromLake = await context.sparse.read(pointsOf(sampled), async () => {
      const answer = await readLake();
      return { answer, events: pointsOf(answer) };
    });
    return fromLake ?? sampled;
  };
  const rows = toBuckets(engine === "fast-path" ? await readFastPath() : await readLake());
  return toSeries(plan, rows, [{ key: "[]", groups: [] }], true);
}

async function eventsView(context: Context): Promise<NonNullable<QueryResult["events"]>> {
  const limit = clamp(context.request.limit, DEFAULT_EVENTS_LIMIT, MAX_EVENTS_LIMIT);
  const cursor = eventCursor(context.request);
  const [rows, series] = await Promise.all([context.runner.runLake(lakeEventsSql(context.lakeScope, limit + 1, cursor)), countSeries(context)]);
  const hasMore = rows.length > limit;
  const events = rows.slice(0, limit).map(lakeRowToEvent);
  if (cursor?.direction === "prev") events.reverse();
  const count = series.reduce((sum, point) => sum + point.data.reduce((inner, aggregate) => inner + aggregate.value, 0), 0);
  return { events, count, hasMore, fields: eventFields(events), series };
}

function shapeOf(request: QueryRequest): CalculationShape {
  const params = request.parameters ?? {};
  const calculations: Calculation[] = params.calculations?.length ? params.calculations : [{ operator: "count" }];
  return {
    calculations,
    groupBys: params.groupBys ?? [],
    havings: params.havings,
    orderBy: params.orderBy,
    limit: clamp(params.limit, DEFAULT_GROUP_LIMIT, MAX_GROUP_LIMIT),
  };
}

function passesHavings(row: Row, shape: CalculationShape, readValue: (row: Row, index: number) => number | undefined): boolean {
  return (shape.havings ?? []).every((having) => {
    const value = readValue(row, havingIndex(having, shape.calculations));
    return value !== undefined && havingHolds(value, having);
  });
}

// Heatmaps run on their own (two queries each, ungrouped), alongside their summary statistics (grouped
// like the query); the other calculations run together. The results keep the request's order.
async function calculationsView(context: Context): Promise<{ calculations: CalculationResult[]; engine: Engine }> {
  const { request, runner, plan } = context;
  const params = request.parameters ?? {};
  const shape = shapeOf(request);
  const isHeatmap = (calculation: Calculation) => calculation.operator === "heatmap";
  if (!shape.calculations.some(isHeatmap)) return regularCalculations(context, shape);
  const regular = shape.calculations.filter((calculation) => !isHeatmap(calculation));
  const scope = { filters: params.filters, needle: params.needle, timeframe: request.timeframe, earliestMs: context.waeScope.earliestMs };
  const heatmapEngines = shape.calculations.map((calculation) => (isHeatmap(calculation) ? heatmapEngine(scope, calculation) : null));
  const [rest, heatmaps, summaries] = await Promise.all([
    regular.length ? regularCalculations(context, { ...shape, calculations: regular }) : Promise.resolve(null),
    Promise.all(
      shape.calculations.map((calculation, i) => {
        const engine = heatmapEngines[i];
        return engine ? runHeatmap(runner, engine, { lake: context.lakeScope, wae: context.waeScope }, calculation, plan, context.sparse) : null;
      }),
    ),
    // Each heatmap's exact count and percentiles, per group of the query, for the table under the charts.
    Promise.all(
      shape.calculations.map((calculation) =>
        isHeatmap(calculation)
          ? regularCalculations(context, { calculations: heatmapSummaryCalculations(calculation), groupBys: shape.groupBys, limit: shape.limit }, { series: false })
          : null,
      ),
    ),
  ]);
  let next = 0;
  const calculations = shape.calculations.map((calculation, i): CalculationResult => {
    const heatmap = heatmaps[i];
    if (heatmap) {
      const aggregate: Aggregate = { value: heatmap.count, count: heatmap.count, interval: (request.timeframe.to - request.timeframe.from) / 1000, sampleInterval: 1, groups: [] };
      // A sampled count is a weighted sum: whole events read better, as the heatmap's own count does.
      const summary = summaries[i]?.calculations.map((result, s) => ({
        alias: result.alias,
        calculation: result.calculation,
        aggregates: s === 0 ? result.aggregates.map((aggregate) => ({ ...aggregate, value: Math.round(aggregate.value) })) : result.aggregates,
      }));
      return { alias: calculationAlias(calculation), calculation: calculationLabel(calculation), aggregates: heatmap.count ? [aggregate] : [], series: [], heatmap, summary };
    }
    return rest?.calculations[next++] as CalculationResult;
  });
  const engine = rest?.engine === "lake" || heatmapEngines.includes("lake") || summaries.some((summary) => summary?.engine === "lake") ? "lake" : "fast-path";
  return { calculations, engine };
}

// `series: false` reads the totals per group only, for a table.
async function regularCalculations(context: Context, shape: CalculationShape, options: { series?: boolean } = {}): Promise<{ calculations: CalculationResult[]; engine: Engine }> {
  const withSeries = options.series ?? true;
  const { request, runner, plan } = context;
  const params = request.parameters ?? {};
  const groupBys = shape.groupBys ?? [];
  const engine = engineForCalculations({
    filters: params.filters,
    needle: params.needle,
    timeframe: request.timeframe,
    earliestMs: context.waeScope.earliestMs,
    calculations: shape.calculations,
    groupBys,
    havings: shape.havings,
    orderBy: shape.orderBy,
  });
  const windowSeconds = (request.timeframe.to - request.timeframe.from) / 1000;
  const grainSeconds = plan.grainMs / 1000;
  for (const having of shape.havings ?? []) havingIndex(having, shape.calculations);

  const toAggregate = (row: Row, column: string, interval: number): Aggregate | null => {
    const value = toNumber(row[column]);
    if (value === undefined) return null;
    const n = toNumber(row.n) ?? 0;
    const points = toNumber(row.r) ?? 0;
    return {
      value,
      count: Math.round(n),
      interval,
      sampleInterval: points > 0 ? n / points : 1,
      groups: groupsOf(row, groupBys),
    };
  };

  const build = (calculation: Calculation, column: string, aggregateRows: Row[], seriesRows: Row[]): CalculationResult => {
    const aggregates = aggregateRows.map((row) => toAggregate(row, column, windowSeconds)).filter((a): a is Aggregate => a !== null);
    const groupOrder = aggregateRows.map((row) => ({ key: groupKeyOf(row, groupBys), groups: groupsOf(row, groupBys) }));
    const bucketRows: BucketRow[] = [];
    for (const row of seriesRows) {
      const aggregate = toAggregate(row, column, grainSeconds);
      if (aggregate) bucketRows.push({ bucketMs: toNumber(row.bucket) ?? 0, groupKey: groupKeyOf(row, groupBys), aggregate });
    }
    return {
      alias: calculationAlias(calculation),
      calculation: calculationLabel(calculation),
      aggregates,
      series: toSeries(plan, bucketRows, groupOrder, zeroFills(calculation)),
    };
  };

  const readLake = async (): Promise<{ answer: { calculations: CalculationResult[]; engine: Engine }; events: number }> => {
    // A count is a sum of weights, and the sum over no event at all is NULL where a count is zero.
    const counts = shape.calculations.flatMap((calculation, i) => (calculation.operator === "count" ? [`c${i}`] : []));
    const zeroCounts = (row: Row): Row => ({ ...row, ...Object.fromEntries(counts.filter((column) => row[column] === null).map((column) => [column, 0])) });
    let aggregateRows = (await runner.runLake(lakeCalculationSql(context.lakeScope, shape))).map(zeroCounts);
    const events = pointsOf(aggregateRows);
    if (groupBys.length === 0) aggregateRows = aggregateRows.filter((row) => passesHavings(row, shape, (r, i) => toNumber(r[`c${i}`])));
    const groups = aggregateRows.map((row) => groupTupleOf(row, groupBys));
    const seriesRows = withSeries && aggregateRows.length > 0 ? await runner.runLake(lakeCalculationSql(context.lakeScope, shape, { plan, groups })) : [];
    return { answer: { engine: "lake", calculations: shape.calculations.map((calculation, i) => build(calculation, `c${i}`, aggregateRows, seriesRows)) }, events };
  };
  if (engine === "lake") return (await readLake()).answer;

  const order = orderIndex(shape.orderBy, shape.calculations);
  const runWae = async (index: number, options: WaeCalculationOptions = {}) =>
    (await runner.runWae(waeCalculationSql(context.waeScope, shape, index, options))).map((row) => withAbsentGroups(row, groupBys));
  let orderRows = await runWae(order);
  // Before the havings: a sampled count can fall on the wrong side of one.
  const fromLake = await context.sparse.read(pointsOf(orderRows), readLake);
  if (fromLake) return fromLake;
  if (groupBys.length === 0) orderRows = orderRows.filter((row) => passesHavings(row, shape, (r) => toNumber(r.c0)));
  const groups = orderRows.map((row) => groupTupleOf(row, groupBys));
  const rank = new Map(orderRows.map((row, i) => [groupKeyOf(row, groupBys), i]));
  const calculations = await Promise.all(
    shape.calculations.map(async (calculation, i) => {
      if (orderRows.length === 0) return build(calculation, "c0", [], []);
      const ownRows = i === order ? orderRows : await runWae(i, { within: groups });
      const aggregateRows = ownRows
        .filter((row) => rank.has(groupKeyOf(row, groupBys)))
        .sort((a, b) => (rank.get(groupKeyOf(a, groupBys)) ?? 0) - (rank.get(groupKeyOf(b, groupBys)) ?? 0));
      const seriesRows = withSeries ? await runWae(i, { series: { plan, groups } }) : [];
      return build(calculation, "c0", aggregateRows, seriesRows);
    }),
  );
  return { engine, calculations };
}

function withAbsentGroups(row: Row, groupBys: GroupBy[]): Row {
  const next = { ...row };
  groupBys.forEach((groupBy, i) => {
    const column = waeColumn(resolveKey(groupBy.value, groupBy.type));
    if (column?.valueType === "number" && (toNumber(next[`g${i}`]) ?? 0) < 0) next[`g${i}`] = null;
  });
  return next;
}

async function tracesView(context: Context): Promise<TraceSummary[]> {
  const { request, runner } = context;
  const limit = clamp(request.limit, DEFAULT_EVENTS_LIMIT, MAX_EVENTS_LIMIT);
  let cursor: EventCursor | undefined;
  if (request.offset) {
    const [row] = await runner.runLake(lakeTraceCursorSql(context.lakeScope, request.offset));
    const ms = toNumber(row?.lastMs);
    if (ms !== undefined) cursor = { ms, key: request.offset, direction: request.offsetDirection ?? "next" };
  }
  const idRows = await runner.runLake(lakeTraceIdsSql(context.lakeScope, limit, cursor));
  const ids = idRows.map((row) => String(row.traceId)).filter((id) => id !== "" && id !== "null");
  if (cursor?.direction === "prev") ids.reverse();
  if (ids.length === 0) return [];

  const summaries = new Map<string, TraceSummary & { services: Set<string>; errorSet: Set<string> }>();
  for (const id of ids) {
    summaries.set(id, {
      traceId: id,
      rootSpanName: "",
      rootTransactionName: "",
      service: [],
      spans: 0,
      errors: [],
      traceStartMs: Number.POSITIVE_INFINITY,
      traceEndMs: Number.NEGATIVE_INFINITY,
      traceDurationMs: 0,
      services: new Set(),
      errorSet: new Set(),
    });
  }
  for (const row of await runner.runLake(lakeTraceSummariesSql(context.lakeScope, ids))) {
    const summary = summaries.get(String(row.traceId));
    if (!summary) continue;
    summary.spans += toNumber(row.spans) ?? 0;
    const start = toNumber(row.startMs);
    const end = toNumber(row.endMs);
    if (start !== undefined) summary.traceStartMs = Math.min(summary.traceStartMs, start);
    if (end !== undefined) summary.traceEndMs = Math.max(summary.traceEndMs, end);
    if (typeof row.service === "string" && row.service) summary.services.add(row.service);
    if (typeof row.err === "string" && row.err) summary.errorSet.add(row.err);
    if (!summary.rootSpanName && typeof row.rootSpanName === "string") summary.rootSpanName = row.rootSpanName;
    if (!summary.rootTransactionName && typeof row.rootTransactionName === "string") summary.rootTransactionName = row.rootTransactionName;
  }
  return ids.map((id) => {
    const { services, errorSet, ...summary } = summaries.get(id) as TraceSummary & { services: Set<string>; errorSet: Set<string> };
    const startMs = Number.isFinite(summary.traceStartMs) ? summary.traceStartMs : 0;
    const endMs = Number.isFinite(summary.traceEndMs) ? summary.traceEndMs : startMs;
    return { ...summary, service: [...services].sort(), errors: [...errorSet], traceStartMs: startMs, traceEndMs: endMs, traceDurationMs: Math.max(0, endMs - startMs) };
  });
}

async function invocationsView(context: Context): Promise<Record<string, TelemetryEvent[]>> {
  const { request, runner } = context;
  const count = clamp(request.limit, DEFAULT_INVOCATIONS, MAX_INVOCATIONS);
  const ids = (await runner.runLake(lakeRequestIdsSql(context.lakeScope, count))).map((row) => String(row.requestId)).filter((id) => id !== "" && id !== "null");
  const invocations: Record<string, TelemetryEvent[]> = {};
  if (ids.length === 0) return invocations;
  for (const id of ids) invocations[id] = [];
  for (const row of await runner.runLake(lakeInvocationEventsSql(context.lakeScope, ids, MAX_EVENTS_LIMIT))) {
    const event = lakeRowToEvent(row);
    const id = event.$metadata.requestId;
    if (id && invocations[id]) invocations[id].push(event);
  }
  return invocations;
}

async function patternsView(context: Context): Promise<PatternResult[]> {
  const { request, runner, plan } = context;
  const limit = clamp(request.parameters?.limit, DEFAULT_PATTERNS, MAX_GROUP_LIMIT);
  // More templates than patterns are read, so the ones that merge into a pattern are counted with it.
  const rows = await runner.runLake(lakePatternsSql(context.lakeScope, PATTERN_TEMPLATES));
  const templates: TemplateCount[] = rows.map((row) => ({
    template: String(row.pattern ?? ""),
    field: row.field === "errorTemplate" ? "errorTemplate" : "messageTemplate",
    service: typeof row.service === "string" ? row.service : null,
    count: toNumber(row.n) ?? 0,
  }));
  const patterns = mergeTemplates(templates).slice(0, limit);
  if (patterns.length === 0) return [];
  const keyOf = (template: string, field: string, service: string | null) => JSON.stringify([template, field, service]);
  const owner = new Map<string, number>();
  patterns.forEach((pattern, index) => {
    for (const template of pattern.templates) owner.set(keyOf(template, pattern.field, pattern.service), index);
  });
  const members = patterns.flatMap((pattern) => pattern.templates.map((template) => ({ template, field: pattern.field, service: pattern.service })));
  const seriesRows = await runner.runLake(lakePatternSeriesSql(context.lakeScope, plan, members));
  // A pattern's count in a bucket is the sum of its templates' counts.
  const sums = patterns.map(() => new Map<number, number>());
  for (const row of seriesRows) {
    const index = owner.get(keyOf(String(row.pattern ?? ""), String(row.field ?? ""), typeof row.service === "string" ? row.service : null));
    if (index === undefined) continue;
    const bucket = toNumber(row.bucket) ?? 0;
    const sum = sums[index] as Map<number, number>;
    sum.set(bucket, (sum.get(bucket) ?? 0) + (toNumber(row.n) ?? 0));
  }
  const interval = plan.grainMs / 1000;
  return patterns.map((pattern, index) => {
    const bucketRows: BucketRow[] = [...(sums[index] as Map<number, number>)].map(([bucketMs, count]) => ({
      bucketMs,
      groupKey: "[]",
      aggregate: { value: count, count, interval, sampleInterval: 1, groups: [] },
    }));
    return {
      pattern: pattern.pattern,
      field: pattern.field,
      templates: pattern.templates,
      filter: patternFilter(pattern),
      service: pattern.service ?? "",
      count: pattern.count,
      series: toSeries(plan, bucketRows, [{ key: "[]", groups: [] }], true),
    };
  });
}
