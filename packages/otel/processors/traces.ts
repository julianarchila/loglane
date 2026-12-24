import { opentelemetry } from "../generated/compiled";
import IResourceSpans = opentelemetry.proto.trace.v1.IResourceSpans;
import ISpan = opentelemetry.proto.trace.v1.ISpan;
import { type Entry, getTransactionMetadata, obfuscateBlockedField } from "@loglane/telemetry";
import { attributeOtel } from "./attribution";
import { attributesToObject, mergeAttributes, parseId, type Rejected, scopeAttributes, type UnixNano, unixNanoToBigInt, unixNanoToMs } from "./shared";
import type { IngestDataset } from "@loglane/telemetry/models";
import { isAiContentKey } from "@loglane/telemetry/ai/span";
import { flatten } from "flat";
import { findMessageField, getTracingMetadata } from "@loglane/telemetry/operations/entry";
import { exceedsSize, sortableId } from "@loglane/core";

export async function spansToEntries(dataset: IngestDataset, resourseSpans?: IResourceSpans[] | null, rejected: Rejected = { count: 0 }): Promise<Entry[]> {
  if (!resourseSpans) return [];
  const entries: Entry[] = [];

  for (const spans of resourseSpans) {
    if (!spans.scopeSpans) continue;
    for (const scopeSpans of spans.scopeSpans) {
      if (!scopeSpans.spans) continue;
      const inherited = mergeAttributes(scopeAttributes(scopeSpans.scope), spans.resource?.attributes);
      for (const span of scopeSpans.spans) {
        if (shouldDrop(span)) {
          rejected.count++;
          continue;
        }
        // The span's own attributes come last, so they win over the resource's.
        span.attributes = mergeAttributes(inherited, span.attributes);
        entries.push(...spanToEntries(span, dataset));
      }
    }
  }

  return entries;
}

function spanToEntries(span: ISpan, dataset: IngestDataset): Entry[] {
  const attributes = attributesToObject(span.attributes);
  // Prompts and replies sent as lists stay one attribute each, not one per word of theirs.
  for (const [key, value] of Object.entries(attributes)) if (typeof value === "object" && isAiContentKey(key)) attributes[key] = JSON.stringify(value);
  const timings = parseTimings(span);

  const source = obfuscateBlockedField(
    flatten({
      ...attributes,
      traceId: parseId(span.traceId),
      spanId: parseId(span.spanId),
      parentSpanId: parseId(span.parentSpanId),
      name: span.name,
      startTime: timings.startTime,
      endTime: timings.endTime,
      durationMs: timings.duration,
      "status.code": statusCodeName(span),
      kind: spanKindName(span),
      "status.message": span.status?.message || undefined,
    }) as { [k: string]: string | number | boolean },
    dataset.settings?.scrub !== false,
  );

  const attribution = attributeOtel(attributes);
  const service = attribution.service;
  const entrypoint: string = attribution.entrypoint || String((source.nest && (source["service.name"] || source["http.method"])) || "");
  const requestId = attribution.requestId;

  const tracingMetadata = getTracingMetadata(source);

  const _awsService = attributes["aws.ecs.task.family"] ? "AWS::ECS::Service" : "";

  const eventEntries: Entry[] = spanEventsToEntries(span, entrypoint || span.name || "", dataset, service);
  span.events = undefined;

  const type = "span";
  const ep = entrypoint || span.name;
  const { _transactionName, _transactionJSON } = getTransactionMetadata({
    source,
    dataset,
    entrypoint: ep || "",
    type,
    service,
  });

  const insertId = sortableId("ascending", timings.startTime);

  const httpStatus = httpStatusOf(source);
  const error = tryFindSpanError(source, eventEntries) ?? spanStatusError(span, httpStatus);
  const message = buildSpanMessage(span, httpStatus, !!error, source);
  const parentSpanId = parseId(span.parentSpanId);
  return [
    {
      _dataset: dataset.slug,
      _entrypoint: ep || "",
      _timestamp: timings.startTime,
      _source: source,
      _insertId: insertId,
      _traceId: parseId(span.traceId),
      _spanId: parseId(span.spanId),
      _startTimeMs: timings.startTime,
      _endTimeMs: timings.endTime,
      _durationMs: timings.duration,
      _parentSpanId: parentSpanId,
      _traceDurationMs: parentSpanId ? undefined : timings.duration,
      _error: error,
      _logLevel: error ? "error" : "info",
      _requestId: tracingMetadata._requestId || requestId,
      _links: span.links?.map((link) => ({
        traceId: parseId(link.traceId),
        spanId: parseId(link.spanId),
      })),
      _service: service,
      _provider: attribution.provider,
      _account: attribution.account,
      _region: attribution.region,
      _transactionName,
      _transactionJSON,
      _type: type,
      _url: source["http.url"] as string | undefined,
      _statusCode: httpStatus,
      _spanName: span.name || (source.name as string | undefined),
      _message: message,
    },
    ...eventEntries,
  ];
}

function spanEventsToEntries(span: ISpan, entrypoint: string, dataset: IngestDataset, service?: string): Entry[] {
  if (!span.events) return [];

  return span.events.map((event) => {
    const attributes = attributesToObject(event.attributes);
    const requestId = String(attributes["faas.execution"] || "") || undefined;
    const source = obfuscateBlockedField(
      flatten({
        ...{ message: event.name },
        ...{ attributes },
        traceId: parseId(span.traceId),
        spanId: parseId(span.spanId),
      }),
      dataset.settings?.scrub !== false,
    );

    const timestamp = unixNanoToMs(event.timeUnixNano as UnixNano) ?? Date.now();

    return {
      _dataset: dataset.slug,
      _entrypoint: entrypoint,
      _timestamp: timestamp,
      _source: source,
      _insertId: sortableId("ascending", timestamp),
      _traceId: parseId(span.traceId),
      _spanId: parseId(span.spanId),
      _requestId: requestId,
      _service: service,
      _type: "span_event",
      _error: source["attributes.exception.message"] as string | undefined,
      _message: findMessageField(source)?.value,
    };
  });
}

const STATUS_CODE_ERROR = 2;
const SPAN_KIND_CLIENT = 3;
export const SPAN_STATUS_ERROR = "Span status error";

function isEnum(value: unknown, code: number, name: string): boolean {
  return value === code || value === name;
}

const SPAN_KINDS = ["unspecified", "internal", "server", "client", "producer", "consumer"] as const;

// The span kind, as the services page and the service map read it: server, client, producer, consumer or
// internal. Unspecified is left out, so those spans fall back to what their attributes suggest.
export function spanKindName(span: ISpan): string | undefined {
  const raw = span.kind as unknown;
  const name = typeof raw === "number" ? SPAN_KINDS[raw] : typeof raw === "string" ? raw.replace(/^SPAN_KIND_/, "").toLowerCase() : undefined;
  return name && name !== "unspecified" && (SPAN_KINDS as readonly string[]).includes(name) ? name : undefined;
}

function statusCodeName(span: ISpan): string | undefined {
  const code = span.status?.code as unknown;
  if (isEnum(code, STATUS_CODE_ERROR, "STATUS_CODE_ERROR")) return "error";
  if (isEnum(code, 1, "STATUS_CODE_OK")) return "ok";
  return undefined;
}

function httpStatusOf(source: Record<string, unknown>): number | undefined {
  const value = Number(source["http.response.status_code"] ?? source["http.status_code"]);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

export function spanStatusError(span: ISpan, httpStatus: number | undefined): string | undefined {
  if (isEnum(span.status?.code as unknown, STATUS_CODE_ERROR, "STATUS_CODE_ERROR")) return span.status?.message || SPAN_STATUS_ERROR;
  if (httpStatus === undefined) return undefined;
  if (httpStatus >= 500) return `HTTP ${httpStatus}`;
  if (httpStatus >= 400 && isEnum(span.kind as unknown, SPAN_KIND_CLIENT, "SPAN_KIND_CLIENT")) return `HTTP ${httpStatus}`;
  return undefined;
}

function buildSpanMessage(span: ISpan, httpStatus: number | undefined, hasError: boolean, source: Record<string, unknown>): string {
  const parts: string[] = [];
  const service = source["service.name"] as string | undefined;
  if (service) parts.push(service);
  if (span.name) parts.push(span.name);
  if (httpStatus) parts.push(String(httpStatus));
  if (hasError) parts.push("Error");
  else if (!httpStatus) parts.push("Ok");
  return parts.join(" ");
}

function parseTimings(span: ISpan) {
  const start = unixNanoToBigInt(span.startTimeUnixNano as UnixNano) ?? 0n;
  const end = unixNanoToBigInt(span.endTimeUnixNano as UnixNano) ?? start;
  return {
    startTime: Number(start / 1_000_000n),
    endTime: Number(end / 1_000_000n),
    duration: Math.max(0, Number(end - start) / 1_000_000),
  };
}

export function tryFindSpanError(source: Record<string, unknown>, events: Entry[]): string | undefined {
  const errEvent = events.find((e) => {
    if (!e._source) return false;
    if (typeof e._source !== "object") return false;
    return e._source["attributes.exception.message"];
  });

  const err = typeof errEvent?._source === "object" ? (errEvent._source["attributes.exception.message"] as string | undefined) : undefined;
  if (err) return err;

  if (!source.error) return;

  let error: string | undefined;
  if (typeof source.error === "object") {
    try {
      error = JSON.stringify(source.error);
    } catch (_) {
      error = source.error.toString();
    }
  } else {
    error = (source.error as { toString?: () => string })?.toString?.();
  }

  return error;
}

function shouldDrop(span: ISpan) {
  if (typeof span !== "object") return true;
  if (!exceedsSize(span)) return false;
  // Prompts and replies are kept apart from the event, with a limit of their own (MAX_AI_CONTENT_CHARS).
  const attributes = span.attributes?.filter(({ key }) => !key || !isAiContentKey(key));
  return attributes?.length === span.attributes?.length || exceedsSize({ ...span, attributes });
}
