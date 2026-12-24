import { index, integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

// How good an answer was, as a person or a program judged it: a number with a name, on a conversation, a trace or one
// span of it. Scores are written once and deleted for good.
export const aiScores = sqliteTable(
  "ai_scores",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    value: real("value").notNull(),
    comment: text("comment"),
    conversationId: text("conversation_id"),
    traceId: text("trace_id"),
    spanId: text("span_id"),
    // The end user whose judgement it is, as the sender names them.
    user: text("user"),
    createdBy: text("created_by").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("ai_scores_created_idx").on(table.createdAt),
    index("ai_scores_conversation_idx").on(table.conversationId, table.createdAt),
    index("ai_scores_trace_idx").on(table.traceId, table.createdAt),
  ],
);

// A workspace's own model prices, in US dollars per million tokens. Ingest reads them from KV (see operations/ai.ts).
export const aiPrices = sqliteTable("ai_prices", {
  // A model's name, or a pattern where `*` matches any run of characters.
  model: text("model").primaryKey(),
  input: real("input").notNull(),
  output: real("output").notNull(),
  cacheRead: real("cache_read"),
  cacheWrite: real("cache_write"),
  lastEditedBy: text("last_edited_by").notNull(),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});
