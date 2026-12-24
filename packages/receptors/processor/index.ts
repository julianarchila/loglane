import type { Pipeline } from "cloudflare:pipelines";
import type { DurableWorkspaceEnv } from "@loglane/durable-workspaces/stub";
import * as logger from "@loglane/core/logger";
import type { Entry } from "@loglane/telemetry/models";
import { isTimestampValid } from "@loglane/telemetry/operations";
import { AUDIT_DATASET } from "@loglane/telemetry/datasets";
import { batchByMaxSize } from "@loglane/core";
import type { TelemetryReceptorsMetrics } from "../metrics";
import type { HTTPIngestData } from "../models/http";
import type { OtelIngestData } from "../models/otel";
import { type AiEnv, collectAi } from "./ai";
import type { TelemetryFastPath } from "./fast-path";
import { annotateIssues, issueEvents, recordIssues } from "./issues";
import { emitMany, type InternalEventEmitterEnv } from "@loglane/internal-events";
import { entryToLakeRow } from "./lake";
import { applyDatasetRules, keepsAiContent, removeAiContent } from "./rules";
import { annotateTemplates } from "./templates";
import { processHttp } from "./processors/http";
import { getFingerprint } from "./utils";

export {
  FAST_PATH_ABSENT,
  FAST_PATH_ABSENT_VALUE,
  FAST_PATH_BLOBS,
  FAST_PATH_COLUMNS_SINCE,
  FAST_PATH_DOUBLES,
  FAST_PATH_NULLABLE_DOUBLES,
  FAST_PATH_RETENTION_MS,
  TelemetryFastPath,
} from "./fast-path";
export { MAX_EVENT_BYTES, type TelemetryLakeRow } from "./lake";

export interface IngestBindings extends Partial<DurableWorkspaceEnv>, InternalEventEmitterEnv, AiEnv {
  TELEMETRY_PIPELINE: Pipeline;
}

export async function ingestOtel(env: IngestBindings, metrics: TelemetryReceptorsMetrics, fastPath: TelemetryFastPath, data: OtelIngestData): Promise<number> {
  return ingest(env, metrics, fastPath, data, data.events);
}

export async function ingestHttp(env: IngestBindings, metrics: TelemetryReceptorsMetrics, fastPath: TelemetryFastPath, data: HTTPIngestData): Promise<number> {
  const [, ...subsource] = data.source.split("/");
  const entries = await processHttp(subsource, data, data.dataset);
  // An event its adapter could not read has no entry.
  const unread = data.events.length - entries.length;
  if (unread > 0) metrics.dropped(data.tokenId, data.dataset.slug, unread);
  return unread + (await ingest(env, metrics, fastPath, data, entries));
}

const maxBatchBytes = 500_000;
// Basin Pipelines takes 5 MB per send. A batch is measured before its events become rows, and a small event's row is
// many times its size.
const maxSendBytes = 4_000_000;

export async function ingestBatches<E>(events: E[], ingestBatch: (batch: E[]) => Promise<void>): Promise<{ failedEvents: number }> {
  const batches = batchByMaxSize(events, maxBatchBytes);
  const results = await Promise.allSettled(batches.map((batch) => ingestBatch(batch)));
  let failedEvents = 0;
  results.forEach((result, i) => {
    if (result.status === "fulfilled") return;
    failedEvents += batches[i]?.length ?? 0;
    logger.error("Telemetry batch ingestion failed", { count: batches[i]?.length ?? 0 }, result.reason);
  });
  return { failedEvents };
}

// Resolves to how many events were refused for their timestamp, so the sender can be told. Events left out by
// the dataset's own rules are not refused.
export async function ingest(
  env: IngestBindings,
  metrics: TelemetryReceptorsMetrics,
  fastPath: TelemetryFastPath,
  data: OtelIngestData | HTTPIngestData,
  entries: Entry[],
): Promise<number> {
  if (!entries.length) return 0;
  const { workspaceId, tokenId, dataset } = data;
  metrics.received(tokenId, dataset.slug, entries.length);

  const timely: Entry[] = [];
  let refused = 0;
  for (const entry of entries) {
    if (!isTimestampValid(entry._timestamp)) {
      // A span's events are entries too, but the sender counts spans.
      if (entry._type !== "span_event") refused++;
      continue;
    }
    entry._customerSampleInterval = entry._customerSampleInterval || 1;
    timely.push(entry);
  }
  // The dataset's ingest rules run before anything is derived from an event, so a fingerprint or an
  // issue never sees a value a rule masked or removed.
  const { kept } = dataset.settings ? applyDatasetRules(dataset.settings, timely) : { kept: timely };
  // Before anything is derived from an event, and whatever the event is: a rule can remove what tells an AI span apart.
  if (!keepsAiContent(dataset.settings)) for (const entry of kept) removeAiContent(entry);
  // The fingerprint is worked out before the templates, so it stays the value earlier events carry.
  for (const entry of kept) {
    entry._fingerprint = getFingerprint(workspaceId, entry);
    annotateTemplates(entry);
  }
  metrics.dropped(tokenId, dataset.slug, entries.length - kept.length);
  if (!kept.length) return refused;

  // The audit trail records Loglane's own actions; a failed one is not an error in the workspace's code.
  const occurrences = dataset.slug === AUDIT_DATASET ? [] : annotateIssues(workspaceId, kept);
  const aiEvents = dataset.slug === AUDIT_DATASET ? [] : await collectAi(env, workspaceId, dataset, kept);
  const rows = kept.map((entry) => entryToLakeRow({ entry, workspaceId, dataset: dataset.slug, scrub: dataset.settings?.scrub !== false }));
  for (const chunk of batchByMaxSize(rows, maxSendBytes)) await env.TELEMETRY_PIPELINE.send(chunk as unknown as Record<string, unknown>[]);
  fastPath.add(workspaceId, dataset.slug, rows);
  fastPath.addAi(workspaceId, aiEvents);
  if (occurrences.length) {
    // Issue bookkeeping must never fail an ingest that already reached the pipeline.
    try {
      const recorded = await recordIssues(env, workspaceId, dataset.slug, occurrences);
      await emitMany(env, issueEvents(workspaceId, recorded));
    } catch (error) {
      logger.error("Recording issues failed", { workspaceId, count: occurrences.length }, error);
    }
  }

  logger.info("Ingested", { saved: rows.length, workspaceId, dataset: dataset.slug, source: data.source });
  metrics.ingested(tokenId, dataset.slug, rows.length);
  return refused;
}
