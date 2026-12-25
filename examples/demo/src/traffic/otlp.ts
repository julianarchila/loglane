// Builds traces, logs and metrics, and writes them as OTLP JSON.

export type Value = string | number | boolean | string[];
export type Attributes = Record<string, Value | undefined>;
export type Kind = "internal" | "server" | "client" | "producer" | "consumer";
export type Level = "debug" | "info" | "warn" | "error";

const KINDS: Record<Kind, number> = { internal: 1, server: 2, client: 3, producer: 4, consumer: 5 };
const LEVELS: Record<Level, number> = { debug: 5, info: 9, warn: 13, error: 17 };

export interface Failure {
  type: string;
  message: string;
  stack?: string;
}

export interface Span {
  id: string;
  parent?: string;
  service: string;
  scope: string;
  name: string;
  kind: Kind;
  start: number;
  end: number;
  attributes: Attributes;
  failure?: Failure;
  /** Failed, with no exception to show for it. */
  failed?: boolean;
}

export interface Log {
  service: string;
  at: number;
  level: Level;
  message: string;
  attributes?: Attributes;
  traceId?: string;
  spanId?: string;
}

export type Metric = { service: string; name: string; unit: string; at: number; attributes?: Attributes } & (
  | { type: "gauge"; value: number }
  | { type: "counter"; value: number; since: number }
  | { type: "histogram"; bounds: number[]; counts: number[]; sum: number; min: number; max: number; since: number }
);

export type ResourceOf = (service: string, at: number) => Attributes;

export class Random {
  constructor(private state: number) {}
  next(): number {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  }
  chance(probability: number): boolean {
    return this.next() < probability;
  }
  int(min: number, max: number): number {
    return Math.floor(min + this.next() * (max - min + 1));
  }
  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length)] as T;
  }
  weighted<T>(items: ReadonlyArray<readonly [T, number]>): T {
    let left = this.next() * items.reduce((sum, [, weight]) => sum + weight, 0);
    for (const [item, weight] of items) {
      left -= weight;
      if (left <= 0) return item;
    }
    return (items[0] as readonly [T, number])[0];
  }
  /** A duration around `median`, with the long tail real ones have. */
  around(median: number, spread = 0.45): number {
    const normal = Math.sqrt(-2 * Math.log(1 - this.next())) * Math.cos(2 * Math.PI * this.next());
    return Math.max(0.2, median * Math.exp(spread * normal));
  }
  hex(length: number): string {
    let out = "";
    while (out.length < length) out += Math.floor(this.next() * 16).toString(16);
    return out;
  }
}

// Ids are never repeated, whatever the seed: the same minute can be made twice.
export function newId(bytes: 8 | 16): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Everything one request caused, in every service it touched. */
export class Trace {
  readonly id = newId(16);
  readonly spans: Span[] = [];
  readonly logs: Log[] = [];

  open(span: Omit<Span, "id" | "end" | "scope"> & { scope?: string }): Span {
    const opened: Span = { scope: "@opentelemetry/instrumentation-http", ...span, id: newId(8), end: span.start };
    this.spans.push(opened);
    return opened;
  }
  /** An exception already on a span is logged as a warning: as an error it would open a second issue. */
  log(span: Span, at: number, level: Level, message: string, attributes?: Attributes) {
    this.logs.push({ service: span.service, at, level, message, attributes, traceId: this.id, spanId: span.id });
  }
}

export interface Batch {
  traces: Trace[];
  logs: Log[];
  metrics: Metric[];
}

const nano = (ms: number) => String(BigInt(Math.round(ms * 1000)) * 1000n);

function anyValue(value: Value): unknown {
  if (Array.isArray(value)) return { arrayValue: { values: value.map(anyValue) } };
  if (typeof value === "number") return Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value };
  return typeof value === "boolean" ? { boolValue: value } : { stringValue: value };
}
const attributesOf = (attributes: Attributes = {}) => Object.entries(attributes).flatMap(([key, value]) => (value === undefined ? [] : [{ key, value: anyValue(value) }]));

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

/** Items of one service and version share a resource. */
function byResource<T extends { service: string }>(items: readonly T[], at: (item: T) => number, resourceOf: ResourceOf) {
  return [...groupBy(items, (item) => JSON.stringify(resourceOf(item.service, at(item))))].map(([resource, own]) => ({
    resource: { attributes: attributesOf(JSON.parse(resource) as Attributes) },
    own,
  }));
}

function spanJson(traceId: string, span: Span) {
  const { failure } = span;
  return {
    traceId,
    spanId: span.id,
    parentSpanId: span.parent,
    name: span.name,
    kind: KINDS[span.kind],
    startTimeUnixNano: nano(span.start),
    endTimeUnixNano: nano(span.end),
    attributes: attributesOf({ ...span.attributes, "error.type": failure?.type ?? span.attributes["error.type"] }),
    status: failure ? { code: 2, message: failure.message } : span.failed ? { code: 2 } : {},
    events: failure?.stack
      ? [
          {
            name: "exception",
            timeUnixNano: nano(span.end),
            attributes: attributesOf({ "exception.type": failure.type, "exception.message": failure.message, "exception.stacktrace": failure.stack }),
          },
        ]
      : [],
  };
}

export function tracesJson(traces: readonly Trace[], resourceOf: ResourceOf) {
  const spans = traces.flatMap((trace) => trace.spans.map((span) => ({ service: span.service, traceId: trace.id, span })));
  return {
    resourceSpans: byResource(spans, ({ span }) => span.start, resourceOf).map(({ resource, own }) => ({
      resource,
      scopeSpans: [...groupBy(own, ({ span }) => span.scope)].map(([name, scoped]) => ({
        scope: { name },
        spans: scoped.map(({ traceId, span }) => spanJson(traceId, span)),
      })),
    })),
  };
}

export function logsJson(logs: readonly Log[], resourceOf: ResourceOf) {
  return {
    resourceLogs: byResource(logs, (log) => log.at, resourceOf).map(({ resource, own }) => ({
      resource,
      scopeLogs: [
        {
          scope: { name: "app" },
          logRecords: own.map((log) => ({
            timeUnixNano: nano(log.at),
            severityNumber: LEVELS[log.level],
            severityText: log.level.toUpperCase(),
            body: { stringValue: log.message },
            attributes: attributesOf(log.attributes),
            traceId: log.traceId,
            spanId: log.spanId,
          })),
        },
      ],
    })),
  };
}

function metricJson(metric: Metric) {
  const point = { attributes: attributesOf(metric.attributes), timeUnixNano: nano(metric.at) };
  const named = { name: metric.name, unit: metric.unit };
  switch (metric.type) {
    case "gauge":
      return { ...named, gauge: { dataPoints: [{ ...point, asDouble: metric.value }] } };
    case "counter":
      return { ...named, sum: { aggregationTemporality: 2, isMonotonic: true, dataPoints: [{ ...point, startTimeUnixNano: nano(metric.since), asDouble: metric.value }] } };
    case "histogram": {
      const { bounds, counts, sum, min, max } = metric;
      const count = String(counts.reduce((total, one) => total + one, 0));
      return {
        ...named,
        histogram: {
          aggregationTemporality: 1,
          dataPoints: [{ ...point, startTimeUnixNano: nano(metric.since), count, sum, min, max, explicitBounds: bounds, bucketCounts: counts.map(String) }],
        },
      };
    }
  }
}

export function metricsJson(metrics: readonly Metric[], resourceOf: ResourceOf) {
  return {
    resourceMetrics: byResource(metrics, (metric) => metric.at, resourceOf).map(({ resource, own }) => ({
      resource,
      scopeMetrics: [{ scope: { name: "app" }, metrics: own.map(metricJson) }],
    })),
  };
}
