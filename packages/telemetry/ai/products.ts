import type { AiKind, Attributes } from "./span";

// Products that send spans of their own: names the conventions do not have, or spans that repeat another's tokens and
// would be counted twice. Each says what its spans are, and gives its own names the conventions' ones.

/** What a span is; null when it is not to be read as a model call, an agent or a tool; undefined to go by its attributes. */
export type ProductKind = AiKind | null;

interface Product {
  matches(name: string, attributes: Attributes): boolean;
  kind(attributes: Attributes): ProductKind | undefined;
  /** The product's own names, as the conventions call them. */
  names?(attributes: Attributes): Attributes;
}

const string = (value: unknown): string => (typeof value === "string" ? value : "");
const nameOf = (attributes: Attributes) => string(attributes.name);
const count = (value: unknown): number | undefined => {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : Number.NaN;
  return Number.isFinite(number) && number >= 0 ? number : undefined;
};
const given = (attributes: Attributes): Attributes => Object.fromEntries(Object.entries(attributes).filter(([, value]) => value !== undefined && value !== ""));

const CLAUDE_CODE_KINDS: Record<string, AiKind> = { "claude_code.interaction": "agent", "claude_code.llm_request": "model", "claude_code.tool": "tool" };

const claudeCode: Product = {
  matches: (name) => name.startsWith("claude_code."),
  // The rest are steps of a tool call, and carry its id: waiting for permission, running, hooks.
  kind: (attributes) => CLAUDE_CODE_KINDS[nameOf(attributes)] ?? null,
  names(attributes) {
    const input = count(attributes.input_tokens);
    const cacheRead = count(attributes.cache_read_tokens);
    const cacheWrite = count(attributes.cache_creation_tokens);
    const ttft = count(attributes.ttft_ms);
    return given({
      // `agent.builtin.general-purpose`: the sub-agent that asked.
      "gen_ai.agent.name": /^agent\.(?:builtin\.|custom\.)?(.+)$/.exec(string(attributes.query_source_safe))?.[1] ?? "Claude Code",
      "gen_ai.tool.name": attributes.tool_name,
      "gen_ai.request.model": attributes.model,
      // Its input leaves out what the cache held, which the conventions count.
      "gen_ai.usage.input_tokens": input === undefined ? undefined : input + (cacheRead ?? 0) + (cacheWrite ?? 0),
      "gen_ai.usage.output_tokens": attributes.output_tokens,
      "gen_ai.usage.cache_read.input_tokens": cacheRead,
      "gen_ai.usage.cache_creation.input_tokens": cacheWrite,
      "gen_ai.response.finish_reason": attributes.stop_reason,
      "gen_ai.response.time_to_first_chunk": ttft === undefined ? undefined : ttft / 1000,
    });
  },
};

const isClaudeApi = (attributes: Attributes) => attributes["scope.name"] === "com.anthropic.claude-platform";

// Anthropic's SDKs and its API. One request can have a span from each, and the API adds one for each run of the model
// inside it: the tokens are on all of them.
const anthropic: Product = {
  matches: (_, attributes) => isClaudeApi(attributes) || string(attributes["scope.name"]).startsWith("com.anthropic.sdk"),
  kind(attributes) {
    const step = nameOf(attributes).split(" ")[0];
    switch (step) {
      case "anthropic.messages.create":
      case "anthropic.chat.completions.create":
        // The API's span of a request that the app traced is inside the app's own span, which is the one counted.
        return isClaudeApi(attributes) && attributes.parentSpanId ? null : "model";
      case "anthropic.model_request":
        // Right under a request, whose span has its tokens, it names no operation.
        return attributes["gen_ai.operation.name"] ? "model" : null;
      case "anthropic.compaction":
        return count(attributes["gen_ai.usage.input_tokens"]) === undefined ? null : "model";
      case "anthropic.session.outcome_evaluation":
        return "model";
      case "anthropic.session.turn":
      case "anthropic.messages.tool_runner":
        return "agent";
      case "anthropic.tool_use":
      case "anthropic.mcp_tool_use":
      case "anthropic.custom_tool_use":
        return "tool";
      default:
        return null;
    }
  },
};

const OPENCLAW_KINDS: Record<string, AiKind> = {
  "openclaw.run": "agent",
  "openclaw.harness.run": "agent",
  "openclaw.model.call": "model",
  "openclaw.tool.execution": "tool",
};

const openclaw: Product = {
  matches: (name, attributes) => name.startsWith("openclaw.") || attributes["openclaw.model_call.observation_unit"] !== undefined,
  // `openclaw.model.usage` adds up the run's calls, which are counted one by one.
  kind: (attributes) => (attributes["openclaw.model_call.observation_unit"] !== undefined ? "model" : (OPENCLAW_KINDS[nameOf(attributes)] ?? null)),
  names: (attributes) =>
    given({
      "gen_ai.agent.name": string(attributes["openclaw.agent"]) || "OpenClaw",
      "gen_ai.conversation.id": attributes["openclaw.session.id"],
      "gen_ai.tool.name": attributes["openclaw.toolName"],
    }),
};

const hermes: Product = {
  matches: (_, attributes) => attributes["hermes.cost.status"] !== undefined,
  kind: () => undefined,
  // Only what the provider charged. Its estimates come from a price list of its own.
  names: (attributes) => given({ "gen_ai.usage.cost": attributes["hermes.cost.status"] === "actual" ? attributes["hermes.cost.usage"] : undefined }),
};

const tanstack: Product = {
  // The span around a whole `chat()` is named like a model call and adds up the tokens of those inside it.
  matches: (_, attributes) => attributes["tanstack.ai.iterations"] !== undefined,
  kind: () => "agent",
};

const langchain: Product = {
  matches: (_, attributes) => string(attributes["scope.name"]).includes("instrumentation.langchain"),
  kind: () => undefined,
  // Every step of an agent says whose it is, in the metadata LangChain passes on.
  names(attributes) {
    const metadata = parsed(attributes.metadata) as Attributes | undefined;
    return given({ "gen_ai.agent.name": string(metadata?.lc_agent_name) });
  },
};

const litellm: Product = {
  // The provider's own request and response, inside the span of the call.
  matches: (name) => name === "raw_gen_ai_request",
  kind: () => null,
};

const PRODUCTS = [claudeCode, anthropic, openclaw, hermes, tanstack, langchain, litellm];

export function productOf(attributes: Attributes): Product | undefined {
  const name = nameOf(attributes);
  return PRODUCTS.find((product) => product.matches(name, attributes));
}

// ---------- what was said, under names that mean something else on any other event ----------

const CLAUDE_CODE_SPAN = new Set([
  "user_prompt",
  "new_context",
  "system_reminders",
  "system_prompt_preview",
  "user_system_prompt",
  "response.model_output",
  "tool_input",
  "full_command",
]);
const CLAUDE_CODE_LOG = new Set(["prompt", "prompt_text", "response", "tool_input", "tool_parameters", "body", "system_prompt", "full_command"]);
// `final_result` repeats the last reply on the run; the others are what its older versions send.
const PYDANTIC_AI = new Set(["final_result", "all_messages_events", "events", "tool_arguments", "tool_response"]);
const CODEX_LOG = new Set(["prompt", "response", "message", "arguments", "output"]);
const TOOL_OUTPUT = new Set(["content", "output", "diff", "bash_command"]);
const MESSAGE = /^(?:content|message|tool_calls|parts|arguments)(?:\.|$)/;

/** The name of a log or of a span's event, wherever its sender put it. */
export function eventNameOf(attributes: Attributes): string {
  const named = [attributes.eventName, attributes["event.name"], attributes["attributes.event.name"], attributes.message].map(string);
  // Claude Code leaves its own name out of `event.name` and writes both in the body.
  return named.find((name) => /^(?:claude_code|codex|gen_ai)\.[\w.]+$/.test(name) || name === "tool.output") ?? "";
}

/** For an event of a product that says what was said under ordinary names (`prompt`, `content`), which of its attributes do. */
export function saidBy(attributes: Attributes): ((key: string) => boolean) | undefined {
  const name = nameOf(attributes);
  if (name.startsWith("claude_code.")) return (key) => CLAUDE_CODE_SPAN.has(key);
  if (attributes["scope.name"] === "pydantic-ai") return (key) => PYDANTIC_AI.has(key);
  if (name === "raw_gen_ai_request") return (key) => /^llm\.\w+\./.test(key);
  const event = eventNameOf(attributes);
  if (event.startsWith("claude_code.")) return (key) => CLAUDE_CODE_LOG.has(key);
  if (event.startsWith("codex.")) return (key) => CODEX_LOG.has(key) && attributes[key] !== event;
  if (event === "tool.output") return (key) => key.startsWith("attributes.") && TOOL_OUTPUT.has(key.slice("attributes.".length));
  // `gen_ai.user.message`, `gen_ai.choice`: one message each, on the span or in a log's body.
  if (event.startsWith("gen_ai."))
    return (key) => {
      const inside = /^(?:attributes|body)\.(.+)$/.exec(key)?.[1];
      if (inside) return MESSAGE.test(inside);
      return key === "content" || key === "body" || (key === "message" && attributes.message !== event);
    };
  return undefined;
}

/** The messages that a span's events hold, as the attributes that would have held them on the span. */
export function saidInEvents(events: readonly Attributes[]): Attributes {
  const input: Attributes[] = [];
  const output: Attributes[] = [];
  const found: Attributes = {};
  for (const event of events) {
    const at = (key: string) => event[`attributes.${key}`];
    const name = eventNameOf(event);
    if (name === "tool.output") found["gen_ai.tool.call.result"] = at("output") ?? at("content") ?? at("diff");
    for (const key of ["gen_ai.input.messages", "gen_ai.output.messages", "gen_ai.system_instructions"]) if (typeof at(key) === "string") found[key] = at(key);
    const role = /^gen_ai\.(system|user|assistant|tool)\.message$/.exec(name)?.[1];
    if (!role && name !== "gen_ai.choice") continue;
    const message = given({
      role: at("role") ?? role ?? "assistant",
      content: at("content") ?? at("message"),
      tool_calls: parsed(at("tool_calls")),
      tool_call_id: at("tool_call_id") ?? at("id"),
    });
    if (message.content === undefined && message.tool_calls === undefined) continue;
    (role ? input : output).push(message);
  }
  if (input.length) found["gen_ai.input.messages"] ??= JSON.stringify(input);
  if (output.length) found["gen_ai.output.messages"] ??= JSON.stringify(output);
  return given(found);
}

function parsed(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}
