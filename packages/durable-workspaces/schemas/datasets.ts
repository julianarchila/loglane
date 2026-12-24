import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { lenientJson } from "./json";

// Datasets and their ingest rules. This table, in the workspace's object, is the source of truth; the ingest
// worker reads a dataset through its own memory, the edge cache and KV, in that order (see
// operations/dataset-config.ts), and the api worker refreshes KV on every write.
// A dataset an event names for the first time is created with the defaults (`generated`).
export const datasets = sqliteTable(
  "datasets",
  {
    id: text("id").primaryKey(),
    slug: text("slug").notNull(),
    description: text("description"),
    // When the dataset was disabled; null while it is enabled. A disabled dataset accepts events and drops them.
    disabledAt: integer("disabled_at"),
    scrub: integer("scrub", { mode: "boolean" }).notNull().default(true),
    scrubDetectors: lenientJson("scrub_detectors").notNull(),
    // More attribute names to mask while scrubbing is on (string[]); null on rows from before it existed.
    scrubKeys: lenientJson("scrub_keys"),
    // Whether the prompts and replies of AI spans are kept.
    aiContent: integer("ai_content", { mode: "boolean" }).notNull().default(true),
    rules: lenientJson("rules").notNull(),
    generated: integer("generated", { mode: "boolean" }).notNull().default(false),
    // User ids: who created the row and who changed it last (the creator until someone edits it).
    createdBy: text("created_by"),
    lastEditedBy: text("last_edited_by"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    version: integer("version").notNull().default(1),
    // Deletes are soft: the row stays, set here, and every read (ingest included) leaves it out.
    deletedAt: integer("deleted_at"),
    deletedBy: text("deleted_by"),
  },
  (table) => [
    // Partial, so a deleted dataset's slug can be created again (by hand or by the next event naming it).
    uniqueIndex("datasets_slug_unique").on(table.slug).where(sql`${table.deletedAt} IS NULL`),
    index("datasets_generated_idx").on(table.generated),
    check("datasets_slug_check", sql`${table.slug} = lower(${table.slug})`),
  ],
);
