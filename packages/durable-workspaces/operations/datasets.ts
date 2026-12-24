import { Exception, newId } from "@loglane/core";
import {
  DATASET_SLUG_PATTERN,
  type DatasetConfig,
  type DatasetRule,
  DEFAULT_SCRUB_DETECTORS,
  AUDIT_DATASET,
  MAX_AUTO_DATASETS,
  ruleProblems,
  type ScrubDetector,
  sanitizeDetectors,
  sanitizeRules,
  sanitizeScrubKeys,
} from "@loglane/telemetry/datasets";
import { and, asc, count, eq, isNull, sql } from "drizzle-orm";
import { getDrizzleClient, type StoreEnv } from "../store";
import type { Dataset, DatasetRow } from "../models/datasets";
import { datasets } from "../schemas/datasets";
import { disabledAtOnCreate, disabledAtOnUpdate, notFound, versionConflict, withoutSoftDelete } from "./versioned";

export type { Dataset } from "../models/datasets";

export function toDataset(row: DatasetRow): Dataset {
  return {
    ...withoutSoftDelete(row),
    enabled: row.disabledAt === null,
    rules: sanitizeRules(row.rules),
    scrubDetectors: sanitizeDetectors(row.scrubDetectors),
    scrubKeys: sanitizeScrubKeys(row.scrubKeys),
  };
}

export function toDatasetConfig(dataset: Dataset): DatasetConfig {
  return {
    slug: dataset.slug,
    version: dataset.version,
    enabled: dataset.enabled,
    scrub: dataset.scrub,
    scrubDetectors: dataset.scrubDetectors,
    scrubKeys: dataset.scrubKeys,
    aiContent: dataset.aiContent,
    rules: dataset.rules,
  };
}

export function normalizeSlug(slug: string): string {
  const normalized = slug.trim().toLowerCase();
  if (!DATASET_SLUG_PATTERN.test(normalized))
    throw new Exception("A dataset name is 1 to 64 letters, digits, dots, dashes or underscores, starting with a letter or digit.", 400, { slug });
  return normalized;
}

function assertRules(rules: DatasetRule[]) {
  const problems = ruleProblems(rules);
  if (problems.length) throw new Exception(problems[0] as string, 400, { code: "invalid_rules", problems });
}

// Rules without an id (new in the editor) get one, so the UI can tell them apart across saves.
const withIds = (rules: DatasetRule[]) => rules.map((rule) => (rule.id ? rule : { ...rule, id: newId("dataset_rule") }));

/** A rule as stored: `disabledAt` (when it was disabled) instead of `enabled`. */
export type StoredDatasetRule = Omit<DatasetRule, "enabled" | "disabledAt"> & { disabledAt?: number };

// `enabled` decides; a rule that was already disabled keeps the time it was first disabled.
export function toStoredRules(rules: DatasetRule[], previous: DatasetRule[], now: number): StoredDatasetRule[] {
  const before = new Map(previous.map((rule) => [rule.id, rule]));
  return rules.map(({ enabled, disabledAt: _disabledAt, ...rule }) => {
    if (enabled !== false) return rule;
    const earlier = before.get(rule.id);
    return { ...rule, disabledAt: earlier && !earlier.enabled && typeof earlier.disabledAt === "number" ? earlier.disabledAt : now };
  });
}

// Drizzle wraps the driver's error, so the constraint message may be on the cause.
const isUniqueViolation = (error: unknown) => {
  const { message, cause } = (error ?? {}) as { message?: string; cause?: { message?: string } };
  return /UNIQUE constraint failed/i.test(`${message ?? error} ${cause?.message ?? ""}`);
};

// Deleted datasets keep their rows (deleted_at set) and are invisible to every read, ingest included.
const live = isNull(datasets.deletedAt);

export async function listDatasets(env: StoreEnv): Promise<Dataset[]> {
  const rows = await getDrizzleClient(env).select().from(datasets).where(live).orderBy(asc(datasets.slug));
  return rows.map(toDataset);
}

export async function getDataset(env: StoreEnv, slug: string): Promise<Dataset | null> {
  const [row] = await getDrizzleClient(env)
    .select()
    .from(datasets)
    .where(and(eq(datasets.slug, slug.toLowerCase()), live))
    .limit(1);
  return row ? toDataset(row) : null;
}

export interface DatasetInput {
  description?: string | null;
  enabled?: boolean;
  scrub?: boolean;
  scrubDetectors?: ScrubDetector[];
  scrubKeys?: string[];
  aiContent?: boolean;
  rules?: DatasetRule[];
}

export async function createDataset(env: StoreEnv, params: DatasetInput & { slug: string; createdBy?: string | null }): Promise<Dataset> {
  const slug = normalizeSlug(params.slug);
  const rules = withIds(params.rules ?? []);
  assertRules(rules);
  const now = Date.now();
  try {
    const [row] = await getDrizzleClient(env)
      .insert(datasets)
      .values({
        id: newId("dataset"),
        slug,
        description: params.description ?? null,
        disabledAt: disabledAtOnCreate(params.enabled, now),
        scrub: params.scrub ?? true,
        scrubDetectors: params.scrubDetectors ?? DEFAULT_SCRUB_DETECTORS,
        scrubKeys: sanitizeScrubKeys(params.scrubKeys),
        aiContent: params.aiContent ?? true,
        rules: toStoredRules(rules, [], now),
        generated: false,
        createdBy: params.createdBy ?? null,
        lastEditedBy: params.createdBy ?? null,
        createdAt: now,
        updatedAt: now,
        version: 1,
      })
      .returning();
    return toDataset(row as DatasetRow);
  } catch (error) {
    if (isUniqueViolation(error)) throw new Exception(`There is already a dataset named ${slug}.`, 409, { code: "name_taken", slug });
    throw error;
  }
}

export type EnsureResult = { dataset: Dataset; created: boolean } | { dataset: null; reason: "limit" };

/**
 * The dataset an event names, created with the defaults the first time. Auto-created datasets stop at
 * MAX_AUTO_DATASETS, so a typo in a URL cannot create thousands; datasets made in the UI do not count.
 */
export async function ensureDataset(env: StoreEnv, rawSlug: string): Promise<EnsureResult> {
  const slug = normalizeSlug(rawSlug);
  const existing = await getDataset(env, slug);
  if (existing) return { dataset: existing, created: false };
  const db = getDrizzleClient(env);
  const [generated] = await db
    .select({ value: count() })
    .from(datasets)
    .where(and(eq(datasets.generated, true), live));
  if (slug !== AUDIT_DATASET && (generated?.value ?? 0) >= MAX_AUTO_DATASETS) return { dataset: null, reason: "limit" };
  const now = Date.now();
  // Two requests may create it at once; the second insert is ignored and both read the same row. No
  // conflict target: the slug's unique index is partial (deleted rows do not count), and SQLite only
  // matches a partial index to a target that repeats its WHERE.
  await db
    .insert(datasets)
    .values({
      id: newId("dataset"),
      slug,
      scrub: true,
      scrubDetectors: DEFAULT_SCRUB_DETECTORS,
      rules: [],
      generated: true,
      // Made by ingest, not a person: no creator or editor until someone edits it.
      createdBy: null,
      lastEditedBy: null,
      createdAt: now,
      updatedAt: now,
      version: 1,
    })
    .onConflictDoNothing();
  const dataset = await getDataset(env, slug);
  if (!dataset) throw new Exception("The dataset could not be created.", 500, { slug });
  return { dataset, created: true };
}

export async function updateDataset(env: StoreEnv, rawSlug: string, params: DatasetInput & { version: number; editedBy?: string | null }): Promise<Dataset> {
  const slug = rawSlug.toLowerCase();
  const now = Date.now();
  const set: Partial<typeof datasets.$inferInsert> = { updatedAt: now };
  if (params.description !== undefined) set.description = params.description;
  const disabledAt = disabledAtOnUpdate(params.enabled, datasets.disabledAt, now);
  if (params.scrub !== undefined) set.scrub = params.scrub;
  if (params.scrubDetectors !== undefined) set.scrubDetectors = sanitizeDetectors(params.scrubDetectors);
  if (params.scrubKeys !== undefined) set.scrubKeys = sanitizeScrubKeys(params.scrubKeys);
  if (params.aiContent !== undefined) set.aiContent = params.aiContent;
  if (params.editedBy !== undefined) set.lastEditedBy = params.editedBy;
  if (params.rules !== undefined) {
    const rules = withIds(params.rules);
    assertRules(rules);
    // Only read the saved rules when a disabled rule may need its earlier disabledAt kept.
    const previous = rules.some((rule) => rule.enabled === false) ? ((await getDataset(env, slug))?.rules ?? []) : [];
    set.rules = toStoredRules(rules, previous, now);
  }
  const db = getDrizzleClient(env);
  const [row] = await db
    .update(datasets)
    .set({ ...set, ...(disabledAt === undefined ? {} : { disabledAt }), version: sql`${datasets.version} + 1` })
    .where(and(eq(datasets.slug, slug), eq(datasets.version, params.version), live))
    .returning();
  if (row) return toDataset(row);
  const [current] = await db
    .select({ version: datasets.version })
    .from(datasets)
    .where(and(eq(datasets.slug, slug), live))
    .limit(1);
  if (!current) throw notFound("dataset", slug);
  throw versionConflict("dataset", slug, current.version);
}

/**
 * Forgets a dataset's settings (soft: the row stays with deleted_at set). Events already stored stay; the
 * next event that names it starts over with the defaults, as a new row. The caller also removes it from
 * KV (unpublishDatasetConfig) so ingest stops using the old settings.
 */
export async function deleteDataset(env: StoreEnv, rawSlug: string, deletedBy?: string | null): Promise<void> {
  const rows = await getDrizzleClient(env)
    .update(datasets)
    .set({ deletedAt: Date.now(), deletedBy: deletedBy ?? null, ...(deletedBy !== undefined && { lastEditedBy: deletedBy }) })
    .where(and(eq(datasets.slug, rawSlug.toLowerCase()), live))
    .returning({ id: datasets.id });
  if (rows.length === 0) throw notFound("dataset", rawSlug);
}
export * from "./dataset-config";
