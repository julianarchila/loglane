import { type Args, bool, list, num, positional, str } from "../args";
import type { Command } from "../command";
import type { Context } from "../context";
import { CLIError, ExitCode } from "../errors";
import { type Column, formatDateTime, formatDuration } from "../output";
import { apiFilters, explorerQueryFromFlags, hasQueryFlags, isValueType, type QueryView, requestFromExplorer, requestFromJson } from "../query";
import { rangeFromFlags, windowOf } from "../time";
import { FILTER_OPTIONS, printQueryResult, QUERY_OPTIONS, type QueryResult, queryFlags, readJsonSource, SEARCH_OPTIONS, TIME_OPTIONS, timeFlags } from "./helpers";

const LIMIT_OPTION = { flag: "--limit <n>", description: "Rows: events or traces (max 2000, default 100), or groups (max 100)", type: "number" as const };

async function runQuery(ctx: Context, args: Args, defaults: { view?: QueryView; rangeMs?: number } = {}): Promise<void> {
  const flags = queryFlags(args);
  const file = str(args, "file");
  const now = ctx.now();
  const limit = num(args, "limit");
  const dry = bool(args, "dry");
  let request: unknown;
  if (file) {
    if (hasQueryFlags(flags)) throw new CLIError("Pass either --file or query flags, not both", ExitCode.USAGE, "Only --last/--from/--to, --limit and --dry combine with --file");
    request = requestFromJson(await readJsonSource(ctx, file), flags, now, { limit, dry });
  } else {
    const { query, view } = explorerQueryFromFlags(flags, now, defaults);
    request = requestFromExplorer(query, now, { view, limit, dry });
  }
  if (bool(args, "printRequest")) return ctx.printJson(request);
  printQueryResult(ctx, await ctx.client().post<QueryResult>(await ctx.wsPath("telemetry", "query"), request));
}

const query: Command = {
  name: "query",
  auth: "api",
  description: "Run a telemetry query from flags, or a JSON query from a file or stdin",
  options: [
    { flag: "--file <path|->", description: "JSON query: an API request (with timeframe) or a saved explorer query; - reads stdin" },
    { flag: "--view <view>", description: "events | calculations | traces | invocations | patterns (default: calculations with --calc, else events)" },
    ...QUERY_OPTIONS,
    LIMIT_OPTION,
    { flag: "--dry", description: "Validate and show the SQL plan without running it", type: "boolean" },
    { flag: "--print-request", description: "Print the API request instead of sending it", type: "boolean" },
  ],
  examples: [
    "loglane query --calc count --group-by $metadata.service --last 24h",
    'loglane query --calc "p90($metadata.duration)" --filter "$metadata.type = span" --group-by $metadata.service',
    'loglane query --filter "$metadata.statusCode >= 500" --service api --last 15m',
    "loglane query --view patterns --dataset web --last 6h",
    "loglane query --file query.json --last 7d",
    "cat query.json | loglane query --file - --json",
  ],
  execute: (ctx, args) => runQuery(ctx, args),
};

type SqlResult = { columns: Array<{ name: string; type: string }>; rows: Array<Record<string, unknown>>; rowCount: number; limit: number; limitReached: boolean };

const sql: Command = {
  name: "sql",
  auth: "api",
  description: "Run a read-only SQL query over the events table",
  positional: [{ name: "query", description: "One SELECT over events; - reads stdin" }],
  options: [{ flag: "--dataset <slug>", description: "Dataset to read (repeatable; default all)", type: "array" }, ...TIME_OPTIONS],
  examples: [
    'loglane sql "SELECT service, COUNT(*) AS n FROM events GROUP BY service ORDER BY n DESC" --last 24h',
    "loglane sql \"SELECT attr('user.id') AS user_id, MAX(durationMs) AS slowest FROM events GROUP BY 1 LIMIT 20\"",
    "cat funnel.sql | loglane sql - --last 7d --json",
  ],
  async execute(ctx, args) {
    const text = positional(args, 0, "query");
    const body = {
      query: text === "-" ? await ctx.deps.readStdin() : text,
      timeframe: windowOf(rangeFromFlags(timeFlags(args), ctx.now()), ctx.now()),
      ...(list(args, "dataset")?.length ? { datasets: list(args, "dataset") } : {}),
    };
    const result = await ctx.client().post<SqlResult>(await ctx.wsPath("telemetry", "sql"), body);
    const cell = (value: unknown) => (value !== null && typeof value === "object" ? JSON.stringify(value) : value);
    ctx.table(
      result,
      result.rows ?? [],
      (result.columns ?? []).map(({ name }) => ({ header: name, value: (row: Record<string, unknown>) => cell(row[name]), max: 80 })),
      "No rows.",
    );
    if (!ctx.json && result.limitReached) ctx.note(ctx.s.dim(`Stopped at ${result.limit} rows. Add a LIMIT, up to 10000, for more.`));
  },
};

const events: Command = {
  name: "events",
  auth: "api",
  description: "List matching events, newest first",
  options: [...FILTER_OPTIONS, ...SEARCH_OPTIONS, ...TIME_OPTIONS, LIMIT_OPTION],
  examples: [
    "loglane events --service api --level error --last 30m",
    'loglane events --filter "$metadata.path starts_with /api" --limit 500',
    "loglane events --dataset web --json",
  ],
  execute: (ctx, args) => runQuery(ctx, { ...args, flags: { ...args.flags, view: "events" } }),
};

const search: Command = {
  name: "search",
  auth: "api",
  description: "Full-text search over event messages, errors and attributes",
  positional: [{ name: "text", description: "What to look for", variadic: true }],
  options: [
    ...FILTER_OPTIONS,
    { flag: "--regex", description: "Treat the text as a regular expression", type: "boolean" },
    { flag: "--match-case", description: "Case-sensitive", type: "boolean" },
    ...TIME_OPTIONS,
    LIMIT_OPTION,
  ],
  examples: ['loglane search "connection refused" --last 6h', 'loglane search "timeout|deadline" --regex --service api', "loglane search user_42 --dataset web --json"],
  async execute(ctx, args) {
    const text = args.positional.join(" ").trim();
    if (!text) throw new CLIError("Missing argument <text>", ExitCode.USAGE);
    await runQuery(ctx, { ...args, flags: { ...args.flags, view: "events", search: text } });
  },
};

const tracesList: Command = {
  name: "traces list",
  auth: "api",
  description: "List matching traces: root span, services, span count, errors, duration",
  options: [...FILTER_OPTIONS, ...SEARCH_OPTIONS, ...TIME_OPTIONS, LIMIT_OPTION],
  examples: ["loglane traces list --service checkout --last 1h", 'loglane traces list --filter "$metadata.traceDuration > 2000"'],
  execute: (ctx, args) => runQuery(ctx, { ...args, flags: { ...args.flags, view: "traces" } }),
};

type Span = { $metadata: Record<string, unknown>; timestamp: number; dataset: string; source: Record<string, unknown> };

/** Orders a trace's events parent-first, each with its depth, for an indented tree. */
export function spanTree(spans: Span[]): Array<{ span: Span; depth: number }> {
  const start = (span: Span) => Number(span.$metadata.startTime ?? span.timestamp);
  const byId = new Map<string, Span>();
  for (const span of spans) if (span.$metadata.type === "span" && typeof span.$metadata.spanId === "string") byId.set(span.$metadata.spanId, span);
  const children = new Map<string, Span[]>();
  const roots: Span[] = [];
  for (const span of spans) {
    const parent = span.$metadata.parentSpanId;
    const own = span.$metadata.spanId;
    // Logs carry the span they were written in: they hang under it.
    const anchor = typeof own === "string" && byId.get(own) !== span ? own : typeof parent === "string" ? parent : undefined;
    if (anchor && byId.has(anchor)) children.set(anchor, [...(children.get(anchor) ?? []), span]);
    else roots.push(span);
  }
  const out: Array<{ span: Span; depth: number }> = [];
  const seen = new Set<Span>();
  const walk = (span: Span, depth: number) => {
    if (seen.has(span)) return;
    seen.add(span);
    out.push({ span, depth });
    const id = span.$metadata.spanId;
    const kids = typeof id === "string" && byId.get(id) === span ? (children.get(id) ?? []) : [];
    for (const kid of kids.sort((a, b) => start(a) - start(b))) walk(kid, depth + 1);
  };
  for (const root of roots.sort((a, b) => start(a) - start(b))) walk(root, 0);
  // Spans whose parents form a loop hang under no root.
  for (const span of spans) walk(span, 0);
  return out;
}

const tracesGet: Command = {
  name: "traces get",
  auth: "api",
  description: "Show one trace as a span tree, with its logs",
  positional: [{ name: "traceId", description: "The trace id" }],
  options: [
    ...TIME_OPTIONS.map((o) => (o.flag.startsWith("--last") ? { ...o, description: "How far back to look (default 24h)" } : o)),
    { flag: "--dataset <slug>", description: "Dataset (repeatable)", type: "array" },
  ],
  examples: ["loglane traces get 4bf92f3577b34da6a3ce929d0e0e4736", "loglane traces get 4bf92f35… --last 7d --json"],
  async execute(ctx, args) {
    const traceId = positional(args, 0, "traceId");
    const now = ctx.now();
    const { query } = explorerQueryFromFlags({ ...queryFlags(args), traceId }, now, { view: "events", rangeMs: 86_400_000 });
    const request = requestFromExplorer(query, now, { view: "events", limit: 2000 });
    const result = await ctx.client().post<QueryResult>(await ctx.wsPath("telemetry", "query"), request);
    const spans = (result.events?.events ?? []) as Span[];
    if (ctx.json) return ctx.printJson({ traceId, events: spans, count: spans.length, hasMore: result.events?.hasMore ?? false });
    if (!spans.length) throw new CLIError(`No events for trace ${traceId} in that window`, ExitCode.GENERAL, "Widen it with --last 7d");
    const traceStart = Math.min(...spans.map((s) => Number(s.$metadata.startTime ?? s.timestamp)));
    const rows = spanTree(spans);
    const columns: Array<Column<{ span: Span; depth: number }>> = [
      { header: "Offset", value: (r) => `+${formatDuration(Number(r.span.$metadata.startTime ?? r.span.timestamp) - traceStart)}`, align: "right" },
      { header: "Duration", value: (r) => (r.span.$metadata.duration !== undefined ? formatDuration(Number(r.span.$metadata.duration)) : ""), align: "right" },
      { header: "Service", value: (r) => r.span.$metadata.service, max: 20 },
      {
        header: "Span",
        value: (r) => {
          const m = r.span.$metadata;
          const isSpan = m.type === "span";
          const label = isSpan ? (m.spanName ?? m.transactionName) : `${m.level ?? m.type ?? "log"}: ${m.message ?? m.error ?? ""}`;
          return `${isSpan ? "" : "· "}${label ?? ""}${m.error && isSpan ? "  ✗" : ""}`;
        },
        max: 110,
        indent: (r) => r.depth * 2,
      },
    ];
    ctx.table(spans, rows, columns, "");
    ctx.note(ctx.s.dim(`${spans.length} events · started ${formatDateTime(traceStart)}${result.events?.hasMore ? " · truncated at 2000" : ""}`));
  },
};

type KeyItem = { key: string; type: string; lastSeenAt: number };
const keys: Command = {
  name: "keys",
  auth: "api",
  description: "List the fields seen on events in a window, with their types",
  options: [
    { flag: "--search <text>", description: "Only keys containing this text" },
    { flag: "--dataset <slug>", description: "Dataset (repeatable)", type: "array" },
    ...TIME_OPTIONS,
    { flag: "--limit <n>", description: "Max keys (default 200, max 1000)", type: "number" },
  ],
  examples: ["loglane keys --last 24h", "loglane keys --search http --dataset web"],
  async execute(ctx, args) {
    const window = windowOf(rangeFromFlags(timeFlags(args), ctx.now()), ctx.now());
    const datasets = queryFlags(args).datasets;
    const search = str(args, "search");
    const body = { timeframe: window, limit: num(args, "limit") ?? 200, ...(datasets?.length ? { datasets } : {}), ...(search ? { keyNeedle: { value: search } } : {}) };
    const items = await ctx.client().post<KeyItem[]>(await ctx.wsPath("telemetry", "keys"), body);
    ctx.table(
      items,
      items,
      [
        { header: "Key", value: (k) => k.key, max: 80 },
        { header: "Type", value: (k) => k.type },
        { header: "Last seen", key: "lastSeenAt", value: (k) => k.lastSeenAt },
      ],
      "No keys in that window.",
    );
  },
};

type ValueItem = { key: string; type: string; value: unknown; dataset: string; count: number };
const values: Command = {
  name: "values",
  auth: "api",
  description: "List the most frequent values of a field, with counts",
  positional: [{ name: "key", description: "Field, e.g. $metadata.service or http.route" }],
  options: [
    { flag: "--type <type>", description: "string | number | boolean (default string)" },
    { flag: "--search <text>", description: "Only values containing this text" },
    ...FILTER_OPTIONS.filter((o) => !o.flag.startsWith("--service") && !o.flag.startsWith("--level")),
    ...TIME_OPTIONS,
    { flag: "--limit <n>", description: "Max values (default 100, max 1000)", type: "number" },
  ],
  examples: ["loglane values $metadata.service --last 24h", "loglane values $metadata.statusCode --type number", "loglane values dataset"],
  async execute(ctx, args) {
    const key = positional(args, 0, "key");
    const type = str(args, "type") ?? "string";
    if (!isValueType(type)) throw new CLIError(`Invalid --type: "${type}"`, ExitCode.USAGE, "Use string, number or boolean");
    const now = ctx.now();
    const { query } = explorerQueryFromFlags(queryFlags(args), now, { view: "events" });
    const search = str(args, "search");
    const body = {
      timeframe: windowOf(query.range, now),
      key,
      type,
      limit: num(args, "limit") ?? 100,
      ...(query.datasets.length && key !== "dataset" ? { datasets: query.datasets } : {}),
      ...(search ? { needle: { value: search } } : {}),
      ...(query.filters.length ? { filters: apiFilters(query.filters) } : {}),
    };
    const items = await ctx.client().post<ValueItem[]>(await ctx.wsPath("telemetry", "values"), body);
    ctx.table(
      items,
      items,
      [
        { header: "Count", value: (v) => v.count, align: "right" },
        { header: "Value", value: (v) => v.value, max: 100 },
        { header: "Dataset", value: (v) => v.dataset },
      ],
      "No values in that window.",
    );
  },
};

export const telemetryCommands: Command[] = [query, sql, events, search, tracesList, tracesGet, keys, values];
