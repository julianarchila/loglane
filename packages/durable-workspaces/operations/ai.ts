import { Exception, newId } from "@loglane/core";
import * as logger from "@loglane/core/logger";
import { type AiPriceOverride, aiPricesKvKey, type AiRates, MAX_AI_PRICES, sanitizeAiPrices, THUMBS_NAMES } from "@loglane/telemetry/ai";
import { and, asc, avg, count, desc, eq, gte, inArray, lte, type SQL, sql } from "drizzle-orm";
import type { AiPrice, AiScore, AiScoreSummary } from "../models/ai";
import { aiPrices, aiScores } from "../schemas/ai";
import { getDrizzleClient, type StoreEnv } from "../store";
import { notFound } from "./versioned";

export type { AiPrice, AiScore, AiScoreSummary } from "../models/ai";

export const MAX_SCORES = 500;
// SQLite in a Durable Object takes a hundred bound values in one query.
export const MAX_SCORE_TARGETS = 90;

export interface AiScoreInput {
  name: string;
  value: number;
  comment?: string | null;
  conversationId?: string | null;
  traceId?: string | null;
  spanId?: string | null;
  user?: string | null;
  createdBy: string;
}

export async function createAiScore(env: StoreEnv, params: AiScoreInput): Promise<AiScore> {
  if (!params.conversationId && !params.traceId) throw new Exception("A score needs a conversationId or a traceId.", 400);
  if (params.spanId && !params.traceId) throw new Exception("A score on a span needs its traceId too.", 400);
  const [row] = await getDrizzleClient(env)
    .insert(aiScores)
    .values({
      id: newId("ai_score"),
      name: params.name,
      value: params.value,
      comment: params.comment ?? null,
      conversationId: params.conversationId ?? null,
      traceId: params.traceId ?? null,
      spanId: params.spanId ?? null,
      user: params.user ?? null,
      createdBy: params.createdBy,
      createdAt: Date.now(),
    })
    .returning();
  return row as AiScore;
}

export interface ListAiScoresParams {
  from?: number;
  to?: number;
  name?: string;
  conversationIds?: string[];
  traceIds?: string[];
  limit?: number;
}

const inWindow = ({ from, to, name }: Pick<ListAiScoresParams, "from" | "to" | "name">): SQL[] => [
  ...(from === undefined ? [] : [gte(aiScores.createdAt, from)]),
  ...(to === undefined ? [] : [lte(aiScores.createdAt, to)]),
  ...(name ? [eq(aiScores.name, name)] : []),
];

export async function listAiScores(env: StoreEnv, params: ListAiScoresParams): Promise<AiScore[]> {
  const filters = inWindow(params);
  if (params.conversationIds) filters.push(inArray(aiScores.conversationId, params.conversationIds.slice(0, MAX_SCORE_TARGETS)));
  if (params.traceIds) filters.push(inArray(aiScores.traceId, params.traceIds.slice(0, MAX_SCORE_TARGETS)));
  return getDrizzleClient(env)
    .select()
    .from(aiScores)
    .where(and(...filters))
    .orderBy(desc(aiScores.createdAt), desc(aiScores.id))
    .limit(Math.min(Math.max(params.limit ?? MAX_SCORES, 1), MAX_SCORES));
}

/** The latest thumbs down given since `from`, for the failed conversations of a window: one may be rated after it ended. */
export async function listAiRatedDown(
  env: StoreEnv,
  params: { from: number; limit: number },
): Promise<Pick<AiScore, "conversationId" | "traceId" | "comment" | "user" | "createdAt">[]> {
  return getDrizzleClient(env)
    .select({ conversationId: aiScores.conversationId, traceId: aiScores.traceId, comment: aiScores.comment, user: aiScores.user, createdAt: aiScores.createdAt })
    .from(aiScores)
    .where(and(gte(aiScores.createdAt, params.from), lte(aiScores.value, 0), inArray(sql`lower(${aiScores.name})`, [...THUMBS_NAMES])))
    .orderBy(desc(aiScores.createdAt), desc(aiScores.id))
    .limit(params.limit);
}

export async function summarizeAiScores(env: StoreEnv, params: { from: number; to: number }): Promise<AiScoreSummary[]> {
  const rows = await getDrizzleClient(env)
    .select({ name: aiScores.name, count: count(), average: avg(aiScores.value) })
    .from(aiScores)
    .where(and(...inWindow(params)))
    .groupBy(aiScores.name)
    .orderBy(desc(count()))
    .limit(50);
  return rows.map((row) => ({ name: row.name, count: row.count, average: Number(row.average) }));
}

export async function deleteAiScore(env: StoreEnv, id: string): Promise<AiScore> {
  const [row] = await getDrizzleClient(env).delete(aiScores).where(eq(aiScores.id, id)).returning();
  if (!row) throw notFound("score", id);
  return row;
}

// ---------- prices ----------

export async function listAiPrices(env: StoreEnv): Promise<AiPrice[]> {
  return getDrizzleClient(env).select().from(aiPrices).orderBy(asc(aiPrices.model));
}

export async function setAiPrice(env: StoreEnv, params: AiPriceOverride & { editedBy: string }): Promise<AiPrice> {
  const db = getDrizzleClient(env);
  const [existing] = await db.select({ model: aiPrices.model }).from(aiPrices).where(eq(aiPrices.model, params.model)).limit(1);
  if (!existing) {
    const [held] = await db.select({ value: count() }).from(aiPrices);
    if ((held?.value ?? 0) >= MAX_AI_PRICES) throw new Exception(`A workspace has at most ${MAX_AI_PRICES} prices of its own.`, 400);
  }
  const now = Date.now();
  const rates: Required<AiRates> = { input: params.input, output: params.output, cacheRead: params.cacheRead ?? null, cacheWrite: params.cacheWrite ?? null };
  const [row] = await db
    .insert(aiPrices)
    .values({ model: params.model, ...rates, lastEditedBy: params.editedBy, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({ target: aiPrices.model, set: { ...rates, lastEditedBy: params.editedBy, updatedAt: now } })
    .returning();
  return row as AiPrice;
}

export async function deleteAiPrice(env: StoreEnv, model: string): Promise<void> {
  const rows = await getDrizzleClient(env).delete(aiPrices).where(eq(aiPrices.model, model)).returning({ model: aiPrices.model });
  if (!rows.length) throw notFound("price", model);
}

// Ingest prices calls from a copy in KV, which the api worker rewrites on every change, so a change applies to new
// calls within about a minute and a half. A plain name comes before a pattern, and a longer pattern before a shorter one.
const MEMORY_TTL_MS = 30_000;
const memory = new Map<string, { prices: AiPriceOverride[]; expires: number }>();

export async function publishAiPrices(env: { KV: KVNamespace }, workspaceId: string, prices: AiPrice[]): Promise<void> {
  const specificity = (model: string) => (model.includes("*") ? 0 : 1_000) + model.length;
  const ordered = [...prices].sort((a, b) => specificity(b.model) - specificity(a.model));
  const key = aiPricesKvKey(workspaceId);
  if (ordered.length) await env.KV.put(key, JSON.stringify(ordered.map(({ model, input, output, cacheRead, cacheWrite }) => ({ model, input, output, cacheRead, cacheWrite }))));
  else await env.KV.delete(key);
}

export async function loadAiPrices(env: { KV?: KVNamespace }, workspaceId: string, now = Date.now()): Promise<AiPriceOverride[]> {
  const held = memory.get(workspaceId);
  if (held && held.expires > now) return held.prices;
  if (!env.KV) return [];
  try {
    const prices = sanitizeAiPrices(await env.KV.get(aiPricesKvKey(workspaceId), { type: "json", cacheTtl: 60 }));
    if (memory.size >= 1000) memory.clear();
    memory.set(workspaceId, { prices, expires: now + MEMORY_TTL_MS });
    return prices;
  } catch (error) {
    logger.warn("Could not read the workspace's model prices", { workspaceId }, error);
    return held?.prices ?? [];
  }
}
