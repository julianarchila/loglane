import type { DatasetSettings } from "@loglane/telemetry/datasets";
import { entryToLakeRow } from "./lake";
import { processHttpEvents } from "./processors/http";
import { applyDatasetRules, keepsAiContent, removeAiContent } from "./rules";

export interface RulesPreview {
  kept: boolean;
  /** What would be stored, when the event is kept. */
  stored: {
    service?: string;
    level?: string;
    message?: string;
    error?: string;
    sampleInterval: number;
    attributes: Record<string, string | number>;
  } | null;
}

/**
 * Runs one JSON event through what ingest does to it on the events endpoint: parsing, scrubbing and the
 * dataset's rules, then the conversion to a stored row. Nothing is stored. The UI uses it to try rules
 * before saving them.
 */
export async function previewDatasetRules(slug: string, settings: DatasetSettings, event: Record<string, unknown>): Promise<RulesPreview> {
  const dataset = { slug, settings };
  const entries = await processHttpEvents({ source: "http", events: [event], service: typeof event.service === "string" ? event.service : undefined }, dataset);
  const { kept } = applyDatasetRules(settings, entries);
  const entry = kept[0];
  if (!entry) return { kept: false, stored: null };
  if (!keepsAiContent(settings)) removeAiContent(entry);
  entry._customerSampleInterval = entry._customerSampleInterval || 1;
  // The preview stores nothing, so the row needs no workspace.
  const row = entryToLakeRow({ entry, workspaceId: "", dataset: slug, scrub: settings.scrub });
  const attributes: Record<string, string | number> = {};
  row.attrNames.forEach((name, index) => {
    attributes[name] = row.attrValues[index] as string;
  });
  row.numAttrNames.forEach((name, index) => {
    attributes[name] = row.numAttrValues[index] as number;
  });
  // The event's own service, level, message and error keys are kept as attributes too; the preview lists
  // them once, as the columns, unless the attribute holds something else.
  const columns: Record<string, unknown> = { service: row.service, level: row.level, message: row.message, error: row.error };
  for (const [name, value] of Object.entries(columns)) if (value !== undefined && attributes[name] === value) delete attributes[name];
  return { kept: true, stored: { service: row.service, level: row.level, message: row.message, error: row.error, sampleInterval: row.sampleInterval, attributes } };
}
