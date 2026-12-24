import { describe, expect, test } from "bun:test";
import {
  type AiRecord,
  aiAttributes,
  aiContentOf,
  aiSpanOf,
  buildThread,
  isAiContentKey,
  lastUserText,
  MAX_AI_CONTENT_CHARS,
  newMessages,
  priceSpan,
  readExchange,
  sanitizeAiPrices,
} from ".";

const chat = (overrides: Record<string, unknown> = {}) => ({
  "gen_ai.operation.name": "chat",
  "gen_ai.provider.name": "openai",
  "gen_ai.request.model": "gpt-6-luna",
  "gen_ai.usage.input_tokens": 1000,
  "gen_ai.usage.output_tokens": 200,
  ...overrides,
});

describe("aiSpanOf", () => {
  test("an ordinary span is not an AI span", () => {
    expect(aiSpanOf({ "http.route": "/users", "session.id": "s1", "user.id": "u1" })).toBeNull();
    // An OpenInference-style key alone says nothing about a model.
    expect(aiSpanOf({ "input.value": "x" })).toBeNull();
  });

  test("reads OpenTelemetry's conventions", () => {
    const span = aiSpanOf(
      chat({
        "gen_ai.response.model": "gpt-6-luna-2026-11-01",
        "gen_ai.conversation.id": "conv_1",
        "gen_ai.agent.name": "support",
        "user.id": "u1",
        "gen_ai.usage.cache_read.input_tokens": 400,
        "gen_ai.usage.reasoning.output_tokens": 50,
        "gen_ai.response.finish_reasons.0": "stop",
        "gen_ai.response.time_to_first_chunk": 0.25,
      }),
    );
    expect(span).toMatchObject({
      kind: "model",
      operation: "chat",
      provider: "openai",
      model: "gpt-6-luna-2026-11-01",
      requestModel: "gpt-6-luna",
      agent: "support",
      conversation: "conv_1",
      user: "u1",
      finishReason: "stop",
      timeToFirstTokenMs: 250,
      usage: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 400, cacheWriteTokens: 0, reasoningTokens: 50 },
    });
  });

  test("an agent span that repeats its calls' tokens counts none, and costs nothing itself", () => {
    const span = aiSpanOf(chat({ "gen_ai.operation.name": "invoke_agent", "gen_ai.usage.cost": 3 }));
    expect(span?.kind).toBe("agent");
    expect(span?.usage).toBeUndefined();
    expect(span && priceSpan(span)).toBeNull();
  });

  test("the AI SDK's outer span is the agent and its inner one the model call", () => {
    const usage = { "ai.model.id": "claude-opus-5-5", "ai.model.provider": "anthropic.messages", "ai.usage.promptTokens": 10, "ai.usage.completionTokens": 5 };
    expect(aiSpanOf({ "ai.operationId": "ai.generateText", ...usage })).toMatchObject({ kind: "agent", usage: undefined });
    expect(aiSpanOf({ "ai.operationId": "ai.generateText.doGenerate", ...usage })).toMatchObject({
      kind: "model",
      provider: "anthropic",
      usage: { inputTokens: 10, outputTokens: 5 },
    });
    expect(aiSpanOf({ "ai.operationId": "ai.toolCall", "ai.toolCall.name": "search" })).toMatchObject({ kind: "tool", tool: "search" });
    expect(aiSpanOf({ "ai.operationId": "ai.embed.doEmbed", "ai.model.id": "x", "ai.usage.tokens": 7 })).toMatchObject({ operation: "embeddings", usage: { inputTokens: 7 } });
  });

  test("reads OpenInference and OpenLLMetry", () => {
    expect(aiSpanOf({ "openinference.span.kind": "LLM", "llm.model_name": "gpt-6-luna", "llm.token_count.prompt": 3, "llm.token_count.completion": 4 })).toMatchObject({
      kind: "model",
      usage: { inputTokens: 3, outputTokens: 4 },
    });
    expect(aiSpanOf({ "openinference.span.kind": "TOOL", "tool.name": "lookup" })).toMatchObject({ kind: "tool", tool: "lookup" });
    expect(aiSpanOf({ "traceloop.span.kind": "workflow", "traceloop.entity.name": "triage" })).toMatchObject({ kind: "agent", agent: "triage" });
    expect(aiSpanOf({ "llm.request.type": "chat", "gen_ai.system": "OpenAI", "gen_ai.request.model": "gpt-6-luna" })).toMatchObject({ kind: "model", operation: "chat" });
  });

  test("an input smaller than its cached part left the cached part out", () => {
    const span = aiSpanOf(chat({ "gen_ai.usage.input_tokens": 100, "gen_ai.usage.cache_read.input_tokens": 900, "gen_ai.usage.cache_creation.input_tokens": 50 }));
    expect(span?.usage?.inputTokens).toBe(1050);
  });

  test("odd token values never become NaN or negative", () => {
    const span = aiSpanOf(chat({ "gen_ai.usage.input_tokens": "12", "gen_ai.usage.output_tokens": -4 }));
    expect(span?.usage).toMatchObject({ inputTokens: 12, outputTokens: 0 });
  });
});

describe("cost", () => {
  const cost = (attributes: Record<string, unknown>, overrides = [] as Parameters<typeof priceSpan>[1]) => {
    const span = aiSpanOf(attributes);
    return span && priceSpan(span, overrides);
  };
  test("cached input is charged at its own rate, and a dated model at its family's", () => {
    // gpt-6-luna: $0.1 in, $0.5 out, $0.01 cached.
    const result = cost(
      chat({
        "gen_ai.request.model": "gpt-6-luna-2026-11-01",
        "gen_ai.usage.input_tokens": 1_000_000,
        "gen_ai.usage.cache_read.input_tokens": 1_000_000,
        "gen_ai.usage.output_tokens": 1_000_000,
      }),
    );
    // Over 272k tokens the higher tier applies: $0.02 cached, $0.75 out.
    expect(result?.costSource).toBe("calculated");
    expect(result?.cost).toBeCloseTo(0.77, 10);
  });
  test("what the sender says wins, then the workspace's price, then the list", () => {
    expect(cost(chat({ "gen_ai.usage.cost": 0.5 }), [{ model: "*", input: 1, output: 1 }])).toEqual({ cost: 0.5, costSource: "reported" });
    expect(cost(chat({}), [{ model: "GPT-6-*", input: 1000, output: 0 }])).toEqual({ cost: 1, costSource: "calculated" });
    expect(cost(chat({}))?.cost).toBeCloseTo(0.0002, 10);
  });
  test("a call that reports no tokens is not blamed on a missing price", () => {
    expect(cost({ "gen_ai.operation.name": "chat", "gen_ai.provider.name": "openai", "gen_ai.request.model": "gpt-6-luna" })).toBeNull();
  });

  test("an unknown price is unpriced, never zero", () => {
    expect(cost(chat({ "gen_ai.request.model": "house-model-7b" }))).toEqual({ costSource: "unpriced" });
    expect(cost(chat({ "gen_ai.provider.name": "ollama" }))).toEqual({ costSource: "unpriced" });
    // Groq does not list OpenAI's own model, so OpenAI's price for it would be a guess.
    expect(cost(chat({ "gen_ai.provider.name": "groq" }))).toEqual({ costSource: "unpriced" });
    const span = aiSpanOf(chat({ "gen_ai.request.model": "house-model-7b" }));
    expect(span && "$ai.cost" in aiAttributes(span, { costSource: "unpriced" })).toBe(false);
  });
  test("a gateway's provider/model name finds the maker's price", () => {
    expect(cost(chat({ "gen_ai.provider.name": "my-gateway", "gen_ai.request.model": "anthropic/claude-opus-5-5" }))?.costSource).toBe("calculated");
  });
  test("a model on Bedrock or Vertex is priced however much of its name was sent", () => {
    const cost = (provider: string, model: string) => {
      const span = aiSpanOf(chat({ "gen_ai.provider.name": provider, "gen_ai.request.model": model }));
      return span && priceSpan(span)?.cost;
    };
    const opus = cost("aws.bedrock", "anthropic.claude-opus-5-5");
    expect(opus).toBeGreaterThan(0);
    expect(cost("aws.bedrock", "claude-opus-5-5")).toBe(opus as number);
    expect(cost("aws.bedrock", "claude-opus-5-5-v1:0")).toBe(opus as number);
    expect(cost("aws.bedrock", "nova-pro")).toBe(cost("aws.bedrock", "amazon.nova-pro-v1:0") as number);
    expect(cost("aws.bedrock", "someone-elses-model")).toBeUndefined();
    expect(cost("gcp.vertex_ai", "claude-opus-5-5")).toBeGreaterThan(0);
  });
  test("stored prices are read defensively", () => {
    expect(sanitizeAiPrices([{ model: "a", input: 1, output: 2, cacheRead: "x" }, { model: "", input: 1, output: 1 }, { model: "b", input: -1, output: 1 }, null])).toEqual([
      { model: "a", input: 1, output: 2, cacheRead: null, cacheWrite: null },
    ]);
  });
});

describe("content", () => {
  test("takes the prompts and replies only, up to the limit", () => {
    expect(isAiContentKey("gen_ai.prompt.0.content")).toBe(true);
    expect(isAiContentKey("gen_ai.usage.input_tokens")).toBe(false);
    const taken = aiContentOf({ "gen_ai.input.messages": "x".repeat(MAX_AI_CONTENT_CHARS), "gen_ai.output.messages": "y", "gen_ai.request.model": "m" });
    expect(taken?.truncated).toBe(true);
    expect(Object.keys(taken?.content ?? {})).toEqual(["gen_ai.input.messages"]);
    expect(aiContentOf({ "gen_ai.request.model": "m" })).toBeNull();
  });

  const said = (content: Record<string, string>) => readExchange(content, "model");
  test("reads OpenTelemetry parts", () => {
    const exchange = said({
      "gen_ai.system_instructions": JSON.stringify([{ type: "text", content: "Be brief" }]),
      "gen_ai.input.messages": JSON.stringify([
        { role: "user", parts: [{ type: "text", content: "Weather?" }] },
        { role: "assistant", parts: [{ type: "tool_call", id: "c1", name: "weather", arguments: { city: "Paris" } }] },
        { role: "tool", parts: [{ type: "tool_call_response", id: "c1", response: "rain" }] },
      ]),
      "gen_ai.output.messages": JSON.stringify([{ role: "assistant", parts: [{ type: "text", content: "Rain." }], finish_reason: "stop" }]),
    });
    expect(exchange.system).toEqual([{ role: "system", parts: [{ type: "text", text: "Be brief" }] }]);
    expect(exchange.input[1]?.parts).toEqual([{ type: "tool_call", id: "c1", name: "weather", arguments: '{"city":"Paris"}' }]);
    expect(exchange.input[2]?.parts).toEqual([{ type: "tool_result", id: "c1", name: undefined, result: "rain" }]);
    expect(exchange.output[0]?.parts).toEqual([{ type: "text", text: "Rain." }]);
  });

  test("reads OpenAI, Anthropic and AI SDK messages", () => {
    const openai = said({
      "gen_ai.prompt": JSON.stringify([
        { role: "developer", content: "Rules" },
        { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "f", arguments: "{}" } }] },
        { role: "tool", tool_call_id: "c1", content: "42" },
      ]),
    });
    expect(openai.system).toHaveLength(1);
    expect(openai.input.map((message) => message.parts[0]?.type)).toEqual(["tool_call", "tool_result"]);
    const anthropic = said({
      "input.value": JSON.stringify({
        system: "S",
        messages: [
          {
            role: "user",
            content: [
              { type: "tool_result", tool_use_id: "t", content: [{ type: "text", text: "ok" }] },
              { type: "image", source: {} },
            ],
          },
        ],
      }),
    });
    expect(anthropic.input[0]?.parts).toEqual([
      { type: "tool_result", id: "t", name: undefined, result: "ok" },
      { type: "other", label: "image" },
    ]);
    const sdk = said({
      "ai.prompt.messages": JSON.stringify([{ role: "user", content: [{ type: "text", text: "Hi" }] }]),
      "ai.response.text": "Hello",
      "ai.response.toolCalls": JSON.stringify([{ toolCallId: "x", toolName: "g", input: { a: 1 } }]),
    });
    expect(sdk.output[0]?.parts).toEqual([
      { type: "text", text: "Hello" },
      { type: "tool_call", id: "x", name: "g", arguments: '{"a":1}' },
    ]);
  });

  test("reads one attribute per message, in order", () => {
    const exchange = said({
      "gen_ai.prompt.10.role": "user",
      "gen_ai.prompt.10.content": "last",
      "gen_ai.prompt.2.role": "user",
      "gen_ai.prompt.2.content": "first",
      "gen_ai.completion.0.content": "done",
    });
    expect(exchange.input.map((message) => message.parts)).toEqual([[{ type: "text", text: "first" }], [{ type: "text", text: "last" }]]);
    expect(exchange.output[0]).toMatchObject({ role: "assistant" });
    expect(
      said({ "llm.output_messages.0.message.tool_calls.0.tool_call.function.name": "f", "llm.output_messages.0.message.tool_calls.0.tool_call.function.arguments": "{}" }).output[0]
        ?.parts,
    ).toEqual([{ type: "tool_call", id: undefined, name: "f", arguments: "{}" }]);
  });

  test("text that is no format, and JSON cut short, is shown as it is", () => {
    const cut = '[{"role":"user","parts":[{"type":"te';
    expect(said({ "gen_ai.input.messages": cut }).input).toEqual([{ role: "user", parts: [{ type: "text", text: cut }] }]);
    expect(said({ "input.value": '{"question":"why"}' }).input).toEqual([{ role: "user", parts: [{ type: "text", text: '{"question":"why"}' }] }]);
  });

  test("the last thing the person asked skips tool results", () => {
    expect(
      lastUserText(
        {
          "gen_ai.input.messages": JSON.stringify([
            { role: "user", content: "Refund me" },
            { role: "tool", tool_call_id: "1", content: "ok" },
          ]),
        },
        "model",
      ),
    ).toBe("Refund me");
  });
});

describe("buildThread", () => {
  const user = (content: string) => ({ role: "user", content });
  const assistant = (content: string) => ({ role: "assistant", content });
  let clock = 0;
  const call = (input: unknown[], output: string, overrides: Partial<AiRecord> = {}): AiRecord => {
    clock += 100;
    return {
      traceId: "t",
      spanId: `s${clock}`,
      dataset: "otel",
      kind: "model",
      operation: "chat",
      startMs: clock,
      durationMs: 10,
      content: { "gen_ai.input.messages": JSON.stringify(input), "gen_ai.output.messages": JSON.stringify([assistant(output)]) },
      ...overrides,
    };
  };
  const texts = (records: AiRecord[]) => buildThread(records).items.map((item) => item.message.parts.map((part) => (part.type === "text" ? part.text : part.type)).join());

  test("a history sent again with every call is shown once", () => {
    const first = call([user("a")], "b");
    const second = call([user("a"), assistant("b"), user("c")], "d");
    expect(texts([second, first])).toEqual(["a", "b", "c", "d"]);
  });
  test("saying the same thing twice shows it twice", () => {
    expect(texts([call([user("yes")], "ok"), call([user("yes"), assistant("ok"), user("yes")], "ok")])).toEqual(["yes", "ok", "yes", "ok"]);
  });
  test("a history that lost its start still lines up", () => {
    expect(texts([call([user("a")], "b"), call([assistant("b"), user("a")], "c")])).toEqual(["a", "b", "a", "c"]);
  });
  test("a summarised history shows only what was not said", () => {
    expect(newMessages(["a", "b", "c"], ["summary", "c", "d"])).toEqual([0, 2]);
  });
  test("a run sent in several parts is one agent's, and says nothing twice", () => {
    const agent = { ...call([], "", { content: undefined }), kind: "agent" as const, spanId: "root", agent: "main" };
    const first = call([user("a")], "b", { spanId: "one", parentSpanId: "root", agent: "main", startMs: 1 });
    const later = call([user("a"), { role: "assistant", parts: [{ type: "text", content: "b" }] }, user("c")], "d", {
      spanId: "two",
      parentSpanId: "root",
      agent: undefined,
      startMs: 9,
    });
    expect(buildThread([agent, first, later]).items).toHaveLength(4);
  });
  test("agents keep apart, and calls without content are counted", () => {
    const thread = buildThread([call([user("a")], "b", { agent: "main" }), call([user("a")], "x", { agent: "helper" }), call([], "", { content: undefined })]);
    expect(thread.items).toHaveLength(4);
    expect(thread.withoutContent).toBe(1);
  });
});

test("a huge number in an attribute's name costs nothing", () => {
  const started = performance.now();
  const { input } = readExchange(
    { "gen_ai.prompt.0.role": "assistant", "gen_ai.prompt.0.tool_calls.4000000000.name": "late", "gen_ai.prompt.0.tool_calls.1.name": "early" },
    "model",
  );
  expect(input[0]?.parts.map((part) => part.type === "tool_call" && part.name)).toEqual(["early", "late"]);
  expect(performance.now() - started).toBeLessThan(500);
});
