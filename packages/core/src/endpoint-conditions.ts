// The conditions an endpoint check must meet, in Gatus's syntax (github.com/TwiN/gatus#conditions), shared by
// the api worker, which evaluates them, and the endpoint form, whose builder reads and writes them:
//
//   [STATUS] == 200              [STATUS] == any(200, 204)      [RESPONSE_TIME] < 500
//   [BODY].status == UP          [BODY].items[0].id == 1        [BODY]["a.b"] == ok
//   len([BODY].items) > 0        has([BODY].errors) == false    [BODY] == pat(*healthy*)
//
// Certificate and domain expiry, the resolved IP and DNS answers are not here: a Worker's fetch exposes none.

export const MAX_CONDITIONS = 20;
export const MAX_CONDITION_LENGTH = 300;

const UNAVAILABLE = ["[CERTIFICATE_EXPIRATION]", "[DOMAIN_EXPIRATION]", "[IP]", "[DNS_RCODE]"];
// Finds the first operator, one space either side. Matching the operands too would take quadratic time on a
// long run of spaces.
const OPERATOR = /\s(==|!=|<=|>=|<|>)\s/;
type Operator = "==" | "!=" | "<=" | ">=" | "<" | ">";

export type Operand =
  | { kind: "literal"; value: string }
  | { kind: "status" | "response_time" | "connected" }
  | { kind: "body"; path: (string | number)[]; fn: "len" | "has" | null }
  | { kind: "any"; values: string[] }
  | { kind: "pattern"; pattern: string };

export interface Condition {
  left: Operand;
  operator: Operator;
  right: Operand;
}

export interface CheckObservation {
  // 0 when no response came.
  status: number;
  connected: boolean;
  responseTimeMs: number;
  body: string;
}

export interface ConditionResult {
  condition: string;
  ok: boolean;
  // What the left side was, when it failed: "[STATUS] (503) == 200".
  actual: string | null;
}

// How an endpoint's conditions add up: every one must hold, or any one is enough.
export const CONDITION_COMBINATIONS = ["and", "or"] as const;
export type ConditionCombination = (typeof CONDITION_COMBINATIONS)[number];
export const conditionsHold = (results: ConditionResult[], combination: ConditionCombination) =>
  combination === "or" ? results.some((result) => result.ok) : results.every((result) => result.ok);

class ConditionError extends Error {}

const unquote = (text: string) => (/^(".*"|'.*')$/s.test(text) ? text.slice(1, -1) : text);

function parsePath(text: string): (string | number)[] {
  const path: (string | number)[] = [];
  let rest = text;
  while (rest) {
    const match = /^\.([^.[\]\s]+)/.exec(rest) ?? /^\[(\d+)\]/.exec(rest) ?? /^\["([^"]+)"\]/.exec(rest) ?? /^\['([^']+)'\]/.exec(rest);
    if (!match) throw new ConditionError(`"[BODY]${text}" is not a path into the body.`);
    path.push(/^\[\d/.test(match[0]) ? Number(match[1]) : (match[1] as string));
    rest = rest.slice(match[0].length);
  }
  return path;
}

function parseOperand(raw: string): Operand {
  const text = raw.trim();
  const unavailable = UNAVAILABLE.find((name) => text.includes(name));
  if (unavailable) throw new ConditionError(`${unavailable} is not available here.`);
  if (text === "[STATUS]") return { kind: "status" };
  if (text === "[RESPONSE_TIME]") return { kind: "response_time" };
  if (text === "[CONNECTED]") return { kind: "connected" };
  if (text.startsWith("[BODY]")) return { kind: "body", path: parsePath(text.slice(6)), fn: null };
  const call = /^(len|has|any|pat)\((.*)\)$/s.exec(text);
  if (call) {
    const argument = (call[2] as string).trim();
    if (call[1] === "any") return { kind: "any", values: argument.split(",").map((value) => unquote(value.trim())) };
    if (call[1] === "pat") return { kind: "pattern", pattern: argument };
    if (!argument.startsWith("[BODY]")) throw new ConditionError(`${call[1]}() takes [BODY] or a path into it.`);
    return { kind: "body", path: parsePath(argument.slice(6)), fn: call[1] as "len" | "has" };
  }
  if (/^\[[A-Z_]+\]/.test(text)) throw new ConditionError(`${text} is not a known placeholder.`);
  return { kind: "literal", value: unquote(text) };
}

export function parseCondition(text: string): Condition {
  const trimmed = text.trim();
  const match = OPERATOR.exec(trimmed);
  if (!match) throw new ConditionError("Write it as `[STATUS] == 200`, with spaces around the operator.");
  const condition: Condition = {
    left: parseOperand(trimmed.slice(0, match.index)),
    operator: match[1] as Operator,
    right: parseOperand(trimmed.slice(match.index + match[0].length)),
  };
  for (const side of [condition.left, condition.right])
    if ((side.kind === "any" || side.kind === "pattern") && condition.operator !== "==" && condition.operator !== "!=")
      throw new ConditionError("any() and pat() work only with == and !=.");
  if (condition.left.kind === "literal" && condition.right.kind === "literal") throw new ConditionError("Compare something from the response, such as [STATUS] or [BODY].");
  return condition;
}

// What is wrong with a condition, in a sentence, or null when it can be used.
export function conditionProblem(text: string): string | null {
  if (text.length > MAX_CONDITION_LENGTH) return `A condition has at most ${MAX_CONDITION_LENGTH} characters.`;
  try {
    parseCondition(text);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

export const needsBody = (conditions: string[]) => conditions.some((condition) => condition.includes("[BODY]"));

// `*` matches any run of characters. Linear in the text for each star, so a pattern cannot stall a check.
export function matchesPattern(pattern: string, text: string): boolean {
  const parts = pattern.split("*");
  if (parts.length === 1) return text === pattern;
  const first = parts[0] as string;
  const last = parts.at(-1) as string;
  if (!text.startsWith(first) || !text.endsWith(last) || text.length < first.length + last.length) return false;
  let from = first.length;
  const end = text.length - last.length;
  for (const part of parts.slice(1, -1)) {
    const at = text.indexOf(part, from);
    if (at === -1 || at + part.length > end) return false;
    from = at + part.length;
  }
  return true;
}

const MISSING = Symbol("missing");
const asText = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

function readBody(observation: CheckObservation, path: (string | number)[]): unknown {
  let value: unknown;
  try {
    value = JSON.parse(observation.body);
  } catch {
    return path.length ? MISSING : observation.body;
  }
  // The whole body is compared as it was sent; only a path or len() reads it as JSON.
  for (const key of path) {
    if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) return MISSING;
    value = (value as Record<string | number, unknown>)[key];
  }
  return value;
}

function resolve(operand: Operand, observation: CheckObservation): string {
  switch (operand.kind) {
    case "status":
      return String(observation.status);
    case "response_time":
      return String(observation.responseTimeMs);
    case "connected":
      return String(observation.connected);
    case "literal":
      return operand.value;
    case "body": {
      if (!operand.fn && operand.path.length === 0) return observation.body.trim();
      const value = readBody(observation, operand.path);
      if (operand.fn === "has") return String(value !== MISSING);
      if (value === MISSING) return "(missing)";
      if (operand.fn === "len") return String(Array.isArray(value) ? value.length : asText(value).length);
      return asText(value);
    }
    default:
      return "";
  }
}

// Response times may be written with a unit: 500, 500ms, 2s.
function toNumber(text: string): number {
  const match = /^(-?\d+(?:\.\d+)?)(ms|s|m|h)?$/.exec(text);
  if (!match) return Number.NaN;
  const scale = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[(match[2] ?? "ms") as "ms"];
  return Number(match[1]) * scale;
}

function equal(left: Operand, right: Operand, observation: CheckObservation): boolean {
  if (left.kind === "any" || left.kind === "pattern") return right.kind !== "any" && right.kind !== "pattern" && equal(right, left, observation);
  const value = resolve(left, observation);
  if (right.kind === "any") return right.values.includes(value);
  if (right.kind === "pattern") return matchesPattern(right.pattern, value);
  const other = resolve(right, observation);
  return value === other || (value !== "" && other !== "" && Number(value) === Number(other));
}

export function evaluateCondition(text: string, observation: CheckObservation): ConditionResult {
  let condition: Condition;
  try {
    condition = parseCondition(text);
  } catch (error) {
    return { condition: text, ok: false, actual: (error as Error).message };
  }
  const { left, operator, right } = condition;
  let ok: boolean;
  if (operator === "==") ok = equal(left, right, observation);
  else if (operator === "!=") ok = !equal(left, right, observation);
  else {
    const a = toNumber(resolve(left, observation));
    const b = toNumber(resolve(right, observation));
    ok = operator === "<" ? a < b : operator === "<=" ? a <= b : operator === ">" ? a > b : a >= b;
  }
  return { condition: text, ok, actual: ok ? null : resolve(left.kind === "literal" ? right : left, observation).slice(0, 120) };
}
