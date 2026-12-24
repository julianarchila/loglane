import type { AiKind, AiRecord } from "./span";

// Whether a conversation got where it was going. A call that failed and then worked on a retry did no harm; one that
// failed and never worked again did. The API asks the same of Analytics Engine (apps/api/src/ai/sql.ts failuresSql).

type Step = Pick<AiRecord, "kind" | "tool" | "agent" | "startMs" | "error">;

/** What a retry has to repeat to make up for a failure: the same tool or agent, or a call to any model. */
const stepOf = ({ kind, tool, agent }: Step) => (kind === "tool" ? `tool:${tool ?? ""}` : kind === "agent" ? `agent:${agent ?? ""}` : "model");

/** The failed spans after which the same step never succeeded. */
export function unresolvedFailures<T extends Step>(records: readonly T[]): T[] {
  const worked = new Map<string, number>();
  for (const record of records) if (!record.error) worked.set(stepOf(record), Math.max(worked.get(stepOf(record)) ?? 0, record.startMs));
  return records.filter((record) => record.error && record.startMs > (worked.get(stepOf(record)) ?? 0));
}

// An agent fails because something in it did, so the inner step says more.
const CAUSES: readonly AiKind[] = ["tool", "model", "agent"];

/** The one failure that best says why a conversation failed. */
export function mainFailure<T extends { kind: AiKind; at: number }>(failures: readonly T[]): T | null {
  return [...failures].sort((a, b) => CAUSES.indexOf(a.kind) - CAUSES.indexOf(b.kind) || b.at - a.at)[0] ?? null;
}

/** The names under which people's thumbs up and down arrive. */
export const THUMBS_NAMES = ["thumb", "thumbs", "feedback", "user_feedback"] as const;
export const isThumbs = (name: string) => (THUMBS_NAMES as readonly string[]).includes(name.toLowerCase());
/** Down is 0, or -1 from apps that count from -1 to 1. */
export const isThumbsDown = (score: { name: string; value: number }) => isThumbs(score.name) && score.value <= 0;

/** More model calls than this in one trace, and its agent may be going round in circles. */
export const RUNAWAY_CALLS = 50;
