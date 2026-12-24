import * as logger from "@loglane/core/logger";
import { type DatasetConfig, type DatasetRule, globToRegExp, type RuleCondition, type ScrubDetector, scrubKeyMatcher } from "@loglane/telemetry/datasets";
import { saidBy } from "@loglane/telemetry/ai/products";
import { holdsAiContent, isAiContentKey } from "@loglane/telemetry/ai/span";
import type { Entry } from "@loglane/telemetry/models";
import { isBlockedName } from "@loglane/telemetry/operations";

// A dataset's ingest rules, applied to each event after it is parsed and before it is stored. Rules run in
// order: a drop, or a sample that leaves the event out, ends the list for that event. Secret values found
// by the detectors are scrubbed last, so attributes a rule extracted are scrubbed too.

// Patterns only look at the start of long text, so a single huge message cannot stall ingest.
const MAX_SCAN_CHARS = 16 * 1024;
const MASK = "*".repeat(16);

type Scalar = string | number | boolean;

// ---------- reading an event ----------

function sourceObject(entry: Entry): Record<string, unknown> | null {
  return entry._source && typeof entry._source === "object" ? entry._source : null;
}

function attribute(entry: Entry, key: string): unknown {
  const source = sourceObject(entry);
  if (source && key in source) return source[key];
  return key.startsWith("_") ? undefined : entry[key];
}

function message(entry: Entry): string | undefined {
  if (entry._message) return entry._message;
  if (entry._error) return entry._error;
  return typeof entry._source === "string" ? entry._source : undefined;
}

function fieldValue(entry: Entry, condition: RuleCondition): unknown {
  switch (condition.field) {
    case "service":
      return entry._service;
    case "type":
      return entry._type;
    case "level":
      return entry._logLevel;
    case "message":
      return message(entry);
    case "name":
      return entry._spanName;
    case "attribute":
      return condition.key ? attribute(entry, condition.key) : undefined;
  }
}

// ---------- matching ----------

const regexCache = new Map<string, RegExp | null>();
function cachedRegex(pattern: string, flags = ""): RegExp | null {
  const key = `${flags}/${pattern}`;
  if (!regexCache.has(key)) {
    if (regexCache.size > 500) regexCache.clear();
    try {
      regexCache.set(key, new RegExp(pattern, flags));
    } catch {
      // Saved rules are validated; a pattern that still fails never matches rather than failing ingest.
      regexCache.set(key, null);
    }
  }
  return regexCache.get(key) ?? null;
}

export function conditionMatches(entry: Entry, condition: RuleCondition): boolean {
  const raw = fieldValue(entry, condition);
  const present = raw !== undefined && raw !== null && raw !== "";
  if (condition.operation === "exists") return present;
  if (condition.operation === "not_exists") return !present;
  const text = present ? String(raw) : "";
  const expected = condition.value ?? "";
  switch (condition.operation) {
    case "is":
      return present && text === expected;
    case "is_not":
      return text !== expected;
    case "one_of":
      return present && expected.split(",").some((option) => option.trim() === text);
    case "contains":
      return present && text.toLowerCase().includes(expected.toLowerCase());
    case "not_contains":
      return !text.toLowerCase().includes(expected.toLowerCase());
    case "starts_with":
      return present && text.startsWith(expected);
    case "regex":
      return present && (cachedRegex(expected)?.test(text.slice(0, MAX_SCAN_CHARS)) ?? false);
  }
}

export const ruleMatches = (entry: Entry, rule: DatasetRule) => rule.when.every((condition) => conditionMatches(entry, condition));

// The same traces are kept whichever event of them arrives, and in whichever request.
export function sampleBucket(value: string, rate: number): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % rate;
}

// ---------- changing an event ----------

/** Each attribute name of the event: the parsed source's keys and the event's own non-underscore keys. */
function attributeKeys(entry: Entry): Array<{ key: string; inSource: boolean }> {
  const keys: Array<{ key: string; inSource: boolean }> = [];
  const source = sourceObject(entry);
  if (source) for (const key of Object.keys(source)) keys.push({ key, inSource: true });
  for (const key of Object.keys(entry)) if (!key.startsWith("_")) keys.push({ key, inSource: false });
  return keys;
}

// The columns an adapter filled from an attribute (`_url` from http.url, `_message` from message). Editing the
// attribute edits the copy too, or the value would still be stored. They are matched by value, since the
// attribute it came from depends on the adapter; `_service` only by name, as another attribute can hold the
// same short word.
const COPIED_FIELDS = ["_message", "_error", "_url", "_path", "_spanName", "_transactionName", "_requestId"] as const;
const SERVICE_KEYS: ReadonlySet<string> = new Set(["service", "service.name"]);

function editCopies(entry: Entry, key: string, before: unknown, after: unknown) {
  if (before === undefined || before === null || before === "") return;
  const text = String(before);
  for (const field of COPIED_FIELDS) {
    if (entry[field] !== text) continue;
    // An error without its text is still an error.
    entry[field] = after === undefined ? (field === "_error" ? MASK : undefined) : String(after);
  }
  // A transaction's name can be made of several attributes.
  if (text.length >= 4 && entry._transactionName?.includes(text)) entry._transactionName = entry._transactionName.replaceAll(text, () => String(after ?? ""));
  if (SERVICE_KEYS.has(key) && entry._service === text) entry._service = after === undefined ? undefined : String(after);
}

function editAttributes(entry: Entry, globs: string[], edit: (value: unknown) => unknown | undefined) {
  const patterns = globs.map((glob) => globToRegExp(glob.trim()));
  const source = sourceObject(entry);
  for (const { key, inSource } of attributeKeys(entry)) {
    if (!patterns.some((pattern) => pattern.test(key))) continue;
    const target = inSource && source ? source : (entry as Record<string, unknown>);
    const before = target[key];
    const next = edit(before);
    editCopies(entry, key, before, next);
    if (next === undefined) delete target[key];
    else target[key] = next;
  }
}

// ---------- prompts and replies ----------

/** Whether a dataset keeps what was said to and by its models. Without its settings (they could not be read) nothing has looked for secrets and it may have said no, so it does not. */
export function keepsAiContent(settings: { aiContent?: boolean } | undefined): boolean {
  return settings !== undefined && settings.aiContent !== false;
}

/** Removes what was said to and by a model from an event of any kind. */
export function removeAiContent(entry: Entry) {
  const said = saidBy(sourceObject(entry) ?? (entry as Record<string, unknown>));
  const remove = (target: Record<string, unknown>, path: string) => {
    for (const [key, value] of Object.entries(target)) {
      if (!path && target === entry && key.startsWith("_")) continue;
      if (holdsAiContent(path + key) || said?.(path + key)) {
        editCopies(entry, key, value, undefined);
        delete target[key];
      } else if (value && typeof value === "object" && !Array.isArray(value)) remove(value as Record<string, unknown>, `${path}${key}.`);
    }
  };
  const source = sourceObject(entry);
  if (source) remove(source, "");
  remove(entry, "");
}

function maskValue(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  return MASK.slice(0, Math.max(1, Math.min(MASK.length, String(value).length)));
}

function extract(entry: Entry, pattern: string) {
  const text = message(entry);
  if (!text) return;
  const groups = cachedRegex(pattern)?.exec(text.slice(0, MAX_SCAN_CHARS))?.groups;
  if (!groups) return;
  const source = sourceObject(entry);
  for (const [key, value] of Object.entries(groups)) {
    if (value === undefined || key.startsWith("_")) continue;
    const numeric = /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : value;
    if (source) source[key] = numeric;
    else entry[key] = numeric;
  }
}

// ---------- secret detectors ----------

function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = digits.charCodeAt(i) - 48;
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

// `eyJ…` can start again at every hyphen of a run, and each start would read the run to its end. When the first start in
// a run is not a token, no later one in it is.
function replaceJwts(text: string): string {
  const start = /\beyJ/g;
  const token = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/y;
  const run = /[A-Za-z0-9_-]*/y;
  let out = "";
  let done = 0;
  for (let found = start.exec(text); found; found = start.exec(text)) {
    token.lastIndex = run.lastIndex = found.index;
    if (token.test(text)) {
      out += `${text.slice(done, found.index)}[REDACTED:jwt]`;
      done = start.lastIndex = token.lastIndex;
    } else {
      run.test(text);
      start.lastIndex = run.lastIndex;
    }
  }
  return done ? out + text.slice(done) : text;
}

// Found by the @, then read backwards: a long word without one is never read from each of its letters.
function replaceEmails(text: string): string {
  const domain = /@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
  let out = "";
  let done = 0;
  for (let found = domain.exec(text); found; found = domain.exec(text)) {
    let start = found.index;
    while (start > done && /[A-Za-z0-9._%+-]/.test(text[start - 1] as string)) start--;
    if (start === found.index) continue;
    out += `${text.slice(done, start)}[REDACTED:email]`;
    done = domain.lastIndex;
  }
  return done ? out + text.slice(done) : text;
}

// Each reads a text in time that grows with its length alone, so a prompt can be scanned whole.
const DETECTORS: Record<ScrubDetector, (text: string) => string> = {
  jwt: replaceJwts,
  // The space between the two can be written as an escape, in JSON that was cut short or quoted in a sentence.
  bearer: (text) => text.replace(/\b(Bearer|Basic|Token)(?:\s|\\+(?:[nrt]|u00(?:0[9ad]|20)))+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [REDACTED:credential]"),
  api_key: (text) =>
    text.replace(
      /\b(?:AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|[sr]k_(?:live|test)_[0-9A-Za-z]{16,}|whsec_[0-9A-Za-z]{16,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|xox[abposr]-[A-Za-z0-9-]{10,}|sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{35}|glpat-[A-Za-z0-9_-]{20,}|cfat_[A-Za-z0-9_-]{20,})\b/g,
      "[REDACTED:api_key]",
    ),
  card: (text) =>
    text.replace(/\b\d(?:[ -]?\d){12,18}\b/g, (match) => {
      const digits = match.replace(/[ -]/g, "");
      return digits.length >= 13 && digits.length <= 19 && luhn(digits) ? "[REDACTED:card]" : match;
    }),
  email: replaceEmails,
  ip: (text) =>
    text.replace(/\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g, "[REDACTED:ip]").replace(/\b(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}\b/gi, "[REDACTED:ip]"),
};

const detect = (text: string, detectors: readonly ScrubDetector[]) => detectors.reduce((scrubbed, detector) => DETECTORS[detector](scrubbed), text);

export function scrubText(text: string, detectors: readonly ScrubDetector[]): string {
  if (text.length < 6) return text;
  const head = text.length > MAX_SCAN_CHARS ? text.slice(0, MAX_SCAN_CHARS) : text;
  const scrubbed = detect(head, detectors);
  return scrubbed === head ? text : scrubbed + text.slice(head.length);
}

const MAX_JSON_DEPTH = 32;

interface ContentScrub {
  detectors: readonly ScrubDetector[];
  blocked: (name: string) => boolean;
}

// What was said, scrubbed as it reads and not as it is escaped: JSON is decoded first, and so is JSON inside it, as tool
// arguments often are. `{"password": "…"}` is masked by its name, as an attribute of that name is.
function scrubSaid(value: unknown, scrub: ContentScrub, depth = 0): unknown {
  if (typeof value === "string") return scrubSaidText(value, scrub, depth);
  if (typeof value === "number") {
    const text = String(value);
    const scrubbed = detect(text, scrub.detectors);
    return scrubbed === text ? value : scrubbed;
  }
  if (!value || typeof value !== "object") return value;
  if (depth >= MAX_JSON_DEPTH) return detect(JSON.stringify(value), scrub.detectors);
  if (Array.isArray(value)) return value.map((item) => scrubSaid(item, scrub, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => {
      const scalar = typeof item === "string" || typeof item === "number";
      return [detect(name, scrub.detectors), scalar && scrub.blocked(name) ? maskValue(item) : scrubSaid(item, scrub, depth + 1)];
    }),
  );
}

/** Prompts and replies are kept whole, so they are scanned whole. */
function scrubSaidText(text: string, scrub: ContentScrub, depth = 0): string {
  let said = text;
  const first = /\S/.exec(text)?.[0];
  if (depth < MAX_JSON_DEPTH && (first === "{" || first === "[" || first === '"')) {
    try {
      const parsed: unknown = JSON.parse(text);
      const after = JSON.stringify(scrubSaid(parsed, scrub, depth + 1));
      // Left as it was written unless something in it was a secret.
      if (after !== JSON.stringify(parsed)) said = after;
    } catch {
      // Not JSON, or not all of it.
    }
  }
  return detect(said, scrub.detectors);
}

// The event's own text columns. Ids and the service name are left alone: a long number in one can pass for a card.
const SCRUBBED_FIELDS = ["_message", "_error", "_url", "_path", "_spanName", "_transactionName"] as const;

function scrubEntry(entry: Entry, content: ContentScrub) {
  const { detectors } = content;
  const scrub = (value: unknown) => (typeof value === "string" ? scrubText(value, detectors) : value);
  for (const field of SCRUBBED_FIELDS) if (entry[field]) entry[field] = scrubText(entry[field], detectors);
  if (typeof entry._source === "string") entry._source = scrubText(entry._source, detectors);
  const source = sourceObject(entry);
  const said = source && saidBy(source);
  if (source) for (const key of Object.keys(source)) source[key] = isAiContentKey(key) || said?.(key) ? scrubSaid(source[key], content) : scrub(source[key]);
  for (const key of Object.keys(entry)) if (!key.startsWith("_")) entry[key] = scrub(entry[key]);
}

// The values of a dataset's own scrubbed keys, masked like the built-in ones (password, token…).
function maskScrubKeys(entry: Entry, matches: (name: string) => boolean) {
  const source = sourceObject(entry);
  for (const { key, inSource } of attributeKeys(entry)) {
    if (!matches(key)) continue;
    const target = inSource && source ? source : (entry as Record<string, unknown>);
    const before = target[key];
    target[key] = maskValue(before);
    editCopies(entry, key, before, target[key]);
  }
}

// ---------- applying a dataset ----------

export interface RulesOutcome {
  kept: Entry[];
  dropped: number;
}

/** Runs a dataset's rules and scrubbing over parsed events, changing the kept ones in place. */
// `scrubKeys` is optional: settings cached before it existed have none.
export function applyDatasetRules(
  config: Pick<DatasetConfig, "enabled" | "scrub" | "scrubDetectors" | "rules"> & { scrubKeys?: readonly string[] },
  entries: Entry[],
): RulesOutcome {
  if (!config.enabled) return { kept: [], dropped: entries.length };
  const rules = config.rules.filter((rule) => rule.enabled);
  const detectors = config.scrub ? config.scrubDetectors : [];
  const keys = config.scrub ? (config.scrubKeys ?? []) : [];
  if (!rules.length && !config.scrub) return { kept: entries, dropped: 0 };
  const scrubbedKey = scrubKeyMatcher(keys);

  const kept: Entry[] = [];
  for (const entry of entries) {
    try {
      if (applyRules(rules, entry)) {
        if (keys.length) maskScrubKeys(entry, scrubbedKey);
        if (config.scrub) scrubEntry(entry, { detectors, blocked: (name) => isBlockedName(name) || scrubbedKey(name) });
        kept.push(entry);
      }
    } catch (error) {
      // A rule that throws keeps the event as it is: losing data silently would be worse.
      logger.error("Dataset rule failed", { dataset: entry._dataset }, error);
      // Its prompts may not have been scrubbed.
      removeAiContent(entry);
      kept.push(entry);
    }
  }
  return { kept, dropped: entries.length - kept.length };
}

/** Applies the rules to one event; false when the event is left out. */
function applyRules(rules: DatasetRule[], entry: Entry): boolean {
  for (const rule of rules) {
    if (!ruleMatches(entry, rule)) continue;
    switch (rule.action) {
      case "drop":
        return false;
      case "sample": {
        const rate = Math.max(1, Math.floor(rule.rate ?? 1));
        if (sampleBucket(entry._traceId || entry._insertId || String(entry._timestamp), rate) !== 0) return false;
        // Counts read from a sampled event stand for the events left out.
        entry._customerSampleInterval = (entry._customerSampleInterval || 1) * rate;
        break;
      }
      case "mask":
        editAttributes(entry, rule.keys ?? [], maskValue);
        break;
      case "remove":
        editAttributes(entry, rule.keys ?? [], () => undefined);
        break;
      case "extract":
        if (rule.pattern) extract(entry, rule.pattern);
        break;
    }
  }
  return true;
}

export type { Scalar };
