import * as logger from "@loglane/core/logger";
import { success } from "@loglane/core/http";
import { getEventsFromPayload, type OtelKind, type Rejected } from "@loglane/otel/processors";
import { signalIngested } from "../internal-events";
import type { TelemetryReceptorsMetrics } from "@loglane/receptors";
import { ingestBatches, ingestOtel, TelemetryFastPath } from "@loglane/receptors/processor";
import { DATASET_HEADER, checkRateLimit, checkTelemetryToken, loadIngestDataset, resolveDataset } from "@loglane/receptors/telemetry-tokens";
import type { IngestBindings } from "../bindings";
import { readBody } from "../body";
import { otlpEncoding, otlpFailure, otlpSuccess, toOtlpFailure } from "./response";

export async function handleOtelHttp(request: Request, env: IngestBindings, ctx: ExecutionContext, metrics: TelemetryReceptorsMetrics): Promise<Response> {
  if (request.method === "OPTIONS") return success("Ok");
  const encoding = otlpEncoding(request);
  try {
    const err = basicChecks(request);
    if (err) return otlpFailure(encoding, err.status, err.message);

    const limited = await checkRateLimit(env, request);
    if (limited) {
      metrics.rateLimited("unknown");
      return toOtlpFailure(encoding, limited);
    }

    const { token, err: tokenError } = await checkTelemetryToken(env, request, ctx);
    if (tokenError) {
      if (tokenError.status === 401) metrics.invalidToken();
      else metrics.error("unknown", "unknown", "Ingest token lookup unavailable", 1);
      return toOtlpFailure(encoding, tokenError);
    }
    const { workspaceId } = token;
    metrics.forWorkspace(workspaceId);
    metrics.incoming();

    const label = request.headers.get(DATASET_HEADER) || request.headers.get("x-dataset");
    const named = resolveDataset(label, "otel");
    if (!named) {
      metrics.invalidDataset(token.id, "unknown");
      return otlpFailure(encoding, 400, "Bad Request. A dataset is 1 to 64 letters, digits, dots, dashes or underscores.");
    }
    const { dataset, err: datasetError } = await loadIngestDataset(env, workspaceId, named, ctx);
    if (datasetError) {
      metrics.invalidDataset(token.id, named.slug);
      return otlpFailure(encoding, datasetError.status, datasetError.message);
    }

    const kind = getKind(request);
    const { bytes, err: bodyError } = await readBody(request);
    if (bodyError) return otlpFailure(encoding, bodyError.status, bodyError.message);
    const rejected: Rejected = { count: 0 };
    const events = await decodeEvents(dataset, encoding === "protobuf" ? "application/x-protobuf" : "application/json", bytes, kind, rejected);
    if (!events) return otlpFailure(encoding, 400, "Bad Request. The body is not a valid OTLP export request.");

    if (rejected.count) metrics.dropped(token.id, dataset.slug, rejected.count);
    const fastPath = TelemetryFastPath.of(env);
    const { failedEvents } = await ingestBatches(events, async (batch) => {
      const refused = await ingestOtel(env, metrics, fastPath, { dataset, workspaceId: token.workspaceId, tokenId: token.id, events: batch, source: `otel/${kind}` });
      rejected.count += refused;
      metrics.sent(token.id, dataset.slug, batch.length);
    });
    fastPath.flush();
    if (failedEvents) {
      metrics.error(token.id, dataset.slug, "Telemetry batch ingestion failed", failedEvents);
      return otlpFailure(encoding, 503, "Telemetry storage is unavailable. Retry the export.");
    }
    ctx.waitUntil(signalIngested(env, token.workspaceId, dataset.slug, `otel/${kind}`));
    return otlpSuccess(encoding, kind, rejected.count);
  } catch (err) {
    logger.error("Otel http ingestion endpoint failed", {}, err);
    metrics.error("unknown", "unknown", "Otel http ingestion endpoint failed");
    // A request that is itself wrong was answered above, so this is ours, and OTLP exporters only retry a 503.
    return otlpFailure(encoding, 503, "Ingest is temporarily unavailable. Retry the export.");
  }
}

type DecodedEvents = Awaited<ReturnType<typeof getEventsFromPayload>>;

async function decodeEvents(
  dataset: Parameters<typeof getEventsFromPayload>[0],
  contentType: string,
  input: Uint8Array,
  kind: OtelKind,
  rejected: Rejected,
): Promise<DecodedEvents | undefined> {
  try {
    return await getEventsFromPayload(dataset, contentType, input, kind, rejected);
  } catch (_) {
    return undefined;
  }
}

function basicChecks(request: Request): { status: number; message: string } | undefined {
  const { method } = request;
  if (method !== "POST") return { status: 405, message: "Method Not Allowed" };
  if (!request.body) return { status: 400, message: "Bad Request" };
  const [, version] = new URL(request.url).pathname.split("/");
  if (version !== "v1") return { status: 400, message: "Bad Request" };
}

function getKind(request: Request): OtelKind {
  const [, , kind] = new URL(request.url).pathname.split("/");
  switch (kind) {
    case "traces":
    case "logs":
    case "metrics":
      return kind;
    default:
      return "traces";
  }
}
