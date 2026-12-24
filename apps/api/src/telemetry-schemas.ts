import { z } from "@hono/zod-openapi";
import { DEFAULT_SQL_LIMIT, MAX_SQL_CHARS, MAX_SQL_LIMIT } from "./engine/user-sql";
import { CALCULATION_OPERATORS, COMPARISON_OPERATIONS, FILTER_OPERATIONS, VALUE_TYPES, VIEWS } from "@loglane/telemetry/query";

const zValueType = z.enum(VALUE_TYPES);
const zScalar = z.union([z.string(), z.number(), z.boolean()]);
const zKey = z.string().min(1).max(256).openapi({ description: "A `$metadata.<name>` field, `dataset`, or a customer attribute key", example: "$metadata.service" });

export const zTimeframe = z
  .object({
    from: z.number().int().openapi({ description: "Window start, unix milliseconds", example: 1764700000000 }),
    to: z.number().int().openapi({ description: "Window end, unix milliseconds, at most 90 days after `from`", example: 1764703600000 }),
  })
  .openapi({ description: "The time window, at most 90 days" });

const zFilterLeaf = z.object({
  kind: z.literal("filter").optional(),
  key: zKey,
  operation: z.enum(FILTER_OPERATIONS),
  type: zValueType,
  value: zScalar.optional().openapi({ description: "Comparison value; a comma-separated string for `in` and `not_in`" }),
});

const zGroup = <T extends z.ZodTypeAny>(item: T) =>
  z.object({
    kind: z.literal("group"),
    filterCombination: z.enum(["and", "or"]),
    filters: z.array(item).max(50),
  });

// Filter groups nest at most four levels; spelling the levels out keeps the schema convertible to OpenAPI.
const zGroup1 = zGroup(zFilterLeaf);
const zGroup2 = zGroup(z.union([zGroup1, zFilterLeaf]));
const zGroup3 = zGroup(z.union([zGroup2, zFilterLeaf]));
const zGroup4 = zGroup(z.union([zGroup3, zFilterLeaf]));
export const zFilters = z.array(z.union([zGroup4, zFilterLeaf])).max(50);

export const zNeedle = z.object({
  value: z.string().min(1).max(1024),
  isRegex: z.boolean().optional(),
  matchCase: z.boolean().optional(),
});

const zDatasets = z.array(z.string().min(1).max(256)).max(50).openapi({ description: "Datasets to read; empty or absent reads all" });

const zQueryParameters = z.object({
  datasets: zDatasets.optional(),
  filters: zFilters.optional(),
  filterCombination: z.enum(["and", "or"]).optional(),
  calculations: z
    .array(
      z.object({
        operator: z.enum(CALCULATION_OPERATORS),
        key: zKey.optional(),
        keyType: zValueType.optional(),
        alias: z.string().min(1).max(128).optional(),
      }),
    )
    .max(10)
    .optional(),
  groupBys: z
    .array(z.object({ type: zValueType, value: zKey }))
    .max(5)
    .optional(),
  havings: z
    .array(z.object({ key: z.string().min(1).max(256), operation: z.enum(COMPARISON_OPERATIONS), value: z.number() }))
    .max(10)
    .optional(),
  orderBy: z.object({ value: z.string().min(1).max(256), order: z.enum(["asc", "desc"]).optional() }).optional(),
  needle: zNeedle.optional(),
  limit: z.number().int().min(1).max(100).optional().openapi({ description: "Group rows, at most 100" }),
});

export const QueryBodySchema = z.object({
  timeframe: zTimeframe,
  view: z.enum(VIEWS).openapi({
    description:
      "events: matching events; calculations: aggregates and their series; traces: trace summaries; invocations: events grouped by request; patterns: the most frequent event messages and errors, logs and spans alike, with values masked",
  }),
  parameters: zQueryParameters.optional(),
  granularity: z.number().int().min(1).max(500).optional().openapi({ description: "Number of series buckets; absent picks one from the window" }),
  bucketMs: z
    .number()
    .int()
    .min(1000)
    .max(86_400_000)
    .optional()
    .openapi({ description: "Width of each series bucket in milliseconds, clock-aligned; wins over granularity, and widens when the window would need more than 500 buckets" }),
  limit: z.number().int().min(1).max(2000).optional().openapi({ description: "Event or trace rows, at most 2000, default 100" }),
  offset: z.string().min(1).max(512).optional().openapi({ description: "Cursor from the previous page: an event `$metadata.id` or a trace id" }),
  offsetDirection: z.enum(["next", "prev"]).optional(),
  dry: z.boolean().optional().openapi({ description: "Validate and return the SQL plan without running it" }),
});

export const OutliersBodySchema = z.object({
  timeframe: zTimeframe,
  datasets: zDatasets.optional(),
  filters: zFilters.optional(),
  filterCombination: z.enum(["and", "or"]).optional(),
  needle: zNeedle.optional(),
  selection: z
    .object({
      from: z.number(),
      to: z.number(),
      key: zKey.optional(),
      min: z.number().optional(),
      max: z.number().optional(),
    })
    .openapi({ description: "The events to explain: a time span, optionally narrowed to a value range of a numeric key (a box on a heatmap)" }),
});

const zOutlierValue = z.object({ value: z.string(), selection: z.number(), baseline: z.number(), selectionShare: z.number(), baselineShare: z.number() });
const zPatternFilter = z.object({ key: z.string(), type: z.literal("string"), operation: z.enum(["eq", "regex"]), value: z.string() });

export const PatternTokensBodySchema = z.object({
  timeframe: zTimeframe,
  datasets: zDatasets.optional(),
  filters: zFilters.optional(),
  filterCombination: z.enum(["and", "or"]).optional(),
  needle: zNeedle.optional(),
  pattern: z.string().min(1).max(1024).openapi({ description: "A pattern from the patterns view, as it was returned" }),
  field: z.enum(["messageTemplate", "errorTemplate"]).openapi({ description: "The pattern's field, from the patterns view" }),
});

export const PatternTokensResultSchema = z.object({
  sampled: z.number().openapi({ description: "Events of the pattern read, newest first" }),
  matched: z.number().openapi({ description: "Of those, the events whose message lined up with the pattern" }),
  tokens: z.array(
    z.object({
      position: z.number().openapi({ description: "The placeholder's place in the pattern, from 1" }),
      placeholder: z.string().openapi({ description: "The placeholder, such as <n>, <uuid> or <*>" }),
      word: z.number().openapi({ description: "The index of the pattern's word that holds it" }),
      distinct: z.number().openapi({ description: "Distinct values seen in the sample" }),
      values: z.array(
        z.object({
          value: z.string(),
          count: z.number(),
          ratio: z.number().openapi({ description: "Share of the matched events" }),
          p90DurationMs: z.number().nullable(),
          filter: zPatternFilter.openapi({ description: "Finds the pattern's events where this placeholder held this value" }),
        }),
      ),
    }),
  ),
});

export const OutliersResultSchema = z.object({
  selection: z.object({ count: z.number(), sampled: z.number() }),
  baseline: z.object({ count: z.number(), sampled: z.number() }),
  dimensions: z.array(z.object({ key: z.string(), type: zValueType, score: z.number(), binned: z.boolean(), values: z.array(zOutlierValue) })),
  statistics: z.object({ elapsed: z.number(), rows_read: z.number(), bytes_read: z.number(), abr_level: z.number(), engine: z.enum(["lake", "fast-path"]) }),
});

export const KeysBodySchema = z.object({
  timeframe: zTimeframe,
  datasets: zDatasets.optional(),
  filters: zFilters.optional(),
  keyNeedle: zNeedle.optional(),
  limit: z.number().int().min(1).max(1000).optional(),
});

export const ValuesBodySchema = z.object({
  timeframe: zTimeframe,
  key: zKey,
  type: zValueType,
  datasets: zDatasets.optional(),
  filters: zFilters.optional(),
  needle: zNeedle.optional(),
  limit: z.number().int().min(1).max(1000).optional(),
});

const zGroupValue = z.object({ key: z.string(), value: zScalar });
const zAggregate = z.object({ value: z.number(), count: z.number(), interval: z.number(), sampleInterval: z.number(), groups: z.array(zGroupValue) });
const zSeriesPoint = z.object({ time: z.string().openapi({ description: "Bucket start, ISO-8601 UTC" }), data: z.array(zAggregate) });

export const zTelemetryEvent = z.object({
  $metadata: z.object({
    id: z.string(),
    type: z.string().optional(),
    service: z.string().optional(),
    level: z.string().optional(),
    message: z.string().optional(),
    error: z.string().optional(),
    messageTemplate: z.string().optional(),
    errorTemplate: z.string().optional(),
    fingerprint: z.string().optional(),
    issueId: z.string().optional(),
    traceId: z.string().optional(),
    spanId: z.string().optional(),
    parentSpanId: z.string().optional(),
    spanName: z.string().optional(),
    transactionName: z.string().optional(),
    requestId: z.string().optional(),
    url: z.string().optional(),
    path: z.string().optional(),
    method: z.string().optional(),
    metricName: z.string().optional(),
    environment: z.string().optional(),
    version: z.string().optional(),
    isError: z.boolean().optional(),
    statusCode: z.number().optional(),
    duration: z.number().optional(),
    traceDuration: z.number().optional(),
    startTime: z.number().optional(),
    endTime: z.number().optional(),
    truncated: z.boolean().optional(),
  }),
  dataset: z.string(),
  timestamp: z.number(),
  source: z.record(z.string(), zScalar),
});

export const QueryResultSchema = z.object({
  run: z.object({
    id: z.string(),
    view: z.enum(VIEWS),
    granularity: z.number(),
    timeframe: zTimeframe,
    status: z.literal("COMPLETED"),
    dry: z.boolean(),
    sql: z.array(z.string()).optional(),
  }),
  statistics: z.object({
    elapsed: z.number(),
    rows_read: z.number(),
    bytes_read: z.number(),
    abr_level: z.number(),
    engine: z.enum(["lake", "fast-path"]),
  }),
  events: z
    .object({
      events: z.array(zTelemetryEvent),
      count: z.number(),
      hasMore: z.boolean().openapi({ description: "Whether more events match beyond this page, in the paging direction." }),
      fields: z.array(z.object({ key: z.string(), type: zValueType })),
      series: z.array(zSeriesPoint),
    })
    .optional(),
  calculations: z
    .array(
      z.object({
        alias: z.string(),
        calculation: z.string(),
        aggregates: z.array(zAggregate),
        series: z.array(zSeriesPoint),
        heatmap: z
          .object({
            min: z.number(),
            max: z.number(),
            bins: z.number(),
            startMs: z.number(),
            grainMs: z.number(),
            buckets: z.number(),
            count: z.number(),
            cells: z.array(z.object({ bucketMs: z.number(), bin: z.number(), count: z.number() })),
          })
          .optional()
          .openapi({ description: "For a heatmap calculation: event counts per time bucket and value bin" }),
        summary: z
          .array(z.object({ alias: z.string(), calculation: z.string(), aggregates: z.array(zAggregate) }))
          .optional()
          .openapi({ description: "For a heatmap calculation: the count, median, p95, p99 and max of its key, one total per group" }),
      }),
    )
    .optional(),
  traces: z
    .array(
      z.object({
        traceId: z.string(),
        rootSpanName: z.string(),
        rootTransactionName: z.string(),
        service: z.array(z.string()),
        spans: z.number(),
        errors: z.array(z.string()),
        traceStartMs: z.number(),
        traceEndMs: z.number(),
        traceDurationMs: z.number(),
      }),
    )
    .optional(),
  invocations: z.record(z.string(), z.array(zTelemetryEvent)).optional(),
  patterns: z
    .array(
      z.object({
        pattern: z.string(),
        field: z.enum(["messageTemplate", "errorTemplate"]),
        templates: z.array(z.string()).describe("The message or error templates the pattern merges."),
        filter: z
          .object({ key: z.string(), type: z.literal("string"), operation: z.enum(["eq", "regex"]), value: z.string() })
          .describe("A filter that finds the pattern's events: add it to a query's filters."),
        service: z.string(),
        count: z.number(),
        series: z.array(zSeriesPoint),
      }),
    )
    .optional(),
});

export const KeyItemSchema = z.object({ key: z.string(), type: zValueType, lastSeenAt: z.number() });
export const ValueItemSchema = z.object({ key: z.string(), type: zValueType, value: zScalar, dataset: z.string(), count: z.number() });

export const SqlBodySchema = z.object({
  query: z
    .string()
    .min(1)
    .max(MAX_SQL_CHARS)
    .openapi({
      description: `One SELECT over \`events\`. Without a LIMIT it returns ${DEFAULT_SQL_LIMIT} rows; the most is ${MAX_SQL_LIMIT}`,
      example: "SELECT service, COUNT(*) AS n FROM events WHERE level = 'error' GROUP BY service ORDER BY n DESC",
    }),
  timeframe: zTimeframe,
  datasets: zDatasets.optional(),
});
export const SqlResultSchema = z.object({
  columns: z.array(z.object({ name: z.string(), type: z.string() })),
  rows: z.array(z.record(z.string(), z.unknown())).openapi({ description: "One object per row, by column name. Give two columns of the same name an alias each" }),
  rowCount: z.number(),
  limit: z.number().openapi({ description: "The LIMIT that applied" }),
  limitReached: z.boolean().openapi({ description: "The result has as many rows as the limit, so there may be more" }),
  statistics: z.object({ elapsed: z.number().openapi({ description: "Milliseconds" }) }),
});
