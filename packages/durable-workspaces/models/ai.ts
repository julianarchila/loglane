import type { aiPrices, aiScores } from "../schemas/ai";

export type AiScore = typeof aiScores.$inferSelect;
export type AiPrice = typeof aiPrices.$inferSelect;
/** One score name over a window. */
export interface AiScoreSummary {
  name: string;
  count: number;
  average: number;
}
