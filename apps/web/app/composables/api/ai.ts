import { apiFetch, useWorkspaceUrl } from "~/composables/useApi";
import type { AiBreakdown, AiBreakdownRow, AiConversation, AiOverview, AiPrice, AiScore, AiScoreSummary, AiSpanDetail, AiThread } from "~/utils/ai";
import type { TimeRange } from "~/utils/telemetry/query";

const windowQuery = (range: TimeRange): Record<string, string> => (range.kind === "relative" ? { last: String(range.ms) } : { from: String(range.from), to: String(range.to) });
export const MAX_CONVERSATIONS = 500;

export function useAiApi() {
  const ws = useWorkspaceUrl();
  return {
    overview: (range: TimeRange) => apiFetch<AiOverview>(ws("ai"), { query: windowQuery(range) }),
    breakdown: (range: TimeRange, by: AiBreakdown, limit = 10) =>
      apiFetch<{ rows: AiBreakdownRow[] }>(ws("ai", "/breakdown"), { query: { ...windowQuery(range), by, limit: String(limit) } }).then((response) => response.rows),
    conversations: (range: TimeRange, only: Partial<Record<AiBreakdown, string>> = {}) =>
      apiFetch<{ conversations: AiConversation[] }>(ws("ai", "/conversations"), {
        query: { ...windowQuery(range), ...only, sort: "worst", limit: String(MAX_CONVERSATIONS) },
      }).then((response) => response.conversations),
    // A conversation is read from its first message, however short the page's own range is.
    thread: (target: { conversation: string } | { trace: string }, days: number) =>
      apiFetch<AiThread>(ws("ai", "/thread"), { query: { ...target, last: String(days * 86_400_000) } }),
    span: (traceId: string, spanId: string) => apiFetch<AiSpanDetail>(ws("ai", `/traces/${encodeURIComponent(traceId)}/spans/${encodeURIComponent(spanId)}`)),
    scores: {
      list: (range: TimeRange) => apiFetch<{ scores: AiScore[]; summary: AiScoreSummary[] }>(ws("ai-scores"), { query: windowQuery(range) }),
      about: (target: { conversation: string } | { trace: string }) =>
        apiFetch<{ scores: AiScore[] }>(ws("ai-scores"), { query: { ...target } }).then((response) => response.scores),
      create: (body: { name: string; value: number; comment?: string; conversationId?: string; traceId?: string }) =>
        apiFetch<{ score: AiScore }>(ws("ai-scores"), { method: "POST", body }).then((response) => response.score),
      remove: (id: string) => apiFetch<void>(ws("ai-scores", `/${encodeURIComponent(id)}`), { method: "DELETE" }),
    },
    prices: {
      list: () => apiFetch<{ prices: AiPrice[] }>(ws("ai-prices")).then((response) => response.prices),
      set: (body: Pick<AiPrice, "model" | "input" | "output" | "cacheRead" | "cacheWrite">) => apiFetch<{ price: AiPrice }>(ws("ai-prices"), { method: "PUT", body }),
      remove: (model: string) => apiFetch<void>(ws("ai-prices"), { method: "DELETE", query: { model } }),
    },
  };
}
