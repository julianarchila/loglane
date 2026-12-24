import type { AiContent, AiKind } from "./span";

// Reads the prompts and replies of a span into one shape, whatever wrote them: OpenTelemetry's `parts`, OpenAI's and
// Anthropic's content blocks, the AI SDK's, or one attribute per message. Text that is not one of these is kept as text,
// so nothing that was sent is hidden.

export const AI_ROLES = ["system", "user", "assistant", "tool"] as const;
export type AiRole = (typeof AI_ROLES)[number];

export type AiPart =
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "tool_call"; id?: string; name: string; arguments: string }
  | { type: "tool_result"; id?: string; name?: string; result: string }
  // An image, a file or anything else that is not text: what it is, never its bytes.
  | { type: "other"; label: string };

export interface AiMessage {
  role: AiRole;
  parts: AiPart[];
}

export interface AiExchange {
  system: AiMessage[];
  input: AiMessage[];
  output: AiMessage[];
  tools: Array<{ name: string; description?: string }>;
  arguments?: string;
  result?: string;
}

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const string = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const printed = (value: unknown): string => (typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value));

export function parseJson(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  const start = text.trimStart()[0];
  if (start !== "{" && start !== "[" && start !== '"') return text;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function roleOf(value: unknown, fallback: AiRole): AiRole {
  switch (String(value ?? "").toLowerCase()) {
    case "system":
    case "developer":
      return "system";
    case "user":
    case "human":
      return "user";
    case "assistant":
    case "ai":
    case "model":
      return "assistant";
    case "tool":
    case "function":
      return "tool";
    default:
      return fallback;
  }
}

// A tool result is often itself content blocks, or the AI SDK's `{ type: "text", value }`.
function resultText(value: unknown): string {
  if (Array.isArray(value) && value.length && value.every((item) => isRecord(item) && typeof item.text === "string")) return value.map((item) => item.text).join("\n");
  if (isRecord(value) && typeof value.type === "string" && "value" in value) return resultText(value.value);
  return printed(value);
}

function partOf(raw: unknown): AiPart[] {
  if (typeof raw === "string") return raw ? [{ type: "text", text: raw }] : [];
  if (!isRecord(raw)) return raw === null || raw === undefined ? [] : [{ type: "text", text: printed(raw) }];
  const type = String(raw.type ?? "").toLowerCase();
  switch (type) {
    case "tool_call":
    case "tool-call":
    case "tool_use":
    case "server_tool_use":
    case "function_call": {
      return [
        {
          type: "tool_call",
          id: string(raw.id) ?? string(raw.toolCallId) ?? string(raw.call_id),
          name: string(raw.name) ?? string(raw.toolName) ?? "tool",
          arguments: printed(raw.arguments ?? raw.input ?? raw.args),
        },
      ];
    }
    case "tool_call_response":
    case "tool-result":
    case "tool_result":
    case "function_call_output":
      return [
        {
          type: "tool_result",
          id: string(raw.id) ?? string(raw.toolCallId) ?? string(raw.tool_use_id) ?? string(raw.call_id),
          name: string(raw.name) ?? string(raw.toolName),
          result: resultText(raw.response ?? raw.result ?? raw.output ?? raw.content),
        },
      ];
    case "reasoning":
    case "thinking": {
      const text = string(raw.content) ?? string(raw.text) ?? string(raw.thinking);
      return text ? [{ type: "reasoning", text }] : [];
    }
    case "redacted_thinking":
      return [{ type: "other", label: "Reasoning, encrypted by the provider" }];
  }
  const text = string(raw.text) ?? string(raw.content) ?? string(raw.value);
  if ((!type || type.includes("text")) && text !== undefined) return text ? [{ type: "text", text }] : [];
  if (type) {
    const media = string(raw.mime_type) ?? string(raw.mediaType) ?? string(raw.mimeType) ?? string(raw.modality);
    return [{ type: "other", label: media ? `${type.replaceAll("_", " ")} (${media})` : type.replaceAll("_", " ") }];
  }
  return [{ type: "text", text: printed(raw) }];
}

function partsOf(content: unknown): AiPart[] {
  if (Array.isArray(content)) return content.flatMap(partOf);
  // A message whose content is JSON blocks written as a string.
  if (typeof content === "string" && content.trimStart().startsWith("[")) {
    const parsed = parseJson(content);
    if (Array.isArray(parsed) && parsed.length && parsed.every((item) => isRecord(item) && typeof item.type === "string")) return parsed.flatMap(partOf);
  }
  return partOf(content);
}

function messageOf(raw: unknown, fallback: AiRole): AiMessage | null {
  if (!isRecord(raw)) {
    const parts = partOf(raw);
    return parts.length ? { role: fallback, parts } : null;
  }
  // OpenAI's chat completion choices wrap the message, and the Responses API lists calls beside messages.
  if (isRecord(raw.message)) return messageOf(raw.message, fallback);
  const lone = String(raw.type ?? "").toLowerCase();
  if (raw.role === undefined && lone && lone !== "message") {
    const parts = partOf(raw);
    return parts.length ? { role: parts[0]?.type === "tool_result" ? "tool" : fallback, parts } : null;
  }
  const role = roleOf(raw.role, fallback);
  const callId = string(raw.tool_call_id);
  const body = raw.parts ?? raw.content;
  const parts: AiPart[] = role === "tool" && callId ? [{ type: "tool_result", id: callId, name: string(raw.name), result: resultText(body) }] : partsOf(body);
  if (Array.isArray(raw.tool_calls)) {
    for (const call of raw.tool_calls) {
      if (!isRecord(call)) continue;
      const fn = isRecord(call.function) ? call.function : call;
      parts.push({ type: "tool_call", id: string(call.id), name: string(fn.name) ?? "tool", arguments: printed(fn.arguments) });
    }
  }
  return parts.length ? { role, parts } : null;
}

function messagesOf(text: string | undefined, fallback: AiRole): AiMessage[] {
  if (!text) return [];
  const parsed = parseJson(text);
  if (isRecord(parsed)) {
    if (Array.isArray(parsed.messages)) {
      const system = parsed.system === undefined ? null : messageOf({ role: "system", content: parsed.system }, "system");
      return [...(system ? [system] : []), ...parsed.messages.flatMap((item) => messageOf(item, fallback) ?? [])];
    }
    if (Array.isArray(parsed.choices)) return parsed.choices.flatMap((item) => messageOf(item, fallback) ?? []);
    if (typeof parsed.completion === "string") return [{ role: fallback, parts: [{ type: "text", text: parsed.completion }] }];
    if (typeof parsed.prompt === "string") return [{ role: fallback, parts: [{ type: "text", text: parsed.prompt }] }];
    if (!("role" in parsed) && !("content" in parsed) && !("parts" in parsed) && !("type" in parsed)) return [{ role: fallback, parts: [{ type: "text", text }] }];
    return [messageOf(parsed, fallback)].filter((message) => message !== null);
  }
  if (!Array.isArray(parsed)) return [{ role: fallback, parts: [{ type: "text", text: printed(parsed) }] }];
  // A list of parts without roles is one message.
  if (parsed.length && parsed.every((item) => isRecord(item) && item.role === undefined && item.message === undefined && typeof item.type === "string")) {
    const parts = parsed.flatMap(partOf);
    return parts.length ? [{ role: fallback, parts }] : [];
  }
  return parsed.flatMap((item) => messageOf(item, fallback) ?? []);
}

// `gen_ai.prompt.0.role`, `llm.input_messages.0.message.tool_calls.0.tool_call.function.name`: one attribute per field.
// The numbers come from the sender, so items are kept by number and never as positions in an array: a single
// `tool_calls.4000000000.name` would otherwise be a list of four billion.
type Numbered = Map<number, Json>;
function at(items: Numbered, index: string | undefined): Json {
  const number = Number(index);
  const item = items.get(number) ?? {};
  items.set(number, item);
  return item;
}
const inOrder = (items: Numbered) => [...items].sort(([a], [b]) => a - b).map(([, item]) => item);

interface IndexedMessage {
  fields: Json;
  calls: Numbered;
  blocks: Numbered;
}

function indexed(content: AiContent, prefix: RegExp, fallback: AiRole): AiMessage[] {
  const messages = new Map<number, IndexedMessage>();
  for (const [key, value] of Object.entries(content)) {
    const match = prefix.exec(key);
    if (!match) continue;
    const index = Number(match[1]);
    const message: IndexedMessage = messages.get(index) ?? { fields: {}, calls: new Map(), blocks: new Map() };
    messages.set(index, message);
    const field = key.slice(match[0].length).replace(/^message\./, "");
    const call = /^tool_calls\.(\d+)\.(?:tool_call\.)?(?:function\.)?(id|name|arguments)$/.exec(field);
    const block = /^contents\.(\d+)\.(?:message_content\.)?(type|text)$/.exec(field);
    if (call) at(message.calls, call[1])[call[2] as string] = value;
    else if (block) at(message.blocks, block[1])[block[2] as string] = value;
    else if (field === "role" || field === "content" || field === "tool_call_id" || field === "name") message.fields[field] = value;
  }
  return [...messages]
    .sort(([a], [b]) => a - b)
    .flatMap(([, { fields, calls, blocks }]) => {
      const raw = { ...fields, ...(calls.size ? { tool_calls: inOrder(calls) } : {}), ...(blocks.size ? { parts: inOrder(blocks) } : {}) };
      return messageOf(raw, fallback) ?? [];
    });
}

function toolsOf(text: string | undefined): AiExchange["tools"] {
  const parsed = parseJson(text);
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((raw) => {
    const item = typeof raw === "string" ? parseJson(raw) : raw;
    if (!isRecord(item)) return [];
    const tool = isRecord(item.function) ? item.function : item;
    const name = string(tool.name);
    return name ? [{ name, description: string(tool.description) }] : [];
  });
}

export function readExchange(content: AiContent, kind: AiKind): AiExchange {
  const pick = (...keys: string[]) => keys.map((key) => content[key]).find((value) => value !== undefined);
  if (kind === "tool") {
    return {
      system: [],
      input: [],
      output: [],
      tools: [],
      arguments: pick("gen_ai.tool.call.arguments", "ai.toolCall.args", "openclaw.content.tool_input", "tool_input", "full_command", "input.value", "traceloop.entity.input"),
      result: pick(
        "gen_ai.tool.call.result",
        "ai.toolCall.result",
        "anthropic.tool_result.content",
        "openclaw.content.tool_output",
        "new_context",
        "output.value",
        "traceloop.entity.output",
      ),
    };
  }
  let input = messagesOf(pick("gen_ai.input.messages", "ai.prompt.messages", "gen_ai.prompt", "ai.prompt"), "user");
  if (!input.length) input = indexed(content, /^(?:gen_ai\.prompt|llm\.input_messages)\.(\d+)\./, "user");
  if (!input.length)
    input = messagesOf(pick("input.value", "traceloop.entity.input", "span.input", "user_prompt", "new_context", "ai.request.text", "ai.value", "ai.values"), "user");

  let output = messagesOf(pick("gen_ai.output.messages", "gen_ai.completion"), "assistant");
  if (!output.length) output = indexed(content, /^(?:gen_ai\.completion|llm\.output_messages)\.(\d+)\./, "assistant");
  if (!output.length) {
    const parts: AiPart[] = [];
    const reasoning = pick("ai.response.reasoning");
    const reply = pick("ai.response.text", "ai.response.object");
    if (reasoning) parts.push({ type: "reasoning", text: reasoning });
    if (reply) parts.push({ type: "text", text: reply });
    const calls = parseJson(pick("ai.response.toolCalls"));
    // The AI SDK leaves the type out of the calls it lists here.
    if (Array.isArray(calls)) parts.push(...calls.flatMap((call) => partOf(isRecord(call) ? { ...call, type: "tool-call" } : call)));
    if (parts.length) output = [{ role: "assistant", parts }];
  }
  if (!output.length) output = messagesOf(pick("output.value", "traceloop.entity.output", "span.output", "response.model_output"), "assistant");

  const system = messagesOf(pick("gen_ai.system_instructions", "user_system_prompt", "system_prompt_preview"), "system").map((message) => ({
    ...message,
    role: "system" as const,
  }));
  return {
    system: [...system, ...input.filter((message) => message.role === "system")],
    input: input.filter((message) => message.role !== "system"),
    output,
    tools: toolsOf(pick("gen_ai.tool.definitions", "ai.prompt.tools")),
  };
}

export function messageText(message: AiMessage): string {
  return message.parts
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n")
    .trim();
}

/** What the person last asked, for the lists: the last user message with text in it. */
export function lastUserText(content: AiContent, kind: AiKind): string | undefined {
  if (kind === "tool") return undefined;
  const { input } = readExchange(content, kind);
  for (let i = input.length - 1; i >= 0; i--) {
    const message = input[i] as AiMessage;
    const text = message.role === "user" ? messageText(message) : "";
    if (text) return text;
  }
  return undefined;
}
