import type { DatasetRule, ScrubDetector } from "@loglane/telemetry/datasets";

export type { ConditionField, ConditionOperation, DatasetRule, RuleAction, RuleCondition, ScrubDetector } from "@loglane/telemetry/datasets";

export interface Dataset {
  id: string;
  slug: string;
  description: string | null;
  enabled: boolean;
  /** When the dataset was disabled (epoch ms); null while it is enabled. */
  disabledAt: number | null;
  scrub: boolean;
  scrubDetectors: ScrubDetector[];
  /** More attribute names to mask while scrubbing is on. */
  scrubKeys: string[];
  /** Whether whole AI prompts and replies are stored. */
  aiContent: boolean;
  rules: DatasetRule[];
  generated: boolean;
  createdBy: string | null;
  lastEditedBy?: string | null;
  createdAt: number;
  updatedAt: number;
  version: number;
}

export type DatasetDraft = Pick<Dataset, "description" | "enabled" | "scrub" | "scrubDetectors" | "scrubKeys" | "aiContent" | "rules">;

export interface RulesPreview {
  kept: boolean;
  stored: { service?: string; level?: string; message?: string; error?: string; sampleInterval: number; attributes: Record<string, string | number> } | null;
}
