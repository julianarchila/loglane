// Datasets group events and carry the ingest rules applied to them: whether secrets are scrubbed, and an
// ordered list of rules that drop, sample, mask, remove or extract before an event is stored. The same
// types serve the store (D1 is the source of truth), the ingest worker and the UI.

export const DATASET_SLUG_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

// Values that look like secrets, found by shape rather than by key. Emails and IP addresses are personal
// data rather than secrets, so they are off until someone turns them on.
export const SCRUB_DETECTORS = ["jwt", "bearer", "api_key", "card", "email", "ip"] as const;
export type ScrubDetector = (typeof SCRUB_DETECTORS)[number];
export const DEFAULT_SCRUB_DETECTORS: ScrubDetector[] = ["jwt", "bearer", "api_key", "card"];
export const SCRUB_DETECTOR_LABELS: Record<ScrubDetector, string> = {
  jwt: "JSON web tokens",
  bearer: "Bearer and basic credentials",
  api_key: "API keys (AWS, Stripe, GitHub, Slack, OpenAI and similar)",
  card: "Card numbers",
  email: "Email addresses",
  ip: "IP addresses",
};

export const CONDITION_FIELDS = ["service", "type", "level", "message", "name", "attribute"] as const;
export type ConditionField = (typeof CONDITION_FIELDS)[number];
export const CONDITION_FIELD_LABELS: Record<ConditionField, string> = {
  service: "Service",
  type: "Type",
  level: "Level",
  message: "Message",
  name: "Span name",
  attribute: "Attribute",
};

export const CONDITION_OPERATIONS = ["is", "is_not", "one_of", "contains", "not_contains", "starts_with", "regex", "exists", "not_exists"] as const;
export type ConditionOperation = (typeof CONDITION_OPERATIONS)[number];
export const CONDITION_OPERATION_LABELS: Record<ConditionOperation, string> = {
  is: "is",
  is_not: "is not",
  one_of: "is one of",
  contains: "contains",
  not_contains: "does not contain",
  starts_with: "starts with",
  regex: "matches",
  exists: "exists",
  not_exists: "does not exist",
};
export const VALUELESS_OPERATIONS: ReadonlySet<ConditionOperation> = new Set(["exists", "not_exists"]);

export interface RuleCondition {
  field: ConditionField;
  /** The attribute name, for `field: "attribute"`. */
  key?: string;
  operation: ConditionOperation;
  /** One value, or a comma-separated list for `one_of`. */
  value?: string;
}

export const RULE_ACTIONS = ["drop", "sample", "mask", "remove", "extract"] as const;
export type RuleAction = (typeof RULE_ACTIONS)[number];
export const RULE_ACTION_LABELS: Record<RuleAction, string> = {
  drop: "Drop the event",
  sample: "Keep a sample",
  mask: "Mask attributes",
  remove: "Remove attributes",
  extract: "Extract attributes from the message",
};

export interface DatasetRule {
  id: string;
  name: string;
  /** Derived from `disabledAt`: the API takes it on writes, and ingest skips rules where it is false. */
  enabled: boolean;
  /** When the rule was disabled (epoch ms); null or absent while it is enabled. Stored instead of `enabled`. */
  disabledAt?: number | null;
  /** Every condition must match; no conditions matches every event. */
  when: RuleCondition[];
  action: RuleAction;
  /** sample: keep one event in `rate`, the same events of a trace together. */
  rate?: number;
  /** mask, remove: attribute names, where `*` matches any run of characters. */
  keys?: string[];
  /** extract: a regular expression whose named groups become attributes. */
  pattern?: string;
}

export interface DatasetSettings {
  /** A disabled dataset accepts events and drops them. */
  enabled: boolean;
  /** Scrub secrets: values of keys like `password` or `authorization`, and values the detectors find. */
  scrub: boolean;
  scrubDetectors: ScrubDetector[];
  /** More attribute names to mask while scrubbing is on (`*` matches any run of characters); see scrubKeyMatcher. */
  scrubKeys: string[];
  /** Keep the prompts and replies of AI spans. Off, they are removed from the event too; tokens and cost stay. */
  aiContent: boolean;
  rules: DatasetRule[];
}

/** What the ingest worker caches for a dataset. */
export interface DatasetConfig extends DatasetSettings {
  slug: string;
  version: number;
}

export const DEFAULT_DATASET_SETTINGS: DatasetSettings = { enabled: true, scrub: true, scrubDetectors: DEFAULT_SCRUB_DETECTORS, scrubKeys: [], aiContent: true, rules: [] };

export const MAX_RULES = 50;
export const MAX_CONDITIONS = 10;
export const MAX_KEYS = 50;
export const MAX_PATTERN_LENGTH = 500;
export const MAX_SAMPLE_RATE = 1_000_000;
/** Auto-created datasets beyond this many are refused, so a typo in a URL cannot create thousands. */
export const MAX_AUTO_DATASETS = 100;

// Where Loglane writes its own audit trail: every action anyone takes in the workspace, as internal events.
// Made automatically like any dataset, but never refused by the limit above.
export const AUDIT_DATASET = "loglane-audit";

export function defaultDatasetConfig(slug: string): DatasetConfig {
  return { slug, version: 0, ...DEFAULT_DATASET_SETTINGS, scrubDetectors: [...DEFAULT_SCRUB_DETECTORS], scrubKeys: [] };
}

/** `*` matches any run of characters; everything else is literal. Case is ignored. */
export function globToRegExp(glob: string): RegExp {
  const escaped = glob
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${escaped}$`, "i");
}

/** Problems with a rule list, in words a person can act on; empty when the rules can be saved. */
export function ruleProblems(rules: DatasetRule[]): string[] {
  const problems: string[] = [];
  if (rules.length > MAX_RULES) problems.push(`A dataset has at most ${MAX_RULES} rules.`);
  const ids = new Set<string>();
  rules.forEach((rule, index) => {
    const label = rule.name?.trim() ? `“${rule.name.trim()}”` : `Rule ${index + 1}`;
    if (ids.has(rule.id)) problems.push(`${label} has the same id as another rule.`);
    ids.add(rule.id);
    if (rule.when.length > MAX_CONDITIONS) problems.push(`${label} has more than ${MAX_CONDITIONS} conditions.`);
    for (const condition of rule.when) {
      if (condition.field === "attribute" && !condition.key?.trim()) problems.push(`${label} has an attribute condition without an attribute name.`);
      if (!VALUELESS_OPERATIONS.has(condition.operation) && !condition.value?.length) problems.push(`${label} has a condition without a value.`);
      if (condition.operation === "regex" && condition.value) {
        const issue = regexProblem(condition.value);
        if (issue) problems.push(`${label}: ${issue}`);
      }
    }
    switch (rule.action) {
      case "sample":
        if (!Number.isInteger(rule.rate) || (rule.rate ?? 0) < 2 || (rule.rate ?? 0) > MAX_SAMPLE_RATE) problems.push(`${label} must keep one event in 2 to ${MAX_SAMPLE_RATE}.`);
        break;
      case "mask":
      case "remove":
        if (!rule.keys?.length || rule.keys.some((key) => !key.trim())) problems.push(`${label} needs at least one attribute name.`);
        else if (rule.keys.length > MAX_KEYS) problems.push(`${label} has more than ${MAX_KEYS} attribute names.`);
        break;
      case "extract": {
        const issue = rule.pattern ? regexProblem(rule.pattern) : "needs a pattern.";
        if (issue) problems.push(`${label}: ${issue}`);
        else if (!/\(\?<[A-Za-z_][\w]*>/.test(rule.pattern ?? "")) problems.push(`${label}: the pattern needs a named group, like (?<user>\\w+).`);
        break;
      }
    }
  });
  return problems;
}

function regexProblem(pattern: string): string | null {
  if (pattern.length > MAX_PATTERN_LENGTH) return `the pattern is longer than ${MAX_PATTERN_LENGTH} characters.`;
  try {
    new RegExp(pattern);
    return null;
  } catch {
    return `“${pattern}” is not a valid regular expression.`;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const oneOf = <T extends string>(options: readonly T[], value: unknown): value is T => typeof value === "string" && (options as readonly string[]).includes(value);

/** Reads stored rules defensively: anything unreadable is left out rather than failing ingest. */
export function sanitizeRules(value: unknown): DatasetRule[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_RULES).flatMap((raw, index): DatasetRule[] => {
    if (!isRecord(raw) || !oneOf(RULE_ACTIONS, raw.action)) return [];
    const when = (Array.isArray(raw.when) ? raw.when : []).slice(0, MAX_CONDITIONS).flatMap((condition): RuleCondition[] => {
      if (!isRecord(condition) || !oneOf(CONDITION_FIELDS, condition.field) || !oneOf(CONDITION_OPERATIONS, condition.operation)) return [];
      return [
        {
          field: condition.field,
          operation: condition.operation,
          ...(typeof condition.key === "string" && condition.key ? { key: condition.key } : {}),
          ...(typeof condition.value === "string" ? { value: condition.value } : {}),
        },
      ];
    });
    // Stored rules carry `disabledAt`; rules saved before it carry `enabled: false` instead.
    const disabledAt = typeof raw.disabledAt === "number" && Number.isFinite(raw.disabledAt) ? raw.disabledAt : null;
    const rule: DatasetRule = {
      id: typeof raw.id === "string" && raw.id ? raw.id : `rule_${index}`,
      name: typeof raw.name === "string" ? raw.name.slice(0, 120) : "",
      enabled: disabledAt === null && raw.enabled !== false,
      disabledAt,
      when,
      action: raw.action,
    };
    if (typeof raw.rate === "number" && Number.isFinite(raw.rate)) rule.rate = Math.min(MAX_SAMPLE_RATE, Math.max(1, Math.floor(raw.rate)));
    if (Array.isArray(raw.keys)) rule.keys = raw.keys.filter((key): key is string => typeof key === "string" && key.trim() !== "").slice(0, MAX_KEYS);
    if (typeof raw.pattern === "string") rule.pattern = raw.pattern.slice(0, MAX_PATTERN_LENGTH);
    return [rule];
  });
}

export const MAX_SCRUB_KEYS = 100;
export const MAX_SCRUB_KEY_LENGTH = 256;

/** A dataset's extra scrubbed keys, read defensively: trimmed, non-empty, without repeats, at most MAX_SCRUB_KEYS. */
export function sanitizeScrubKeys(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const keys = value.filter((key): key is string => typeof key === "string").map((key) => key.trim().slice(0, MAX_SCRUB_KEY_LENGTH));
  return [...new Set(keys.filter(Boolean))].slice(0, MAX_SCRUB_KEYS);
}

/**
 * Whether an attribute name is one of a dataset's scrubbed keys. A key with a dot or a `*` is matched against
 * the whole name (`http.request.header.x-user-*`); a plain word also matches any one part of a dotted name,
 * as the built-in keys do, so `employee_id` masks `user.employee_id` too. Case is ignored.
 */
export function scrubKeyMatcher(keys: readonly string[]): (name: string) => boolean {
  if (!keys.length) return () => false;
  const whole = keys.map((key) => globToRegExp(key));
  const words = new Set(keys.filter((key) => !key.includes(".") && !key.includes("*")).map((key) => key.toLowerCase()));
  return (name) => whole.some((pattern) => pattern.test(name)) || (words.size > 0 && name.split(".").some((part) => words.has(part.toLowerCase())));
}

export function sanitizeDetectors(value: unknown): ScrubDetector[] {
  if (!Array.isArray(value)) return [...DEFAULT_SCRUB_DETECTORS];
  return SCRUB_DETECTORS.filter((detector) => value.includes(detector));
}
