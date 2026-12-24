import { rangeToRouteQuery } from "../dashboards";
import { resolveTimeframe, type TimeRange } from "./query";
import type { SuggestedQuery } from "./suggested-queries";

// The Explorer's SQL mode: the API's `POST /telemetry/{workspaceId}/sql`, one SELECT over a table called `events`.
// `mode=sql` opens it, `sql` holds the query that ran, and the time range is in the URL as on every other page.

export type SqlColumn = { name: string; type: string };
export interface SqlResult {
  columns: SqlColumn[];
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  limit: number;
  limitReached: boolean;
  statistics: { elapsed: number };
}

export type ExplorerMode = "builder" | "sql";

type RouteQuery = Record<string, unknown>;

export const explorerMode = (query: RouteQuery): ExplorerMode => (query.mode === "sql" ? "sql" : "builder");
export const routeSql = (query: RouteQuery): string => (typeof query.sql === "string" ? query.sql.trim() : "");

// The URL of the other mode. Each mode's query stays in the URL, so switching back finds it. A saved query belongs
// to the builder, which recognises it again by its content. SQL that was deleted from the editor (`draft`) stays deleted.
export function modeRoute(query: RouteQuery, mode: ExplorerMode, { range, draft = routeSql(query) }: { range?: TimeRange; draft?: string } = {}): RouteQuery {
  const { mode: _mode, saved: _saved, outliers: _outliers, last: _last, from: _from, to: _to, ...rest } = query;
  if (mode === "builder") {
    if (draft.trim() === "") delete rest.sql;
    return rest;
  }
  return { ...rest, mode: "sql", ...(range && rangeToRouteQuery(range)) };
}

export function buildSqlRequest(sql: string, range: TimeRange, now: number): { query: string; timeframe: { from: number; to: number } } {
  return { query: sql, timeframe: resolveTimeframe(range, now) };
}

const NUMERIC = /^(u?int|float|double|decimal)/i;
export const isNumericColumn = (column: SqlColumn): boolean => NUMERIC.test(column.type);

// A cell as text. null is told apart from an empty string by the table, which draws it dimmed.
export function sqlCell(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

// The columns people reach for first; the docs list all of them.
export const SQL_COLUMN_HINTS = [
  "timestamp",
  "service",
  "type",
  "level",
  "message",
  "error",
  "spanName",
  "durationMs",
  "statusCode",
  "route",
  "method",
  "traceId",
  "environment",
  "version",
  "attr('user.id')",
  "attr_num('cart.total')",
] as const;

export type SqlSuggestion = Omit<SuggestedQuery, "query"> & { sql: string };

// What only SQL can ask, next to the builder's suggested queries.
export const SQL_SUGGESTIONS: SqlSuggestion[] = [
  {
    id: "sql-events",
    sketch: "table",
    title: "Events and errors",
    description: "How many events each service sent, and how many of them are errors.",
    sql: `SELECT service, COUNT(*) AS events, SUM(CASE WHEN isError THEN 1 ELSE 0 END) AS errors
FROM events
GROUP BY service
ORDER BY events DESC`,
  },
  {
    id: "sql-slowest-spans",
    sketch: "ranked",
    title: "Slowest span of each service",
    description: "One row per service, with the trace to open.",
    sql: `SELECT service, spanName, durationMs, traceId
FROM events
WHERE type = 'span'
QUALIFY row_number() OVER (PARTITION BY service ORDER BY durationMs DESC) = 1
ORDER BY durationMs DESC`,
  },
  {
    id: "sql-calls",
    sketch: "table",
    title: "Which service calls which",
    description: "Joins each span to its parent and counts the calls that cross services.",
    sql: `SELECT parent.service AS caller, child.service AS callee, COUNT(*) AS calls
FROM events child
JOIN events parent ON child.traceId = parent.traceId AND child.parentSpanId = parent.spanId
WHERE child.service <> parent.service
GROUP BY parent.service, child.service
ORDER BY calls DESC`,
  },
  {
    id: "sql-failed-traces",
    sketch: "waterfall",
    title: "Traces with an error",
    description: "The traces where something failed, with the services they went through.",
    sql: `WITH failed AS (
  SELECT DISTINCT traceId FROM events WHERE isError AND traceId <> ''
)
SELECT e.traceId, COUNT(*) AS events, COUNT(DISTINCT e.service) AS services, MIN(e.timestamp) AS started
FROM events e
JOIN failed f ON f.traceId = e.traceId
GROUP BY e.traceId
ORDER BY started DESC
LIMIT 100`,
  },
];

export type SqlFileFormat = "csv" | "json";

// The whole result as a file, not only the rows on screen. JSON keeps every value as the engine sent it.
export function sqlFile(result: Pick<SqlResult, "columns" | "rows">, format: SqlFileFormat): { body: string; type: string } {
  if (format === "json") return { body: `${JSON.stringify(result.rows, null, 2)}\n`, type: "application/json" };
  const lines = [result.columns.map((column) => csvField(column.name)), ...result.rows.map((row) => result.columns.map((column) => csvField(row[column.name])))];
  return { body: `${lines.map((line) => line.join(",")).join("\r\n")}\r\n`, type: "text/csv;charset=utf-8" };
}

// An event's text can come from anyone, and a spreadsheet runs a cell that starts like a formula, so such text gets
// a leading apostrophe. Numbers keep their minus sign.
function csvField(value: unknown): string {
  const text = sqlCell(value) ?? "";
  const safe = typeof value === "string" && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}
