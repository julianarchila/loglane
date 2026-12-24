import { blankInternalEventContext, emit, type InternalEventEmitterEnv } from "@loglane/internal-events";
import * as logger from "@loglane/core/logger";
import { failure } from "@loglane/core/http";
import { type DatasetCacheEnv, loadDatasetConfig } from "@loglane/durable-workspaces/operations/dataset-config";
import { type TelemetryToken, verifyTelemetryToken } from "@loglane/store/telemetry-tokens";
import type { IngestDataset } from "@loglane/telemetry/models";

export const TOKEN_HEADER = "x-loglane-token";
export const DATASET_HEADER = "x-loglane-dataset";
export const SERVICE_HEADER = "x-loglane-service";
export const TOKEN_QUERY_PARAM = "loglane-token";

export interface ReadTelemetryTokensEnv {
  DB: D1Database;
}

type ValidateResult = { err: Response; token: null } | { err: null; token: TelemetryToken };

const datasetLabelPattern = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

export function resolveDataset(label: string | null | undefined, fallback: string): IngestDataset | null {
  const slug = label?.trim() || fallback;
  if (!datasetLabelPattern.test(slug)) return null;
  return { slug: slug.toLowerCase() };
}

export type DatasetCheck = { dataset: IngestDataset; err: null } | { dataset: null; err: { status: number; message: string } };

/**
 * Loads a workspace dataset's ingest rules (creating the dataset the first time an event names it). A dataset that
 * cannot be created, because too many were created automatically, refuses events with a 403. If neither
 * KV nor the workspace's Durable Object can be read, events still go in with the default rules rather than being lost.
 */
export async function loadIngestDataset(
  env: DatasetCacheEnv & InternalEventEmitterEnv,
  workspaceId: string,
  dataset: IngestDataset,
  ctx?: Pick<ExecutionContext, "waitUntil">,
): Promise<DatasetCheck> {
  try {
    const lookup = await loadDatasetConfig(env, workspaceId, dataset.slug, ctx);
    if (lookup.config && "created" in lookup && lookup.created) {
      await emit(env, {
        type: "dataset.created",
        origin: "system:ingest",
        actor: { type: "system" },
        workspaceId,
        resource: { type: "dataset", id: dataset.slug },
        context: blankInternalEventContext(),
        data: { dataset: { slug: dataset.slug }, automatic: true },
      });
    }
    if (!lookup.config) {
      return {
        dataset: null,
        err: {
          status: 403,
          message: `Forbidden. Dataset ${dataset.slug} does not exist and too many datasets were created automatically. Create it in Settings → Datasets, or send to an existing dataset.`,
        },
      };
    }
    const { enabled, scrub, scrubDetectors, scrubKeys, aiContent, rules } = lookup.config;
    return { dataset: { slug: dataset.slug, settings: { enabled, scrub, scrubDetectors, scrubKeys, aiContent, rules } }, err: null };
  } catch (error) {
    logger.error("Could not load the dataset's ingest rules; using the defaults", { workspaceId, dataset: dataset.slug }, error);
    return { dataset, err: null };
  }
}

export async function checkRateLimit(env: { TOKEN_RATE_LIMITER?: RateLimit }, req: Request): Promise<Response | undefined> {
  if (!env.TOKEN_RATE_LIMITER) return;
  const token = readToken(req);
  if (!token) return;
  const { success } = await env.TOKEN_RATE_LIMITER.limit({ key: token });
  if (!success) return failure({ message: "Slow down." }, 429);
}

export async function checkTelemetryToken(env: ReadTelemetryTokensEnv, req: Request, ctx?: Pick<ExecutionContext, "waitUntil">): Promise<ValidateResult> {
  const secret = readToken(req);
  if (!secret) return { token: null, err: failure({ message: "Unauthorized. Missing ingest token." }, 401) };
  try {
    const token = await verifyTelemetryToken(env, secret, ctx);
    if (!token) return { token: null, err: failure({ message: "Unauthorized. Invalid ingest token." }, 401) };
    return { token, err: null };
  } catch (error) {
    logger.error("Ingest token lookup unavailable", {}, error);
    return { token: null, err: failure({ message: "Ingest authentication temporarily unavailable." }, 503) };
  }
}

export function readToken(req: Request): string | null {
  const { searchParams } = new URL(req.url);
  return searchParams.get(TOKEN_QUERY_PARAM) || req.headers.get(TOKEN_HEADER) || bearer(req) || null;
}

function bearer(req: Request): string | undefined {
  const header = req.headers.get("authorization");
  if (!header) return;
  const [type, token] = header.split(" ");
  if (type?.toLowerCase() !== "bearer") return;
  return token;
}
