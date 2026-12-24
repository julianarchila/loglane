import {
  bucketWidthFor,
  type Calculation,
  type CalculationOperator,
  type ExplorerQuery,
  type Filter,
  filterValue,
  resolveTimeframe,
  type TimeRange,
  type ValueType,
} from "./query";
import type { SqlSuggestion } from "./sql";
import type { SuggestedQuery } from "./suggested-queries";

// A suggested query as the SQL that answers it, for the Explorer's SQL mode. It gives the builder's numbers (the same
// weights for sampled events, see apps/api/src/engine/aggregates.ts), written the way a person would: a query with a
// limit is a ranking, and one without is a row per time bucket, the latest first.

export const suggestionSql = (suggestion: SuggestedQuery | SqlSuggestion, range: TimeRange): string =>
  "sql" in suggestion ? suggestion.sql : explorerSql(suggestion.query(range));

const QUANTILES: Partial<Record<CalculationOperator, number>> = { median: 0.5, p75: 0.75, p90: 0.9, p95: 0.95, p99: 0.99 };

// Fields whose column has another name.
const COLUMNS: Record<string, string> = { "$metadata.duration": "durationMs", "$metadata.traceDuration": "traceDurationMs", "$span.method": "spanMethod" };
const COMPARATORS = { eq: "=", gt: ">", gte: ">=", lt: "<", lte: "<=" } as const;

const quote = (text: string) => `'${text.replaceAll("'", "''")}'`;

// How a field reads in SQL, and a name for it in the result.
function field(key: string, type: ValueType = "string"): { sql: string; name: string; numeric: boolean } {
  const column = COLUMNS[key] ?? /^(?:\$metadata\.|\$span\.|(?=dataset$))(\w+)$/.exec(key)?.[1];
  if (column) return { sql: column, name: column, numeric: column === "statusCode" || column.endsWith("Ms") };
  const numeric = type === "number";
  return { sql: `${numeric ? "attr_num" : "attr"}(${quote(key)})`, name: key.replace(/\W+/g, "_").replace(/^_|_$/g, ""), numeric };
}

function filterSql(filter: Filter): string {
  const { sql, numeric } = field(filter.key, filter.type);
  if (filter.operation === "exists") return `${sql} IS NOT NULL`;
  if (filter.operation === "is_null") return `${sql} IS NULL`;
  const value = String(filterValue(filter) ?? "");
  const literal = (text: string) => (numeric ? String(Number(text)) : quote(text));
  switch (filter.operation) {
    case "in":
      return `${sql} IN (${value
        .split(",")
        .map((entry) => literal(entry.trim()))
        .join(", ")})`;
    case "includes":
      return `strpos(${sql}, ${quote(value)}) > 0`;
    case "starts_with":
    case "ends_with":
      return `${filter.operation}(${sql}, ${quote(value)})`;
    case "eq":
    case "gt":
    case "gte":
    case "lt":
    case "lte":
      return `${sql} ${COMPARATORS[filter.operation]} ${literal(value)}`;
    default:
      throw new Error(`No suggested query filters by ${filter.operation}`);
  }
}

// An event that a sampling rule kept stands for `sampleInterval` events, so counts, sums and averages are weighted by it.
const COUNT = "SUM(sampleInterval)";

function calculationSql({ operator, key, keyType }: Calculation): { sql: string; name: string } {
  if (!key) return { sql: COUNT, name: "count" };
  const { sql: value, name } = field(key, keyType ?? (operator === "uniq" ? "string" : "number"));
  // durationMs → p95_ms; an attribute keeps its name, p95_http_response_body_size.
  const named = (prefix: string) => `${prefix}_${name === "durationMs" ? "ms" : name}`;
  const quantile = QUANTILES[operator];
  if (quantile !== undefined) return { sql: `approx_percentile_cont(${value}, ${quantile})`, name: named(operator) };
  switch (operator) {
    case "uniq":
      return { sql: `approx_distinct(${value})`, name: named("distinct") };
    case "sum":
      return { sql: `SUM(${value} * sampleInterval)`, name: named("sum") };
    case "avg":
      return { sql: `SUM(${value} * sampleInterval) / SUM(CASE WHEN ${value} IS NOT NULL THEN sampleInterval END)`, name: named("avg") };
    case "min":
    case "max":
      return { sql: `${operator.toUpperCase()}(${value})`, name: named(operator) };
    default:
      throw new Error(`No suggested query calculates ${operator}`);
  }
}

// A heatmap has no table of its own: its spread at each moment is what the percentiles say.
const spread = (calculation: Calculation): Calculation[] =>
  calculation.operator === "heatmap" ? [{ operator: "count" }, ...(["median", "p95", "p99", "max"] as const).map((operator) => ({ ...calculation, operator }))] : [calculation];

function intervalText(ms: number): string {
  const units = [
    ["day", 86_400_000],
    ["hour", 3_600_000],
    ["minute", 60_000],
    ["second", 1_000],
  ] as const;
  const [unit, size] = units.find(([, width]) => ms % width === 0) ?? units[3];
  const count = Math.max(1, Math.round(ms / size));
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

function select(columns: Array<{ sql: string; name: string }>, conditions: string[], rest: string[]): string {
  const list = columns.map(({ sql, name }) => (sql === name ? sql : `${sql} AS ${name}`)).join(",\n  ");
  return [`SELECT\n  ${list}`, "FROM events", ...(conditions.length ? [`WHERE ${conditions.join("\n  AND ")}`] : []), ...rest].join("\n");
}

export function explorerSql(query: ExplorerQuery): string {
  const conditions = query.filters.map(filterSql);
  if (query.view === "traces") {
    const columns = [
      { sql: "traceId", name: "traceId" },
      { sql: "MAX(CASE WHEN parentSpanId IS NULL OR parentSpanId = '' THEN spanName END)", name: "root_span" },
      { sql: "COUNT(DISTINCT service)", name: "services" },
      { sql: "SUM(CASE WHEN type = 'span' THEN 1 ELSE 0 END)", name: "spans" },
      { sql: "SUM(CASE WHEN isError THEN 1 ELSE 0 END)", name: "errors" },
      { sql: "MIN(coalesce(startTime, timestamp))", name: "started" },
      { sql: "MAX(coalesce(endTime, timestamp))", name: "ended" },
    ];
    return select(columns, ["traceId IS NOT NULL", ...conditions], ["GROUP BY traceId", "ORDER BY MAX(timestamp) DESC", "LIMIT 50"]);
  }
  if (query.view === "patterns") {
    const pattern = "coalesce(messageTemplate, errorTemplate)";
    const columns = [
      { sql: pattern, name: "pattern" },
      { sql: "service", name: "service" },
      { sql: COUNT, name: "count" },
    ];
    return select(columns, [`${pattern} IS NOT NULL`, ...conditions], ["GROUP BY 1, 2", "ORDER BY count DESC", "LIMIT 20"]);
  }

  const { from, to } = resolveTimeframe(query.range, 0);
  const time = { sql: `date_bin(INTERVAL '${intervalText(bucketWidthFor(to - from, query.bucketMs))}', timestamp)`, name: "time" };
  const groups = [...(query.limit ? [] : [time]), ...query.groupBys.map(({ value, type }) => field(value, type))];
  const calculations = query.calculations.flatMap(spread).map((calculation) => ({ label: calculation, ...calculationSql(calculation) }));
  const ordered = calculations.find(({ label }) => (label.key ? `${label.operator}(${label.key})` : label.operator) === query.orderBy?.value) ?? calculations[0];
  const order = `${ordered?.name} ${query.orderBy?.order === "asc" ? "ASC" : "DESC"}`;
  return select([...groups, ...calculations], conditions, [
    // By position: an attribute can be named like a column, and GROUP BY would read the column.
    `GROUP BY ${groups.map((_, index) => index + 1).join(", ")}`,
    `ORDER BY ${query.limit ? order : query.groupBys.length ? `time DESC, ${order}` : "time DESC"}`,
    ...(query.limit ? [`LIMIT ${query.limit}`] : []),
  ]);
}
