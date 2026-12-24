import * as logger from "@loglane/core/logger";
import { type BaseInternalEvent, blankInternalEventContext, emit } from "@loglane/internal-events";
import { AUDIT_DATASET, AUDIT_SERVICE, auditRecord } from "@loglane/internal-events/audit";
import { consumeInternalEvents } from "@loglane/internal-events/consumer";
import { TelemetryReceptorsMetrics } from "@loglane/receptors";
import { ingestBatches, ingestHttp, TelemetryFastPath } from "@loglane/receptors/processor";
import { loadIngestDataset } from "@loglane/receptors/telemetry-tokens";
import { recordTelemetryIngested } from "@loglane/telemetry/ingestion-signal";
import type { IngestBindings } from "./bindings";

// Marks the workspace as receiving data, and the first time it does, says so as an internal event.
export async function signalIngested(env: IngestBindings, workspaceId: string, dataset: string, source: string): Promise<void> {
  const first = await recordTelemetryIngested(env.KV, workspaceId);
  if (!first) return;
  await emit(
    env,
    {
      type: "workspace.first_telemetry_received",
      origin: "system:ingest",
      actor: { type: "system" },
      workspaceId,
      // Two isolates can both see the first write: the deduplication id lets readers count it once.
      deduplicationId: `first-telemetry:${workspaceId}`,
      resource: { type: "workspace", id: workspaceId },
      context: blankInternalEventContext(),
      data: { dataset, source },
    },
    { awaitDelivery: true },
  ).catch((error) => logger.error("Could not emit the first telemetry event", { workspaceId }, error));
}

// The token id the audit trail's events are ingested under: no ingest token sends them.
export const AUDIT_TOKEN_ID = "internal-events";

// Writes one workspace's internal events to its loglane-audit dataset, through the same processing as events sent
// to /v1/loglane-audit: the dataset's rules and scrubbing apply, and they land in the lake and the fast path.
export async function auditEvents(env: IngestBindings, workspaceId: string, events: BaseInternalEvent[], ctx: Pick<ExecutionContext, "waitUntil">): Promise<void> {
  const metrics = new TelemetryReceptorsMetrics(env, "http");
  metrics.forWorkspace(workspaceId);
  const { dataset, err } = await loadIngestDataset(env, workspaceId, { slug: AUDIT_DATASET }, ctx);
  if (err) throw new Error(`The audit dataset refused the events: ${err.message}`);
  // A dataset someone turned off takes nothing, the audit trail included.
  if (dataset.settings?.enabled === false) return;
  const fastPath = TelemetryFastPath.of(env);
  const { failedEvents } = await ingestBatches(events.map(auditRecord), async (batch) => {
    await ingestHttp(env, metrics, fastPath, { dataset, workspaceId, tokenId: AUDIT_TOKEN_ID, service: AUDIT_SERVICE, events: batch, source: "http", headers: null });
  });
  fastPath.flush();
  metrics.flush();
  if (failedEvents) throw new Error(`${failedEvents} audit events could not be written`);
}

// loglane-internal-events: every internal event any worker emitted, batched by the queue.
export async function consumeInternalEventBatch(env: IngestBindings, batch: MessageBatch<BaseInternalEvent>, ctx: ExecutionContext): Promise<void> {
  const polylane = env.POLYLANE_EVENTS;
  const result = await consumeInternalEvents(batch.messages, {
    audit: (workspaceId, events) => auditEvents(env, workspaceId, events, ctx),
    ship: polylane && ((records) => polylane.record(records)),
  });
  logger.info("Internal events consumed", { count: batch.messages.length, ...result });
}
