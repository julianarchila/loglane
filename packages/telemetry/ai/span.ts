// What a span says about a call to a model, an agent run or a tool call, read from the attribute names of the
// instrumentations people use: OpenTelemetry's GenAI conventions (and their older names), the Vercel AI SDK,
// OpenInference (Arize), OpenLLMetry (Traceloop), and the products that send their own (products.ts). Ingest writes the result back on the span as `$ai.*`
// attributes, so queries, alerts and dashboards read one set of names whatever sent the span.

import { type ProductKind, productOf, saidBy } from "./products";

export const AI_KINDS = ["model", "agent", "tool"] as const;
export type AiKind = (typeof AI_KINDS)[number];

export interface AiUsage {
  /** Every input token, those read from and written to the cache included. */
  inputTokens: number;
  /** Every output token, reasoning included. */
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
}

export interface AiSpan {
  kind: AiKind;
  operation: string;
  provider?: string;
  model?: string;
  /** The model asked for, when the answer came from another one (an alias, a dated version). */
  requestModel?: string;
  agent?: string;
  tool?: string;
  conversation?: string;
  user?: string;
  finishReason?: string;
  timeToFirstTokenMs?: number;
  /** Only on model calls. An agent span often repeats the sum of its model calls, which would count them twice. */
  usage?: AiUsage;
  /** What the sender says the call cost, in US dollars. */
  reportedCost?: number;
}

export type Attributes = Record<string, unknown>;

function text(attributes: Attributes, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = attributes[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number") return String(value);
  }
  return undefined;
}

// A count or a price: never negative, whether sent as a number or as text.
function number(attributes: Attributes, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const raw = attributes[key];
    const value = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw) : Number.NaN;
    if (Number.isFinite(value) && value >= 0) return value;
  }
  return undefined;
}

const AGENT_OPERATIONS = new Set(["invoke_agent", "create_agent", "invoke_workflow", "plan", "agent_step"]);
const TOOL_OPERATIONS = new Set(["execute_tool", "retrieval"]);
const OPENINFERENCE_KINDS: Record<string, AiKind> = {
  LLM: "model",
  EMBEDDING: "model",
  RERANKER: "model",
  TOOL: "tool",
  RETRIEVER: "tool",
  AGENT: "agent",
  CHAIN: "agent",
  GUARDRAIL: "agent",
  EVALUATOR: "agent",
};
const TRACELOOP_KINDS: Record<string, AiKind> = { workflow: "agent", agent: "agent", task: "agent", tool: "tool" };

const OPERATIONS: Record<AiKind, string> = { model: "chat", agent: "invoke_agent", tool: "execute_tool" };

function kindOf(attributes: Attributes, model: string | undefined, hasUsage: boolean, product: ProductKind | undefined): { kind: AiKind; operation: string } | null {
  // A product whose spans would be misread by their attributes alone says what each one is.
  if (product === null) return null;
  if (product) return { kind: product, operation: OPERATIONS[product] };
  // The AI SDK writes gen_ai.* on some of its spans too, so its own operation id is read first: `ai.generateText`
  // wraps the whole run and repeats the usage of the `ai.generateText.doGenerate` calls inside it.
  const sdk = text(attributes, "ai.operationId");
  if (sdk?.startsWith("ai.")) {
    if (/\.toolCall$/.test(sdk)) return { kind: "tool", operation: "execute_tool" };
    if (/\.doEmbed$/.test(sdk)) return { kind: "model", operation: "embeddings" };
    if (/\.do[A-Z]\w*$/.test(sdk)) return { kind: "model", operation: "chat" };
    return { kind: "agent", operation: "invoke_agent" };
  }
  const operation = text(attributes, "gen_ai.operation.name")?.toLowerCase();
  const inference = OPENINFERENCE_KINDS[text(attributes, "openinference.span.kind")?.toUpperCase() ?? ""];
  // MCP names its method, and only this one runs a tool: the others list tools or open the session.
  const method = text(attributes, "mcp.method.name");
  if (method) return method === "tools/call" ? { kind: "tool", operation: "execute_tool" } : null;
  if (operation) {
    if (TOOL_OPERATIONS.has(operation)) return { kind: "tool", operation };
    if (AGENT_OPERATIONS.has(operation)) return { kind: "agent", operation };
    // A step around model calls can carry their operation and tokens. Its kind says that it is not one itself.
    if (inference === "agent") return { kind: "agent", operation: "invoke_agent" };
    if (model || hasUsage) return { kind: "model", operation };
  }
  if (inference) return { kind: inference, operation: OPERATIONS[inference] };
  const traceloop = TRACELOOP_KINDS[text(attributes, "traceloop.span.kind")?.toLowerCase() ?? ""];
  if (traceloop) return { kind: traceloop, operation: traceloop === "tool" ? "execute_tool" : "invoke_agent" };
  if (text(attributes, "gen_ai.tool.name", "gen_ai.tool.call.id")) return { kind: "tool", operation: "execute_tool" };
  const requestType = text(attributes, "llm.request.type")?.toLowerCase();
  if (requestType) return { kind: "model", operation: requestType === "embedding" ? "embeddings" : requestType };
  if (model && (hasUsage || text(attributes, "gen_ai.provider.name", "gen_ai.system", "llm.provider", "llm.system"))) return { kind: "model", operation: "chat" };
  return null;
}

function usageOf(attributes: Attributes): AiUsage | undefined {
  const input = number(
    attributes,
    "gen_ai.usage.input_tokens",
    "gen_ai.usage.prompt_tokens",
    "llm.token_count.prompt",
    "llm.usage.prompt_tokens",
    "ai.usage.inputTokens",
    "ai.usage.promptTokens",
    "ai.usage.tokens",
  );
  const output = number(
    attributes,
    "gen_ai.usage.output_tokens",
    "gen_ai.usage.completion_tokens",
    "llm.token_count.completion",
    "llm.usage.completion_tokens",
    "ai.usage.outputTokens",
    "ai.usage.completionTokens",
  );
  if (input === undefined && output === undefined) return undefined;
  const cacheRead =
    number(
      attributes,
      "gen_ai.usage.cache_read.input_tokens",
      "gen_ai.usage.cache_read_input_tokens",
      "gen_ai.usage.input_tokens.cached",
      "llm.token_count.prompt_details.cache_read",
      "llm.usage.cache_read_input_tokens",
      "ai.usage.cachedInputTokens",
    ) ?? 0;
  const cacheWrite =
    number(
      attributes,
      "gen_ai.usage.cache_creation.input_tokens",
      "gen_ai.usage.cache_creation_input_tokens",
      "gen_ai.usage.cache_write.input_tokens",
      "gen_ai.usage.input_tokens.cache_write",
      "llm.token_count.prompt_details.cache_write",
      "llm.usage.cache_creation_input_tokens",
    ) ?? 0;
  const reasoning =
    number(
      attributes,
      "gen_ai.usage.reasoning.output_tokens",
      "gen_ai.usage.reasoning_tokens",
      "gen_ai.usage.output_tokens.reasoning",
      "gen_ai.usage.details.reasoning_tokens",
      "llm.token_count.completion_details.reasoning",
      "llm.usage.reasoning_tokens",
      "ai.usage.reasoningTokens",
    ) ?? 0;
  const cached = cacheRead + cacheWrite;
  // The conventions count cached tokens in the input. Some senders pass on Anthropic's own count, which leaves them
  // out: an input smaller than its cached part can only be that.
  const inputTokens = (input ?? 0) < cached ? (input ?? 0) + cached : (input ?? 0);
  return { inputTokens, outputTokens: Math.max(output ?? 0, reasoning), cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite, reasoningTokens: reasoning };
}

function finishReasonOf(attributes: Attributes): string | undefined {
  const value = text(
    attributes,
    "gen_ai.response.finish_reasons.0",
    "gen_ai.response.finish_reasons",
    "gen_ai.response.finish_reason",
    "anthropic.message.stop_reason",
    "ai.response.finishReason",
    "llm.finish_reason",
    "gen_ai.completion.0.finish_reason",
  );
  if (!value?.startsWith("[")) return value;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && typeof parsed[0] === "string" ? parsed[0] : undefined;
  } catch {
    return undefined;
  }
}

function timeToFirstToken(attributes: Attributes): number | undefined {
  // The conventions measure in seconds, the AI SDK in milliseconds.
  const seconds = number(attributes, "gen_ai.response.time_to_first_chunk", "gen_ai.client.operation.time_to_first_chunk", "gen_ai.server.time_to_first_token");
  return seconds !== undefined ? seconds * 1000 : number(attributes, "ai.response.msToFirstChunk", "trace.metadata.openrouter.first_token_ms");
}

// Some senders write 0 for a model they know no price for. A gateway that bills the call itself does know.
function reportedCostOf(attributes: Attributes, usage: AiUsage | undefined): number | undefined {
  const cost = number(attributes, "gen_ai.usage.cost", "gen_ai.usage.total_cost", "gen_ai.usage.cost_usd", "gen_ai.cost.total_cost", "llm.cost.total", "llm.usage.total_cost");
  const spent = usage !== undefined && usage.inputTokens + usage.outputTokens > 0;
  return cost === 0 && spent && text(attributes, "service.name") !== "openrouter" ? undefined : cost;
}

// A gateway that could not tell which provider answered says "unknown".
function providerOf(attributes: Attributes): string | undefined {
  const named = ["gen_ai.provider.name", "gen_ai.system", "llm.provider", "llm.system"].map((key) => text(attributes, key));
  // The AI SDK names a provider and its api together: `openai.chat`, `anthropic.messages`.
  return named.find((name) => name && name.toLowerCase() !== "unknown") ?? text(attributes, "ai.model.provider")?.split(".")[0];
}

// `tools/call search_docs`, as MCP names its spans; its Python SDK says `MCP send` first.
const mcpTool = (attributes: Attributes) =>
  text(attributes, "mcp.method.name") === "tools/call" ? /\btools\/call\s+(\S.*)$/.exec(text(attributes, "name") ?? "")?.[1] : undefined;

/** What an AI span says, or null for any other. `attributes.name` is the span's own name, as ingest puts it there. */
export function aiSpanOf(sent: Attributes): AiSpan | null {
  const product = productOf(sent);
  // The product's own names come under the ones read here, so a name it shares with the conventions keeps its value.
  const attributes = product?.names ? { ...product.names(sent), ...sent } : sent;
  const responseModel = text(attributes, "gen_ai.response.model", "ai.response.model");
  const requested = text(attributes, "gen_ai.request.model", "ai.model.id", "llm.model_name", "llm.request.model", "embedding.model_name");
  const model = responseModel ?? requested;
  const usage = usageOf(attributes);
  const found = kindOf(attributes, model, usage !== undefined, product?.kind(sent));
  if (!found) return null;
  const { kind, operation } = found;
  const entity = text(attributes, "traceloop.entity.name");
  const span: AiSpan = {
    kind,
    operation,
    provider: providerOf(attributes),
    model,
    requestModel: requested !== model ? requested : undefined,
    agent: text(attributes, "gen_ai.agent.name", "agent.name", "ai.telemetry.functionId", "gen_ai.agent.id") ?? (kind === "agent" ? entity : undefined),
    tool: kind === "tool" ? (text(attributes, "gen_ai.tool.name", "ai.toolCall.name", "tool.name") ?? mcpTool(attributes) ?? entity) : undefined,
    conversation: text(
      attributes,
      // Before the conventions' name, which holds one of the session's threads here.
      "anthropic.session.id",
      "gen_ai.conversation.id",
      "session.id",
      "langfuse.session.id",
      "ai.telemetry.metadata.conversationId",
      "ai.telemetry.metadata.sessionId",
      "ai.telemetry.metadata.threadId",
      "traceloop.association.properties.conversation_id",
      "traceloop.association.properties.session_id",
      "traceloop.association.properties.thread_id",
      "conversationId",
    ),
    user: text(
      attributes,
      "user.id",
      "enduser.id",
      "langfuse.user.id",
      "ai.telemetry.metadata.userId",
      "traceloop.association.properties.user_id",
      "cloudflare.agents.runtime_context.userId",
      "userId",
    ),
    finishReason: kind === "model" ? finishReasonOf(attributes) : undefined,
    timeToFirstTokenMs: kind === "model" ? timeToFirstToken(attributes) : undefined,
    usage: kind === "model" ? usage : undefined,
    reportedCost: kind === "model" ? reportedCostOf(attributes, usage) : undefined,
  };
  return span;
}

// ---------- prompts and replies ----------

// The attributes that hold what was said: prompts, replies, tool arguments and results. They can be far longer than
// an event may be, so they are kept whole beside the lake and only their start stays on the event.
const CONTENT_KEYS: ReadonlySet<string> = new Set([
  "gen_ai.input.messages",
  "gen_ai.output.messages",
  "gen_ai.system_instructions",
  "gen_ai.tool.definitions",
  "gen_ai.tool.call.arguments",
  "gen_ai.tool.call.result",
  "gen_ai.prompt",
  "gen_ai.completion",
  "ai.prompt",
  "ai.prompt.messages",
  "ai.prompt.tools",
  "ai.response.text",
  "ai.response.object",
  "ai.response.toolCalls",
  "ai.response.reasoning",
  "ai.toolCall.args",
  "ai.toolCall.result",
  "ai.value",
  "ai.values",
  "input.value",
  "output.value",
  "traceloop.entity.input",
  "traceloop.entity.output",
  "pydantic_ai.all_messages",
  // The same text again, for one more tool to read.
  "langfuse.observation.input",
  "langfuse.observation.output",
  "langfuse.trace.input",
  "langfuse.trace.output",
  "span.input",
  "span.output",
  "trace.input",
  "trace.output",
  "ai.request.text",
  "anthropic.tool_result.content",
  "anthropic.session.outcome_evaluation.explanation",
  "openclaw.content.tool_input",
  "openclaw.content.tool_output",
]);
// One attribute per message, as OpenLLMetry and OpenInference write them.
const CONTENT_PREFIX = /^(?:gen_ai\.(?:prompt|completion)\.\d+\.|llm\.(?:input|output)_messages\.\d+\.|llm\.(?:request\.functions|tools)\.\d+\.)/;

export function isAiContentKey(key: string): boolean {
  return CONTENT_KEYS.has(key) || CONTENT_PREFIX.test(key);
}

// A prompt's template is described beside it (`gen_ai.prompt.name`), which is not what was said.
const DESCRIBED: ReadonlySet<string> = new Set(["gen_ai.prompt", "gen_ai.completion"]);

/**
 * Whether an attribute of any event, not only an AI span, holds what was said, in every way ingest can come to name it:
 * under `attributes.` on a span's event, under `body.` on a log, or one name per part of a list or an object.
 */
export function holdsAiContent(name: string): boolean {
  const key = name.replace(/^.*?\.(?=gen_ai\.)/, "").replace(/^(?:attributes|body)\./, "");
  if (isAiContentKey(key) || CONTENT_PREFIX.test(`${key}.0.`)) return true;
  for (let dot = key.indexOf("."); dot !== -1; dot = key.indexOf(".", dot + 1)) {
    const parent = key.slice(0, dot);
    if (CONTENT_KEYS.has(parent) && (!DESCRIBED.has(parent) || /^\d/.test(key.slice(dot + 1)))) return true;
  }
  return false;
}

/** The most text kept of one span's prompts and replies together. */
export const MAX_AI_CONTENT_CHARS = 1024 * 1024;

export type AiContent = Record<string, string>;

const asText = (value: unknown): string | undefined => (value === undefined || value === null ? undefined : typeof value === "string" ? value : JSON.stringify(value));

/** The span's prompts and replies as they were sent, up to MAX_AI_CONTENT_CHARS. */
export function aiContentOf(attributes: Attributes): { content: AiContent; truncated: boolean } | null {
  const content: AiContent = {};
  let remaining = MAX_AI_CONTENT_CHARS;
  let truncated = false;
  const said = saidBy(attributes);
  for (const [key, raw] of Object.entries(attributes)) {
    if (!isAiContentKey(key) && !said?.(key)) continue;
    const value = asText(raw);
    // What Claude Code writes in place of text it was not told to send.
    if (!value || value === "<REDACTED>") continue;
    const kept = value.slice(0, remaining);
    if (kept.length < value.length) truncated = true;
    remaining -= kept.length;
    if (kept) content[key] = kept;
  }
  return Object.keys(content).length ? { content, truncated } : null;
}

// ---------- the attributes ingest writes ----------

export type CostSource = "reported" | "calculated" | "unpriced";
export interface AiCost {
  cost?: number;
  costSource: CostSource;
}

export const AI_PREFIX = "$ai.";

/** The span's `$ai.*` attributes. A model call without a known price has no `$ai.cost`: unknown is not free. */
export function aiAttributes(span: AiSpan, cost: AiCost | null): Record<string, string | number> {
  const values: Record<string, string | number | undefined> = {
    kind: span.kind,
    operation: span.operation,
    provider: span.provider,
    model: span.model,
    agent: span.agent,
    tool: span.tool,
    conversation: span.conversation,
    user: span.user,
    finishReason: span.finishReason,
    timeToFirstTokenMs: span.timeToFirstTokenMs,
    inputTokens: span.usage?.inputTokens,
    outputTokens: span.usage?.outputTokens,
    totalTokens: span.usage && span.usage.inputTokens + span.usage.outputTokens,
    cacheReadTokens: span.usage?.cacheReadTokens,
    cacheWriteTokens: span.usage?.cacheWriteTokens,
    reasoningTokens: span.usage?.reasoningTokens,
    cost: cost?.cost,
    costSource: cost?.costSource,
  };
  const out: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(values)) if (value !== undefined) out[`${AI_PREFIX}${name}`] = typeof value === "string" ? value.slice(0, 512) : value;
  return out;
}

// ---------- the record kept for each span ----------

/** One AI span as it is kept beside the lake, with everything that was said in it. */
export interface AiRecord extends Omit<AiSpan, "reportedCost"> {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name?: string;
  service?: string;
  dataset: string;
  startMs: number;
  durationMs: number;
  error?: string;
  cost?: number;
  costSource?: CostSource;
  content?: AiContent;
  /** The prompts and replies were longer than MAX_AI_CONTENT_CHARS. */
  truncated?: boolean;
}

export const aiContentPrefix = (workspaceId: string) => `ai/${workspaceId}/`;
export const aiTracePrefix = (workspaceId: string, traceId: string) => `${aiContentPrefix(workspaceId)}${encodeURIComponent(traceId)}/`;
