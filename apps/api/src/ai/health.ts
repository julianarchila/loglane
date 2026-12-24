import { type AiKind, mainFailure } from "@loglane/telemetry/ai";
import type { WaeExecutor } from "../engine/clients";
import { toNumber } from "../engine/mapping";
import { type AiScope, activeSql, failuresSql, idBatches } from "./sql";

// Which conversations of a window failed and why, and what that says is wrong. The limits are fixed: a list of problems
// that changes its mind about what is normal is hard to trust.

export interface AiFailure {
  kind: AiKind;
  /** The tool, agent or model that failed. */
  name: string;
  error: string;
  at: number;
}
export interface Rating {
  conversationId: string | null;
  traceId: string | null;
  comment: string | null;
  user: string | null;
}
export type RatedDown = Pick<Rating, "comment" | "user">;
export interface FailedRun {
  /** Its conversation, or its trace when it names none. */
  id: string;
  failure: AiFailure | null;
  ratedDown: RatedDown | null;
}
export interface AiHealth {
  /** By runKey. */
  failed: Map<string, FailedRun>;
}

export const runKey = (conversation: unknown, trace: unknown) => (conversation ? `c:${conversation}` : `t:${trace}`);

export async function readHealth(wae: WaeExecutor, scope: AiScope, ratings: readonly Rating[]): Promise<AiHealth> {
  const rated = new Map<string, Rating>();
  // The latest rating comes first and is the one shown.
  for (const rating of ratings) {
    const id = rating.conversationId ?? rating.traceId;
    if (id && !rated.has(id)) rated.set(id, rating);
  }
  const [failures, active] = await Promise.all([
    wae.query(failuresSql(scope)),
    // A rating says nothing about when its conversation took place.
    Promise.all(idBatches([...rated.keys()]).map((ids) => wae.query(activeSql(scope, ids)))),
  ]);
  const byRun = new Map<string, { id: string; failures: AiFailure[] }>();
  for (const row of failures) {
    const key = runKey(row.conversation, row.trace);
    const run = byRun.get(key) ?? { id: String(row.conversation || row.trace), failures: [] };
    byRun.set(key, run);
    const kind = row.kind as AiKind;
    run.failures.push({ kind, name: String((kind === "model" ? row.model : row.step) || kind), error: String(row.error ?? ""), at: toNumber(row.lastError) ?? 0 });
  }
  const failed = new Map<string, FailedRun>();
  for (const [key, run] of byRun) failed.set(key, { id: run.id, failure: mainFailure(run.failures), ratedDown: null });
  for (const row of active.flat()) {
    const rating = rated.get(String(row.conversation)) ?? rated.get(String(row.trace));
    if (!rating) continue;
    const key = runKey(row.conversation, row.trace);
    const run = failed.get(key) ?? { id: String(row.conversation || row.trace), failure: null, ratedDown: null };
    failed.set(key, { ...run, ratedDown: { comment: rating.comment, user: rating.user } });
  }
  return { failed };
}

export type AiProblem =
  /** `conversations` never got past it; 0 when a retry made up for every failure. */
  | { kind: "tool" | "model"; name: string; runs: number; errors: number; errorRate: number; error: string | null; conversations: number }
  | { kind: "agent"; name: string; error: string | null; conversations: number }
  | { kind: "rating"; conversations: number }
  /** Traces with more than RUNAWAY_CALLS model calls; `calls`, `traceId` and `conversationId` are the longest one's. */
  | { kind: "runaway"; conversations: number; calls: number; traceId: string; conversationId: string | null }
  | { kind: "price"; models: string[]; calls: number };

const MIN_ERRORS = 3;
const MIN_ERROR_RATE = 0.05;
const MIN_CONVERSATIONS = 3;

interface Group {
  name: string;
  calls: number;
  errors: number;
  errorRate: number;
  unpricedCalls: number;
}

export function findProblems(found: {
  health: AiHealth;
  tools: readonly Group[];
  models: readonly Group[];
  long: ReadonlyArray<{ traceId: string; conversationId: string | null; calls: number }>;
}): AiProblem[] {
  const runs = [...found.health.failed.values()];
  const because = (kind: AiKind, name: string) => runs.flatMap(({ failure }) => (failure?.kind === kind && failure.name === name ? [failure] : []));
  const failing = (kind: "tool" | "model", groups: readonly Group[]): AiProblem[] =>
    groups
      .filter((group) => group.errors >= MIN_ERRORS && group.errorRate >= MIN_ERROR_RATE)
      .map(({ name, calls, errors, errorRate }) => {
        const causes = because(kind, name);
        return { kind, name, runs: calls, errors, errorRate, error: causes[0]?.error || null, conversations: causes.length };
      });
  const problems = [...failing("tool", found.tools), ...failing("model", found.models)];
  for (const name of new Set(runs.flatMap(({ failure }) => (failure?.kind === "agent" ? [failure.name] : [])))) {
    const causes = because("agent", name);
    if (causes.length >= MIN_CONVERSATIONS) problems.push({ kind: "agent", name, error: causes[0]?.error || null, conversations: causes.length });
  }
  const down = runs.filter((run) => run.ratedDown).length;
  if (down >= MIN_CONVERSATIONS) problems.push({ kind: "rating", conversations: down });
  const [longest] = found.long;
  if (longest) problems.push({ kind: "runaway", conversations: new Set(found.long.map((run) => runKey(run.conversationId, run.traceId))).size, ...longest });
  const hurt = (problem: AiProblem) => ("conversations" in problem ? problem.conversations : 0);
  problems.sort((a, b) => hurt(b) - hurt(a));
  // A missing price breaks a number on this page, not a conversation.
  const unpriced = found.models.filter((model) => model.unpricedCalls > 0);
  if (unpriced.length) problems.push({ kind: "price", models: unpriced.map((model) => model.name), calls: unpriced.reduce((total, model) => total + model.unpricedCalls, 0) });
  return problems;
}
