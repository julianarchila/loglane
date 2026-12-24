import type { HttpEvent, HttpSource, HeadersMetadata, TelemetryReceptorsMetrics } from "@loglane/receptors";
import { ingestBatches, ingestHttp, TelemetryFastPath } from "@loglane/receptors/processor";
import { SERVICE_HEADER, checkRateLimit, checkTelemetryToken, loadIngestDataset, resolveDataset } from "@loglane/receptors/telemetry-tokens";
import { failure, success } from "@loglane/core/http";
import { signalIngested } from "../internal-events";
import * as logger from "@loglane/core/logger";
import type { IngestBindings } from "../bindings";
import { readBody } from "../body";
import { parseHeaders } from "./augment/headers";

export async function handleHttp(request: Request, env: IngestBindings, ctx: ExecutionContext, metrics: TelemetryReceptorsMetrics): Promise<Response> {
  try {
    const err = basicChecks(request);
    if (err) return err;

    const url = new URL(request.url);
    let [, , datasetSlug, service] = url.pathname.split("/");
    service = request.headers.get(SERVICE_HEADER) || request.headers.get("x-service") || service;

    const limited = await checkRateLimit(env, request);
    if (limited) {
      metrics.rateLimited("unknown");
      return limited;
    }

    const { token, err: tokenError } = await checkTelemetryToken(env, request, ctx);
    if (tokenError) {
      if (tokenError.status === 401) metrics.invalidToken();
      else metrics.error("unknown", "unknown", "Ingest token lookup unavailable", 1);
      return tokenError;
    }
    const { workspaceId } = token;
    metrics.forWorkspace(workspaceId);
    metrics.incoming();

    const named = resolveDataset(datasetSlug, "http");
    if (!named) {
      metrics.invalidDataset(token.id, "unknown");
      return failure({ message: "Bad Request. A dataset is 1 to 64 letters, digits, dots, dashes or underscores." }, 400);
    }
    const { dataset, err: datasetError } = await loadIngestDataset(env, workspaceId, named, ctx);
    if (datasetError) {
      metrics.invalidDataset(token.id, named.slug);
      return failure({ message: datasetError.message }, datasetError.status);
    }

    const { events, err: eventsError } = await parseBody(request);
    if (eventsError) return eventsError;

    const source = getDataSource(request);
    const headers = getHeaders(request);

    const fastPath = TelemetryFastPath.of(env);
    let rejected = 0;
    const { failedEvents } = await ingestBatches(events, async (batch) => {
      const refused = await ingestHttp(env, metrics, fastPath, { dataset, workspaceId: token.workspaceId, tokenId: token.id, service, events: batch, source, headers });
      rejected += refused;
      metrics.sent(token.id, dataset.slug, batch.length);
    });
    fastPath.flush();
    if (failedEvents) {
      metrics.error(token.id, dataset.slug, "Telemetry batch ingestion failed", failedEvents);
      return failure({ message: "Telemetry storage is unavailable. Retry the request." }, 503);
    }
    ctx.waitUntil(signalIngested(env, token.workspaceId, dataset.slug, source));
    if (rejected) return success({ message: `Request Accepted. ${rejected} events were not stored: unreadable, or with a timestamp more than 2 days from now.`, rejected }, 202);
    return success({ message: "Request Accepted" }, 202);
  } catch (err) {
    logger.error("Http ingestion endpoint failed", {}, err);
    metrics.error("unknown", "unknown", "Http ingestion endpoint failed");
    return failure({ message: "Ingest is temporarily unavailable. Retry the request." }, 503);
  }
}

export async function parseBody(req: Request): Promise<{ err: null; events: HttpEvent[] } | { events: null; err: Response }> {
  const { bytes, err } = await readBody(req);
  if (err) return { events: null, err: failure({ message: err.message }, err.status) };
  const body = new TextDecoder().decode(bytes);
  if (!body) {
    return {
      events: null,
      err: failure({ message: "Bad Request. Request body must be valid JSON" }, 400),
    };
  }

  let events: HttpEvent[] = [];
  try {
    const trimmed = body.trim();
    switch (trimmed.charAt(0)) {
      case "[":
        events = JSON.parse(trimmed) as HttpEvent[];
        break;
      case "{":
        events = [JSON.parse(trimmed)] as HttpEvent[];
        break;
      default:
        events = [body] as HttpEvent[];
    }
  } catch (_err) {
    return {
      events: null,
      err: failure({ message: "Bad Request. Request body must be valid JSON" }, 400),
    };
  }

  if (!Array.isArray(events)) {
    return {
      events: null,
      err: failure({ message: "Bad Request. Request body must be valid JSON" }, 400),
    };
  }

  if (!events.length) {
    return {
      events: null,
      err: failure({ message: "Bad Request. Request body must be non-empty array" }, 400),
    };
  }

  return { events, err: null };
}

function basicChecks(request: Request) {
  const { method } = request;

  if (method === "OPTIONS") return success("Ok");
  if (method !== "POST") return failure({ message: "Method Not Allowed" }, 405);
  if (!request.body) return failure({ message: "Bad Request" }, 400);

  const url = new URL(request.url);
  const [, version, datasetSlug] = url.pathname.split("/");
  if (version !== "v1") return failure({ message: "Bad Request" }, 400);
  if (!datasetSlug) return failure({ message: "Bad Request. Missing dataset" }, 400);
}

function getDataSource(req: Request): HttpSource {
  const userAgent = req.headers.get("user-agent") || "";

  if (/^Vector.*/i.test(userAgent)) return "http/vector";
  if (isReactRum(req)) return "http/react-rum";

  const dataSource = req.headers.get("loglane-data-source") || "http";
  switch (dataSource) {
    case "vector":
      return "http/vector";
    case "fluentd/ecs-logs":
    case "fluent/ecs-logs":
      return "http/fluent/ecs-logs";
    case "fluent/docker":
      return "http/fluent/docker";
    case "fluent/k8s":
    case "fluent/k8s-logs":
    case "fluent/kubernetes":
    case "fluent/kubernetes-logs":
    case "fluentbit/k8s":
      return "http/fluent/k8s";
    case "syslog":
      return "syslog";
  }

  const url = new URL(req.url);
  const [, , datasetSlug] = url.pathname.split("/");
  if (datasetSlug === "ecs-logs") return "http/fluent/ecs-logs";

  return "http";
}

function isReactRum(req: Request) {
  return req.headers.get("user-agent")?.includes("@loglane/react-rum") || req.headers.get("library")?.includes("@loglane/react-rum");
}

function getHeaders(req: Request): HeadersMetadata | null {
  if (!isReactRum(req)) return null;
  return parseHeaders(req);
}
