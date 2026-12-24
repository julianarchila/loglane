import { z } from "@hono/zod-openapi";
import {
  CONDITION_FIELDS,
  CONDITION_OPERATIONS,
  MAX_CONDITIONS,
  MAX_KEYS,
  MAX_PATTERN_LENGTH,
  MAX_RULES,
  MAX_SAMPLE_RATE,
  MAX_SCRUB_KEY_LENGTH,
  MAX_SCRUB_KEYS,
  RULE_ACTIONS,
  SCRUB_DETECTORS,
} from "@loglane/telemetry/datasets";

export const zRuleCondition = z
  .object({
    field: z.enum(CONDITION_FIELDS),
    key: z.string().trim().max(256).optional(),
    operation: z.enum(CONDITION_OPERATIONS),
    value: z.string().max(MAX_PATTERN_LENGTH).optional(),
  })
  .openapi("RuleCondition");

export const zDatasetRule = z
  .object({
    id: z.string().max(128).optional().default(""),
    name: z.string().trim().max(120).default(""),
    enabled: z.boolean().default(true).openapi({ description: "false disables the rule; stored as disabledAt, kept while it stays disabled." }),
    disabledAt: z.number().nullable().optional().openapi({ description: "When the rule was disabled (epoch ms); null while it is enabled. Ignored on writes: enabled decides." }),
    when: z.array(zRuleCondition).max(MAX_CONDITIONS).default([]),
    action: z.enum(RULE_ACTIONS),
    rate: z.number().int().min(2).max(MAX_SAMPLE_RATE).optional(),
    keys: z.array(z.string().trim().min(1).max(256)).max(MAX_KEYS).optional(),
    pattern: z.string().max(MAX_PATTERN_LENGTH).optional(),
  })
  .openapi("DatasetRule", { description: "Drop, sample, mask, remove or extract, for events matching every condition." });

const zScrubKeys = z
  .array(z.string().trim().min(1).max(MAX_SCRUB_KEY_LENGTH))
  .max(MAX_SCRUB_KEYS)
  .openapi({ description: "More attribute names to mask while scrub is on. `*` matches any run of characters; a plain word also matches one part of a dotted name." });

const settings = {
  description: z.string().trim().max(1000).nullable().optional(),
  enabled: z.boolean().optional().openapi({ description: "false disables the dataset (it accepts events and drops them); stored as disabledAt, kept if it is already disabled." }),
  scrub: z.boolean().optional(),
  scrubDetectors: z.array(z.enum(SCRUB_DETECTORS)).optional(),
  scrubKeys: zScrubKeys.optional(),
  aiContent: z
    .boolean()
    .optional()
    .openapi({ description: "Keep the prompts and replies of AI spans (on by default). false removes them before anything is stored; tokens and cost stay." }),
  rules: z.array(zDatasetRule).max(MAX_RULES).optional(),
};

export const zDataset = z
  .object({
    id: z.string(),
    slug: z.string(),
    description: z.string().nullable(),
    enabled: z.boolean().openapi({ description: "Derived: true while disabledAt is null." }),
    disabledAt: z.number().nullable().openapi({ description: "When the dataset was disabled (epoch ms); null while it is enabled." }),
    scrub: z.boolean(),
    scrubDetectors: z.array(z.enum(SCRUB_DETECTORS)),
    scrubKeys: z.array(z.string()),
    aiContent: z.boolean(),
    rules: z.array(zDatasetRule),
    generated: z.boolean(),
    createdBy: z.string().nullable(),
    lastEditedBy: z.string().nullable(),
    createdAt: z.number(),
    updatedAt: z.number(),
    version: z.number(),
  })
  .openapi("Dataset");

export const zCreateDataset = z.object({ slug: z.string().trim().min(1).max(64), ...settings }).openapi("CreateDataset");
export const zEditDataset = z.object({ version: z.number().int().min(1), ...settings }).openapi("EditDataset");

export const zTestDataset = z
  .object({
    event: z.record(z.string(), z.unknown()),
    // The settings to try; the saved ones when left out, so a draft can be tried before it is saved.
    settings: z
      .object({
        enabled: z.boolean(),
        scrub: z.boolean(),
        scrubDetectors: z.array(z.enum(SCRUB_DETECTORS)),
        scrubKeys: zScrubKeys.optional(),
        aiContent: z.boolean().optional(),
        rules: z.array(zDatasetRule).max(MAX_RULES),
      })
      .optional(),
  })
  .openapi("TestDataset");
