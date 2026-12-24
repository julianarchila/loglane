import { failure, success } from "@loglane/core/http";
import * as logger from "@loglane/core/logger";
import { logRecordsToEntries, spansToEntries } from "@loglane/otel/processors";
import type { TelemetryReceptorsMetrics } from "@loglane/receptors";
import { ingestBatches, ingestOtel, TelemetryFastPath } from "@loglane/receptors/processor";
import { checkRateLimit, checkTelemetryToken, loadIngestDataset, resolveDataset, TOKEN_HEADER } from "@loglane/receptors/telemetry-tokens";
import type { IngestBindings } from "../bindings";
import { readBody } from "../body";
import { signalIngested } from "../internal-events";
import { convertItems } from "./convert";
import { type EnvelopeItem, type Json, parseEnvelope } from "./envelope";
import { resolveFrames } from "./source-maps";

// What the Sentry SDKs send to a DSN of https://<ingest token>@events.<domain>/<dataset>/<service>/1. An SDK takes the
// last part of the path as its project, which must be a number and is not used, and posts to
//   /<dataset>/<service>/api/1/envelope/   (or /store/, one event as JSON, from old SDKs)
// The service, or both, can be left out.
const PATH = /^(?:\/([^/]+))?(?:\/([^/]+))?\/api\/\d+\/(envelope|store)\/?$/;
const DEFAULT_DATASET = "sentry";

export interface SentryPath {
  dataset: string | undefined;
  service: string | undefined;
  endpoint: "envelope" | "store";
}

export function matchSentry(pathname: string): SentryPath | null {
  const match = PATH.exec(pathname);
  if (!match) return null;
  try {
    return { dataset: match[1] && decodeURIComponent(match[1]), service: match[2] && decodeURIComponent(match[2]), endpoint: match[3] as SentryPath["endpoint"] };
  } catch {
    return null;
  }
}

// The DSN's key: in the query from a browser, in X-Sentry-Auth from everything else.
function sentryKey(request: Request): string | null {
  const query = new URL(request.url).searchParams.get("sentry_key");
  if (query) return query;
  return /(?:^|[\s,])sentry_key=([^\s,]+)/i.exec(request.headers.get("x-sentry-auth") ?? "")?.[1] ?? null;
}

function withToken(request: Request): Request {
  const key = sentryKey(request);
  if (!key) return request;
  const headers = new Headers(request.headers);
  headers.set(TOKEN_HEADER, key);
  return new Request(request.url, { method: request.method, headers });
}

function readItems(endpoint: SentryPath["endpoint"], bytes: Uint8Array): { header: Json; items: EnvelopeItem[]; unreadable: number } | null {
  if (endpoint === "envelope") return parseEnvelope(bytes);
  try {
    const event = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    if (!event || typeof event !== "object" || Array.isArray(event)) return null;
    const payload = event as Json;
    return { header: { event_id: payload.event_id }, items: [{ type: payload.type === "transaction" ? "transaction" : "event", payload }], unreadable: 0 };
  } catch {
    return null;
  }
}

export async function handleSentry(request: Request, env: IngestBindings, ctx: ExecutionContext, metrics: TelemetryReceptorsMetrics): Promise<Response> {
  if (request.method === "OPTIONS") return success("Ok");
  try {
    const path = matchSentry(new URL(request.url).pathname);
    if (request.method !== "POST") return failure({ message: "Method Not Allowed" }, 405);
    if (!path || !request.body) return failure({ message: "Bad Request" }, 400);

    const credentials = withToken(request);
    const limited = await checkRateLimit(env, credentials);
    if (limited) {
      metrics.rateLimited("unknown");
      return limited;
    }
    const { token, err: tokenError } = await checkTelemetryToken(env, credentials, ctx);
    if (tokenError) {
      if (tokenError.status === 401) metrics.invalidToken();
      else metrics.error("unknown", "unknown", "Ingest token lookup unavailable", 1);
      return tokenError;
    }
    const { workspaceId } = token;
    metrics.forWorkspace(workspaceId);
    metrics.incoming();

    const named = resolveDataset(path.dataset, DEFAULT_DATASET);
    if (!named) {
      metrics.invalidDataset(token.id, "unknown");
      return failure({ message: "Bad Request. A dataset is 1 to 64 letters, digits, dots, dashes or underscores." }, 400);
    }

    const { bytes, err: bodyError } = await readBody(request);
    if (bodyError) return failure({ message: bodyError.message }, bodyError.status);
    const envelope = readItems(path.endpoint, bytes);
    if (!envelope) return failure({ message: "Bad Request. The body is not a Sentry envelope." }, 400);

    const rejected = { count: envelope.unreadable };
    await resolveFrames(env.SOURCE_MAPS, workspaceId, envelope.items);
    const { resourceLogs, resourceSpans } = convertItems(envelope.items, path.service, rejected);
    const accepted = () => success(typeof envelope.header.event_id === "string" ? { id: envelope.header.event_id } : {});
    if (!resourceLogs.length && !resourceSpans.length) {
      if (rejected.count) metrics.dropped(token.id, named.slug, rejected.count);
      return accepted();
    }

    const { dataset, err: datasetError } = await loadIngestDataset(env, workspaceId, named, ctx);
    if (datasetError) {
      metrics.invalidDataset(token.id, named.slug);
      return failure({ message: datasetError.message }, datasetError.status);
    }
    const events = [...(await logRecordsToEntries(dataset, resourceLogs, rejected)), ...(await spansToEntries(dataset, resourceSpans, rejected))];
    if (rejected.count) metrics.dropped(token.id, dataset.slug, rejected.count);

    const fastPath = TelemetryFastPath.of(env);
    const { failedEvents } = await ingestBatches(events, async (batch) => {
      await ingestOtel(env, metrics, fastPath, { dataset, workspaceId, tokenId: token.id, events: batch, source: "sentry" });
      metrics.sent(token.id, dataset.slug, batch.length);
    });
    fastPath.flush();
    if (failedEvents) {
      metrics.error(token.id, dataset.slug, "Telemetry batch ingestion failed", failedEvents);
      return failure({ message: "Telemetry storage is unavailable. Retry the request." }, 503);
    }
    ctx.waitUntil(signalIngested(env, workspaceId, dataset.slug, "sentry"));
    return accepted();
  } catch (err) {
    logger.error("Sentry ingestion endpoint failed", {}, err);
    metrics.error("unknown", "unknown", "Sentry ingestion endpoint failed");
    return failure({ message: "Ingest is temporarily unavailable. Retry the request." }, 503);
  }
}
