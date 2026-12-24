import type { TelemetryReceptorsMetrics } from "@loglane/receptors";
import { DATASET_HEADER, checkRateLimit, checkTelemetryToken, loadIngestDataset, resolveDataset } from "@loglane/receptors/telemetry-tokens";
import { ingestBatches, ingestOtel, TelemetryFastPath } from "@loglane/receptors/processor";
import { Exception } from "@loglane/core";
import * as logger from "@loglane/core/logger";
import type { TelemetryToken } from "@loglane/store/telemetry-tokens";
import type { IngestDataset } from "@loglane/telemetry/models";
import { signalIngested } from "../internal-events";
import { getEventsFromPayload, type OtelKind, type Rejected } from "@loglane/otel/processors";
import { REJECTED_FIELDS, REJECTED_REASON } from "../otel-http/response";
import { opentelemetry } from "@loglane/otel";
import type * as $protobuf from "protobufjs";
import { decompressSync } from "fflate";
import type { IngestBindings } from "../bindings";

const commonHeaders = {
  "content-type": "application/grpc-web-text+proto",
  "access-control-expose-headers": "custom-header-1,grpc-status,grpc-message",
  "x-user-agent": "grpc-web-javascript/0.1",
};

/*
 * Static trailer that gRPC requires for all successful gRPC messages
 * [0x80 0x0 0x0 0x0 0x14] - base 16 representation of a header indicating start of trailer
 * - 0x80: indicates start of trailer header
 * - remaining 4 bytes indicate trailer body size (20 bytes in this case)
 * Trailer body:
 * grpc-status: 0
 * grpc-message: OK
 */
const grpcTrailer = Buffer.from("gAAAACBncnBjLXN0YXR1czowDQpncnBjLW1lc3NhZ2U6T0sNCg==", "base64");

export async function handleOtelGrpc(request: Request, env: IngestBindings, ctx: ExecutionContext, metrics: TelemetryReceptorsMetrics): Promise<Response> {
  try {
    const limited = await checkRateLimit(env, request);
    if (limited) {
      metrics.rateLimited("unknown");
      return grpcError(GRPC_RESOURCE_EXHAUSTED, "Slow down.", 429);
    }

    const { token, err: tokenError } = await checkTelemetryToken(env, request, ctx);
    if (tokenError) {
      if (tokenError.status === 401) {
        metrics.invalidToken();
        return grpcError(GRPC_UNAUTHENTICATED, "Missing or invalid ingest token.", 401);
      }
      metrics.error("unknown", "unknown", "Ingest token lookup unavailable", 1);
      return grpcError(GRPC_UNAVAILABLE, "Ingest authentication temporarily unavailable.", 503);
    }
    const { workspaceId } = token;
    metrics.forWorkspace(workspaceId);
    metrics.incoming();

    const label = request.headers.get(DATASET_HEADER) || request.headers.get("x-dataset");
    const named = resolveDataset(label, "otel");
    if (!named) {
      metrics.invalidDataset(token.id, "unknown");
      return grpcError(GRPC_INVALID_ARGUMENT, "A dataset is 1 to 64 letters, digits, dots, dashes or underscores.", 400);
    }
    const { dataset, err: datasetError } = await loadIngestDataset(env, workspaceId, named, ctx);
    if (datasetError) {
      metrics.invalidDataset(token.id, named.slug);
      return grpcError(GRPC_PERMISSION_DENIED, datasetError.message, datasetError.status);
    }

    const response = await handleRequest(request, env, ctx, metrics, token, dataset);
    if (response === "unavailable") return grpcError(GRPC_UNAVAILABLE, "Telemetry storage is unavailable.", 503);
    if (response) return new Response(frameResponse(response), { headers: commonHeaders, status: 200 });
    return grpcError(GRPC_UNIMPLEMENTED, "Unknown method.", 404);
  } catch (err) {
    logger.error("Otel grpc ingestion endpoint failed", {}, err);
    metrics.error("unknown", "unknown", "Otel grpc ingestion endpoint failed");
    // Exporters retry UNAVAILABLE and drop the data on INTERNAL.
    return grpcError(GRPC_UNAVAILABLE, "Ingest is temporarily unavailable.", 503);
  }
}

async function handleRequest(
  request: Request,
  env: IngestBindings,
  ctx: ExecutionContext,
  metrics: TelemetryReceptorsMetrics,
  token: TelemetryToken,
  dataset: IngestDataset,
): Promise<Uint8Array | "unavailable" | null> {
  const url = new URL(request.url);
  const handler = HANDLERS[url.pathname];
  if (!handler) return null;

  /**
   * Binary framing of the payload
   * https://github.com/grpc/grpc/blob/master/doc/PROTOCOL-HTTP2.md
   * [0] - compressed flag (0 = none, 1 = compressed with the grpc-encoding method)
   * [1:5] - payload size, big endian uint32
   * [5:] - body
   */
  const payload = new Uint8Array(await request.arrayBuffer());

  const rejected: Rejected = { count: 0 };
  let events: Awaited<ReturnType<typeof getEventsFromPayload>>;
  try {
    const body = decompressBody(payload.subarray(0, 1), payload.subarray(5));
    events = await getEventsFromPayload(dataset, "application/x-protobuf", body, handler.kind, rejected);
  } catch (err) {
    metrics.error(token.id, dataset.slug, "Failed to decode otel grpc data");
    logger.error("Failed to decode otel grpc data", { workspaceId: token.workspaceId, tokenId: token.id }, err);
    return handler.responseEncoder({ partialSuccess: { errorMessage: "The payload could not be decoded." } }).finish();
  }

  if (rejected.count) metrics.dropped(token.id, dataset.slug, rejected.count);
  const fastPath = TelemetryFastPath.of(env);
  const { failedEvents } = await ingestBatches(events, async (batch) => {
    const refused = await ingestOtel(env, metrics, fastPath, { dataset, workspaceId: token.workspaceId, tokenId: token.id, events: batch, source: `otel/${handler.kind}` });
    rejected.count += refused;
    metrics.sent(token.id, dataset.slug, batch.length);
  });
  fastPath.flush();
  if (failedEvents) {
    metrics.error(token.id, dataset.slug, "Telemetry batch ingestion failed", failedEvents);
    return "unavailable";
  }
  ctx.waitUntil(signalIngested(env, token.workspaceId, dataset.slug, `otel/${handler.kind}`));
  if (!rejected.count) return handler.responseEncoder({}).finish();
  return handler.responseEncoder({ partialSuccess: { [REJECTED_FIELDS[handler.kind]]: rejected.count, errorMessage: REJECTED_REASON } }).finish();
}

const GRPC_INVALID_ARGUMENT = 3;
const GRPC_PERMISSION_DENIED = 7;
const GRPC_RESOURCE_EXHAUSTED = 8;
const GRPC_UNIMPLEMENTED = 12;
const GRPC_UNAVAILABLE = 14;
const GRPC_UNAUTHENTICATED = 16;

// A trailers-only response, so exporters read the gRPC status instead of guessing from the HTTP one.
function grpcError(code: number, message: string, status: number) {
  return new Response(null, {
    headers: { ...commonHeaders, "grpc-status": String(code), "grpc-message": encodeURIComponent(message) },
    status,
  });
}

function frameResponse(responsePayload: Uint8Array) {
  const framed = new Uint8Array(5 + responsePayload.length + grpcTrailer.length);
  new DataView(framed.buffer).setUint32(1, responsePayload.length);
  framed.set(responsePayload, 5);
  framed.set(grpcTrailer, 5 + responsePayload.length);
  return framed;
}

function decompressBody(compression: Uint8Array, buffer: Uint8Array) {
  switch (compression[0]) {
    case 0:
      return buffer;
    case 1:
      return decompressSync(buffer);
  }
  throw new Exception("Unsupported grpc compression flag", 400, { flag: compression[0] });
}

interface ExportHandler {
  responseEncoder: (message: IExportResponse, writer?: $protobuf.Writer) => $protobuf.Writer;
  kind: OtelKind;
}

interface Handler<T, E> {
  decode: (reader: $protobuf.Reader | Uint8Array, length?: number) => T;
  iterateElement: (data: T) => E[];
  // elementEncoder: (message: E, writer: $protobuf.Writer) => $protobuf.Writer;
  responseEncoder: (message: IExportResponse, writer?: $protobuf.Writer) => $protobuf.Writer;
  kind: OtelKind;
}

const tracesHandler: Handler<opentelemetry.proto.collector.trace.v1.ExportTraceServiceRequest, opentelemetry.proto.trace.v1.IResourceSpans> = {
  decode: opentelemetry.proto.collector.trace.v1.ExportTraceServiceRequest.decode,
  iterateElement: (data) => data.resourceSpans,
  responseEncoder: opentelemetry.proto.collector.trace.v1.ExportTraceServiceResponse.encode,
  kind: "traces",
};

const metricsHandler: Handler<opentelemetry.proto.collector.metrics.v1.ExportMetricsServiceRequest, opentelemetry.proto.metrics.v1.IResourceMetrics> = {
  decode: opentelemetry.proto.collector.metrics.v1.ExportMetricsServiceRequest.decode,
  iterateElement: (data) => data.resourceMetrics,
  responseEncoder: opentelemetry.proto.collector.metrics.v1.ExportMetricsServiceResponse.encode,
  kind: "metrics",
};

const logsHandler: Handler<opentelemetry.proto.collector.logs.v1.ExportLogsServiceRequest, opentelemetry.proto.logs.v1.IResourceLogs> = {
  decode: opentelemetry.proto.collector.logs.v1.ExportLogsServiceRequest.decode,
  iterateElement: (data) => data.resourceLogs,
  responseEncoder: opentelemetry.proto.collector.logs.v1.ExportLogsServiceResponse.encode,
  kind: "logs",
};

interface IExportResponse {
  partialSuccess?: IExportPartialSuccess | null;
}

interface IExportPartialSuccess {
  rejectedSpans?: number | null;
  rejectedDataPoints?: number | null;
  rejectedLogRecords?: number | null;
  errorMessage?: string | null;
}

const HANDLERS: Record<string, ExportHandler> = {
  "/opentelemetry.proto.collector.trace.v1.TraceService/Export": tracesHandler,
  "/opentelemetry.proto.collector.metrics.v1.MetricsService/Export": metricsHandler,
  "/opentelemetry.proto.collector.logs.v1.LogsService/Export": logsHandler,
};
