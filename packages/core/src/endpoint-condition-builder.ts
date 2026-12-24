import { conditionProblem, type Operand, parseCondition } from "./endpoint-conditions";

// Conditions as the endpoint form's builder shows them: a field, an operation and a value. They are stored as
// text (endpoint-conditions.ts), so what the API or the MCP server wrote opens here too. Text the builder has no
// parts for (two fields compared with each other, say) reads as null and is kept as it is.

export const CONDITION_FIELDS = ["status", "response_time", "body", "json", "json_length", "connected"] as const;
export type ConditionField = (typeof CONDITION_FIELDS)[number];

export const CONDITION_FIELD_LABELS: Record<ConditionField, string> = {
  status: "Status code",
  response_time: "Response time (ms)",
  body: "Body",
  json: "JSON field",
  json_length: "JSON field length",
  connected: "Answered",
};

export const CONDITION_OPERATION_LABELS = {
  eq: "equals",
  neq: "does not equal",
  gt: "is above",
  gte: "is at or above",
  lt: "is below",
  lte: "is at or below",
  in: "is one of",
  not_in: "is not one of",
  contains: "contains",
  not_contains: "does not contain",
  starts_with: "starts with",
  ends_with: "ends with",
  matches: "matches pattern",
  not_matches: "does not match pattern",
  is_empty: "is empty",
  is_not_empty: "is not empty",
  exists: "exists",
  not_exists: "does not exist",
} as const;
export type ConditionOperation = keyof typeof CONDITION_OPERATION_LABELS;

const COMPARISONS = ["eq", "neq", "gt", "gte", "lt", "lte"] as const;
const TEXT = ["contains", "not_contains", "starts_with", "ends_with", "matches", "not_matches", "is_empty", "is_not_empty"] as const;
export const CONDITION_OPERATIONS: Record<ConditionField, readonly ConditionOperation[]> = {
  status: [...COMPARISONS, "in", "not_in"],
  response_time: ["lt", "lte", "gt", "gte"],
  body: ["contains", "not_contains", "eq", "neq", "starts_with", "ends_with", "matches", "not_matches", "is_empty", "is_not_empty"],
  json: [...COMPARISONS, "in", "not_in", ...TEXT, "exists", "not_exists"],
  json_length: [...COMPARISONS],
  connected: ["eq"],
};
const VALUELESS = new Set<ConditionOperation>(["is_empty", "is_not_empty", "exists", "not_exists"]);
export const conditionTakesValue = (operation: ConditionOperation) => !VALUELESS.has(operation);
export const conditionTakesPath = (field: ConditionField) => field === "json" || field === "json_length";

export interface ConditionParts {
  field: ConditionField;
  // Where in the JSON body: `status`, `items[0].id`. "" for the other fields.
  path: string;
  operation: ConditionOperation;
  // For "is one of", separated by commas.
  value: string;
}

const SYMBOLS = { eq: "==", neq: "!=", gt: ">", gte: ">=", lt: "<", lte: "<=" } as const;
type Comparison = keyof typeof SYMBOLS;
const isComparison = (operation: ConditionOperation): operation is Comparison => operation in SYMBOLS;

// ---------- parts to text ----------

const QUOTED = /^(".*"|'.*')$/s;
// Quoted when the bare text would be read as something else.
const literal = (value: string) => (value === "" || value !== value.trim() || QUOTED.test(value) || /^(\[|(len|has|any|pat)\()/.test(value) ? `"${value}"` : value);
const listed = (value: string) =>
  value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

// People paste paths as they know them: `status`, `.status`, `$.status`, `[BODY].status`.
function bodyPath(path: string): string {
  const bare = path.trim().replace(/^(\$|\[BODY\])(?=$|[.[])/, "");
  return !bare || bare.startsWith("[") || bare.startsWith(".") ? bare : `.${bare}`;
}

export function writeCondition({ field, path, operation, value }: ConditionParts): string {
  const body = `[BODY]${conditionTakesPath(field) ? bodyPath(path) : ""}`;
  if (operation === "exists" || operation === "not_exists") return `has(${body}) == ${operation === "exists"}`;
  const left = { status: "[STATUS]", response_time: "[RESPONSE_TIME]", connected: "[CONNECTED]", body, json: body, json_length: `len(${body})` }[field];
  if (isComparison(operation)) return `${left} ${SYMBOLS[operation]} ${literal(value)}`;
  const right = {
    in: () => `any(${listed(value).map(literal).join(", ")})`,
    contains: () => `pat(*${value}*)`,
    starts_with: () => `pat(${value}*)`,
    ends_with: () => `pat(*${value})`,
    matches: () => `pat(${value})`,
    is_empty: () => '""',
  };
  const negated = { not_in: "in", not_contains: "contains", not_matches: "matches", is_not_empty: "is_empty" } as const;
  return operation in negated ? `${left} != ${right[negated[operation as keyof typeof negated]]()}` : `${left} == ${right[operation as keyof typeof right]()}`;
}

// ---------- text to parts ----------

const writePath = (path: (string | number)[]) =>
  path
    .map((key) => (typeof key === "number" ? `[${key}]` : /^[^.[\]\s]+$/.test(key) ? `.${key}` : key.includes('"') ? `['${key}']` : `["${key}"]`))
    .join("")
    .replace(/^\./, "");

function readField(left: Operand): Pick<ConditionParts, "field" | "path"> | null {
  if (left.kind === "status" || left.kind === "response_time" || left.kind === "connected") return { field: left.kind, path: "" };
  if (left.kind !== "body") return null;
  const path = writePath(left.path);
  if (left.fn === "len") return { field: "json_length", path };
  return { field: path || left.fn === "has" ? "json" : "body", path };
}

function readPattern(pattern: string, equal: boolean): Pick<ConditionParts, "operation" | "value"> {
  const [before, after] = [pattern.startsWith("*"), pattern.endsWith("*")];
  const inner = pattern.slice(before ? 1 : 0, after ? -1 : undefined);
  if (inner && !inner.includes("*")) {
    if (before && after) return { operation: equal ? "contains" : "not_contains", value: inner };
    if (equal && (before || after)) return { operation: before ? "ends_with" : "starts_with", value: inner };
  }
  return { operation: equal ? "matches" : "not_matches", value: pattern };
}

export function readCondition(text: string): ConditionParts | null {
  try {
    const parsed = parseCondition(text);
    const { left, right, operator } = parsed;
    const field = readField(left);
    if (!field) return null;
    const equal = operator === "==";
    let rest: Pick<ConditionParts, "operation" | "value">;
    if (right.kind === "any") rest = { operation: equal ? "in" : "not_in", value: right.values.join(", ") };
    else if (right.kind === "pattern") rest = readPattern(right.pattern, equal);
    else if (right.kind !== "literal") return null;
    else if (left.kind === "body" && left.fn === "has") rest = { operation: right.value === "true" ? "exists" : "not_exists", value: "" };
    else if (right.value === "" && (equal || operator === "!=")) rest = { operation: equal ? "is_empty" : "is_not_empty", value: "" };
    else rest = { operation: (Object.keys(SYMBOLS) as Comparison[]).find((key) => SYMBOLS[key] === operator) as Comparison, value: right.value };
    const parts = { ...field, ...rest };
    // Only when the parts say exactly what the text does: showing them must never change a check.
    return JSON.stringify(parseCondition(writeCondition(parts))) === JSON.stringify(parsed) ? parts : null;
  } catch {
    return null;
  }
}

// ---------- for people ----------

const NUMBER = /^-?\d+(\.\d+)?$/;

// What the parts still need, in a sentence, or null when they make a condition.
export function partsProblem(parts: ConditionParts): string | null {
  const { field, operation, value } = parts;
  const label = CONDITION_FIELD_LABELS[field];
  if (conditionTakesPath(field) && !parts.path.trim() && field === "json") return "Enter the JSON field to look at.";
  if (conditionTakesValue(operation)) {
    if (!(operation === "in" || operation === "not_in" ? listed(value).length : value.trim())) return `Enter a value for “${label} ${CONDITION_OPERATION_LABELS[operation]}”.`;
    const duration = field === "response_time" && /^\d+(\.\d+)?(ms|s|m|h)$/.test(value.trim());
    const numeric = (isComparison(operation) && operation !== "eq" && operation !== "neq") || field === "json_length" || (field === "status" && isComparison(operation));
    if (numeric && !duration && !NUMBER.test(value.trim())) return `“${label} ${CONDITION_OPERATION_LABELS[operation]}” needs a number.`;
  }
  return conditionProblem(writeCondition(parts));
}

// A condition as the builder words it, "Status code equals 200"; text the builder cannot show, as it is.
export function describeCondition(text: string): string {
  const parts = readCondition(text);
  if (!parts) return text;
  if (parts.field === "connected") return parts.operation === "eq" && parts.value === "true" ? "Answered" : text;
  const label = { status: "Status code", response_time: "Response time", body: "Body", json: parts.path || "Body", json_length: `Length of ${parts.path || "body"}` }[parts.field];
  const value = conditionTakesValue(parts.operation) ? ` ${parts.value}` : "";
  return `${label} ${CONDITION_OPERATION_LABELS[parts.operation]}${value}${parts.field === "response_time" && NUMBER.test(parts.value) ? " ms" : ""}`;
}
