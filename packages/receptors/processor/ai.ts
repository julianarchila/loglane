import * as logger from "@loglane/core/logger";
import { loadAiPrices } from "@loglane/durable-workspaces/operations/ai";
import { type AiPriceOverride, type AiRecord, type AiSpan, aiAttributes, aiContentOf, aiSpanOf, aiTracePrefix, lastUserText, priceSpan, saidInEvents } from "@loglane/telemetry/ai";
import type { Entry, IngestDataset } from "@loglane/telemetry/models";
import { truncateUtf8 } from "./fixed-fields";
import { keepsAiContent } from "./rules";

// What ingest does for the spans of model calls, agents and tools: works out what each one was and cost, writes that on
// the span as `$ai.*` attributes, and keeps the whole prompts and replies in R2, since the lake cuts long values.

export interface AiEnv {
  /** Prompts and replies, one object per trace and batch. Without it only the start of each, on the event, is kept. */
  AI_CONTENT?: R2Bucket;
  KV?: KVNamespace;
}

/** An AI span with what its Analytics Engine point needs beside the record. */
export interface AiEvent {
  record: AiRecord;
  sampleInterval: number;
  environment?: string;
  /** The start of what the person last asked, for the list of conversations. */
  preview?: string;
}

const PREVIEW_BYTES = 512;
const ID_BYTES = 256;

type Found = { entry: Entry; source: Record<string, unknown>; span: AiSpan };

// Spans inside an agent's often leave out whose run it is. Within a batch, a span takes the agent of the closest span
// above it, and the conversation and user the rest of its trace agrees on.
function inherit(found: Found[], entries: Entry[]) {
  const bySpan = new Map(found.map((item) => [item.entry._spanId, item]));
  const parents = new Map(entries.map((entry) => [entry._spanId, entry._parentSpanId]));
  for (const { entry, span } of found) {
    if (span.agent) continue;
    let above = entry._parentSpanId;
    for (let depth = 0; above && depth < 32 && !span.agent; depth++) {
      const parent = bySpan.get(above)?.span;
      if (parent?.kind === "agent") span.agent = parent.agent;
      above = parents.get(above);
    }
  }
  const byTrace = new Map<string, Found[]>();
  for (const item of found) {
    const trace = item.entry._traceId ?? "";
    byTrace.set(trace, [...(byTrace.get(trace) ?? []), item]);
  }
  for (const items of byTrace.values()) {
    for (const field of ["conversation", "user"] as const) {
      const values = new Set(items.flatMap(({ span }) => span[field] ?? []));
      if (values.size === 1) for (const { span } of items) span[field] ??= [...values][0];
    }
  }
}

// What wraps a model call often repeats it: a framework around an SDK, a gateway around a provider, an embedding around
// its request. The one that has the tokens is the call; between two that do, it is the outer one, unless it adds up several.
// A tool run over MCP is likewise the same tool on both spans.
function withoutRepeats(found: Found[]): Found[] {
  const spans = new Map(found.map((item) => [`${item.entry._traceId}/${item.entry._spanId}`, item]));
  const inside = new Map<Found, Found[]>();
  const repeats = new Set<Found>();
  for (const item of found) {
    const parent = spans.get(`${item.entry._traceId}/${item.entry._parentSpanId}`);
    if (!parent || parent === item || parent.span.kind !== item.span.kind) continue;
    if (item.span.kind === "model") inside.set(parent, [...(inside.get(parent) ?? []), item]);
    if (item.span.kind === "tool" && item.span.tool === parent.span.tool) repeats.add(item);
  }
  for (const [outer, calls] of inside) {
    const counted = calls.filter(({ span }) => span.usage).length;
    if (counted === 0 || (outer.span.usage && calls.length === 1)) for (const call of calls) repeats.add(call);
    else repeats.add(outer);
  }
  return repeats.size ? found.filter((item) => !repeats.has(item)) : found;
}

// Messages sent as events of a span rather than on it.
function eventsOf(entries: Entry[]): Map<string, Record<string, unknown>[]> {
  const events = new Map<string, Record<string, unknown>[]>();
  for (const { _type, _traceId, _spanId, _source } of entries) {
    if (_type !== "span_event" || !_spanId || !_source || typeof _source !== "object") continue;
    const key = `${_traceId}/${_spanId}`;
    const list = events.get(key);
    if (list) list.push(_source);
    else events.set(key, [_source]);
  }
  return events;
}

export function annotateAi(entries: Entry[], dataset: IngestDataset, prices: readonly AiPriceOverride[]): AiEvent[] {
  const all = findAiSpans(entries);
  if (!all.length) return [];
  inherit(all, entries);
  const found = withoutRepeats(all);
  // When it is not kept, ingest has removed the text from the event as well.
  const keepContent = keepsAiContent(dataset.settings);
  const events = keepContent ? eventsOf(entries) : new Map<string, Record<string, unknown>[]>();
  return found.map(({ entry, source, span }) => {
    const cost = priceSpan(span, prices);
    const taken = keepContent ? aiContentOf({ ...saidInEvents(events.get(`${entry._traceId}/${entry._spanId}`) ?? []), ...source }) : null;
    // First, so that a span with many attributes never loses these to the event's size limit.
    entry._source = { ...aiAttributes(span, cost), ...source };
    const { reportedCost: _reported, ...said } = span;
    const environment = source["deployment.environment.name"] ?? source["deployment.environment"];
    const asked = taken && lastUserText(taken.content, span.kind);
    return {
      record: {
        ...said,
        traceId: entry._traceId ?? "",
        spanId: entry._spanId ?? "",
        parentSpanId: entry._parentSpanId || undefined,
        name: entry._spanName,
        service: entry._service,
        dataset: dataset.slug,
        startMs: entry._startTimeMs ?? entry._timestamp,
        durationMs: entry._durationMs ?? 0,
        error: entry._error,
        ...cost,
        ...(taken ? { content: taken.content } : {}),
        ...(taken?.truncated ? { truncated: true } : {}),
      },
      sampleInterval: entry._customerSampleInterval || 1,
      environment: environment === undefined ? undefined : String(environment),
      preview: asked ? truncateUtf8(asked, PREVIEW_BYTES) : undefined,
    };
  });
}

function findAiSpans(entries: Entry[]): Found[] {
  return entries.flatMap((entry) => {
    if (entry._type !== "span" || !entry._source || typeof entry._source !== "object") return [];
    const span = aiSpanOf(entry._source);
    return span ? [{ entry, source: entry._source, span }] : [];
  });
}

/** Annotates a batch's AI spans and keeps their records. Never fails the batch: its events matter more. */
export async function collectAi(env: AiEnv, workspaceId: string, dataset: IngestDataset, entries: Entry[]): Promise<AiEvent[]> {
  try {
    if (!findAiSpans(entries).length) return [];
    const events = annotateAi(entries, dataset, await loadAiPrices(env, workspaceId));
    await keepRecords(env.AI_CONTENT, workspaceId, events);
    return events;
  } catch (error) {
    logger.error("Reading a batch's AI spans failed", { workspaceId, dataset: dataset.slug }, error);
    return [];
  }
}

async function keepRecords(bucket: R2Bucket | undefined, workspaceId: string, events: AiEvent[]) {
  if (!bucket) return;
  const traces = new Map<string, AiRecord[]>();
  for (const { record } of events) {
    if (!record.traceId || !record.spanId) continue;
    traces.set(record.traceId, [...(traces.get(record.traceId) ?? []), record]);
  }
  const results = await Promise.allSettled(
    // Named after the spans it holds, so an export that is retried replaces its objects instead of adding more.
    [...traces].map(([traceId, records]) =>
      bucket.put(`${aiTracePrefix(workspaceId, traceId)}${encodeURIComponent(records[0]?.spanId ?? "")}-${records.length}.json`, JSON.stringify({ spans: records }), {
        httpMetadata: { contentType: "application/json" },
      }),
    ),
  );
  const failed = results.filter((result) => result.status === "rejected");
  if (failed.length) logger.error("Could not keep some AI spans' prompts and replies", { workspaceId, failed: failed.length }, failed[0]?.reason);
}

// ---------- the AI spans' own Analytics Engine dataset ----------

// Its columns, in order: index1 is the workspace. Positions are fixed for the life of the dataset, so add at the end.
export const AI_BLOBS = [
  "dataset",
  "kind",
  "operation",
  "provider",
  "model",
  "agent",
  "tool",
  "conversation",
  "user",
  "service",
  "environment",
  "traceId",
  "spanId",
  "parentSpanId",
  "error",
  "finishReason",
  "costSource",
  "preview",
] as const;
export const AI_DOUBLES = [
  "timestampMs",
  "durationMs",
  "weight",
  "sampleInterval",
  "isError",
  "inputTokens",
  "outputTokens",
  "cacheReadTokens",
  "cacheWriteTokens",
  "reasoningTokens",
  "cost",
  "timeToFirstTokenMs",
  "traceCalls",
] as const;
export type AiBlob = (typeof AI_BLOBS)[number];
export type AiDouble = (typeof AI_DOUBLES)[number];
/** The columns a view can be narrowed by. Ingest keeps a run's calls apart by each of them, so add one here and nowhere else. */
export const AI_FILTERS = ["model", "provider", "agent", "user", "tool", "service", "environment", "dataset"] as const satisfies readonly AiBlob[];
/** What an absent time to first token is written as: Analytics Engine has no NULL. */
export const AI_ABSENT = -1;

export function toAiPoint(workspaceId: string, event: AiEvent, weight: number, traceCalls: number): AnalyticsEngineDataPoint {
  const { record } = event;
  const blobs: Record<AiBlob, string | undefined> = {
    dataset: record.dataset,
    kind: record.kind,
    operation: record.operation,
    provider: record.provider,
    model: record.model,
    agent: record.agent,
    tool: record.tool,
    conversation: record.conversation,
    user: record.user,
    service: record.service,
    environment: event.environment,
    traceId: record.traceId,
    spanId: record.spanId,
    parentSpanId: record.parentSpanId,
    error: record.error,
    finishReason: record.finishReason,
    costSource: record.costSource,
    preview: event.preview,
  };
  const doubles: Record<AiDouble, number> = {
    timestampMs: record.startMs,
    durationMs: record.durationMs,
    weight,
    sampleInterval: event.sampleInterval,
    traceCalls,
    isError: record.error ? 1 : 0,
    inputTokens: record.usage?.inputTokens ?? 0,
    outputTokens: record.usage?.outputTokens ?? 0,
    cacheReadTokens: record.usage?.cacheReadTokens ?? 0,
    cacheWriteTokens: record.usage?.cacheWriteTokens ?? 0,
    reasoningTokens: record.usage?.reasoningTokens ?? 0,
    // An unpriced call adds nothing here; costSource says so.
    cost: record.cost ?? 0,
    timeToFirstTokenMs: record.timeToFirstTokenMs ?? AI_ABSENT,
  };
  return {
    indexes: [workspaceId],
    blobs: AI_BLOBS.map((name) => truncateUtf8(blobs[name] ?? "", name === "preview" || name === "error" ? PREVIEW_BYTES : ID_BYTES)),
    doubles: AI_DOUBLES.map((name) => doubles[name]),
  };
}
