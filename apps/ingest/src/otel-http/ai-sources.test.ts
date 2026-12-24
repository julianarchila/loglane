import { describe, expect, mock, test } from "bun:test";
import { getEventsFromPayload } from "@loglane/otel/processors";
import type { TelemetryReceptorsMetrics } from "@loglane/receptors";
import { TelemetryFastPath } from "@loglane/receptors/processor/fast-path";
import { type AiRecord, buildThread } from "@loglane/telemetry/ai";
import { DEFAULT_DATASET_SETTINGS } from "@loglane/telemetry/datasets";
import type { Entry } from "@loglane/telemetry/models";

mock.module("@loglane/core/logger", () => ({ error: mock(), info: mock(), warn: mock() }));
const { ingest } = await import("@loglane/receptors/processor");

// What each product sends, through the same decoding and ingest as a real export. Claude Code, TanStack AI, Pydantic AI,
// LangChain, LiteLLM, the AI SDK and MCP are as their own exports have it; the rest are by their documentation.

type Value = string | number | boolean | string[];
type Attributes = Record<string, Value>;
interface Sent {
  id: string;
  parent?: string;
  name: string;
  attributes?: Attributes;
  events?: Array<{ name: string; attributes: Attributes }>;
}
const any = (value: Value): object => {
  if (Array.isArray(value)) return { arrayValue: { values: value.map(any) } };
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { boolValue: value };
  return Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value };
};
const list = (attributes: Attributes = {}) => Object.entries(attributes).map(([key, value]) => ({ key, value: any(value) }));
const hex = (id: string, length: number) => Buffer.from(id).toString("hex").padEnd(length, "0").slice(0, length);
const startNs = BigInt(Date.now()) * 1_000_000n;

async function decode(payload: object, signal: "traces" | "logs") {
  return await getEventsFromPayload({ slug: "otel", settings: DEFAULT_DATASET_SETTINGS } as never, "application/json", new TextEncoder().encode(JSON.stringify(payload)), signal);
}

async function store(entries: Entry[], signal: "traces" | "logs", aiContent: boolean) {
  const objects: string[] = [];
  const env = { TELEMETRY_PIPELINE: { send: async () => {} }, AI_CONTENT: { put: async (_: string, body: string) => void objects.push(body) } };
  const metrics = { received: mock(), dropped: mock(), ingested: mock() } as unknown as TelemetryReceptorsMetrics;
  const fastPath = new TelemetryFastPath({ writeDataPoint: () => {} }, undefined, { writeDataPoint: () => {} });
  const dataset = { slug: "otel", settings: { ...DEFAULT_DATASET_SETTINGS, aiContent } };
  await ingest(env as never, metrics, fastPath, { dataset, workspaceId: "ws_1", tokenId: "t", events: [], source: `otel/${signal}` } as never, entries);
  const records = objects.flatMap((body) => (JSON.parse(body) as { spans: AiRecord[] }).spans);
  return { records, by: (name: string) => records.find((record) => record.name === name), entries };
}

async function send(spans: Sent[], { service = "app", scope = "", aiContent = true } = {}) {
  const payload = {
    resourceSpans: [
      {
        resource: { attributes: list({ "service.name": service }) },
        scopeSpans: [
          {
            scope: { name: scope },
            spans: spans.map((span, at) => ({
              traceId: hex("trace", 32),
              spanId: hex(span.id, 16),
              parentSpanId: span.parent && hex(span.parent, 16),
              name: span.name,
              startTimeUnixNano: String(startNs + BigInt(at) * 1_000_000n),
              endTimeUnixNano: String(startNs + 500_000_000n),
              attributes: list(span.attributes),
              events: span.events?.map((event) => ({ name: event.name, timeUnixNano: String(startNs), attributes: list(event.attributes) })),
            })),
          },
        ],
      },
    ],
  };
  return store(await decode(payload, "traces"), "traces", aiContent);
}

async function sendLog(body: string, attributes: Attributes, { service = "app", aiContent = false } = {}) {
  const payload = {
    resourceLogs: [
      {
        resource: { attributes: list({ "service.name": service }) },
        scopeLogs: [{ logRecords: [{ timeUnixNano: String(startNs), body: { stringValue: body }, attributes: list(attributes) }] }],
      },
    ],
  };
  return store(await decode(payload, "logs"), "logs", aiContent);
}

const tokens = (records: AiRecord[]) => records.reduce((sum, { usage }) => sum + (usage ? usage.inputTokens + usage.outputTokens : 0), 0);
const said = (records: AiRecord[]) =>
  buildThread(records).items.map(({ direction, message }) => [direction, message.parts.map((part) => ("text" in part ? part.text : part.type)).join(" ")]);
const usage = (input: number, output: number) => ({ "gen_ai.usage.input_tokens": input, "gen_ai.usage.output_tokens": output });

describe("Claude Code", () => {
  const session = { "session.id": "s1", "user.id": "u1" };
  const spans: Sent[] = [
    { id: "turn", name: "claude_code.interaction", attributes: { ...session, "span.type": "interaction", user_prompt: "Fix the build", "interaction.sequence": 1 } },
    {
      id: "llm",
      parent: "turn",
      name: "claude_code.llm_request",
      attributes: {
        ...session,
        "span.type": "llm_request",
        model: "claude-opus-5-5",
        "gen_ai.system": "anthropic",
        "gen_ai.request.model": "claude-opus-5-5",
        query_source_safe: "repl_main_thread",
        input_tokens: 10,
        output_tokens: 20,
        cache_read_tokens: 1000,
        cache_creation_tokens: 100,
        ttft_ms: 850,
        stop_reason: "tool_use",
        new_context: "Fix the build",
        "response.model_output": "Looking at the error first.",
      },
    },
    {
      id: "tool",
      parent: "turn",
      name: "claude_code.tool",
      attributes: { ...session, "span.type": "tool", tool_name: "Bash", "gen_ai.tool.call.id": "toolu_1", full_command: "npm run build" },
      events: [{ name: "tool.output", attributes: { output: "Build passed", bash_command: "npm run build" } }],
    },
    { id: "wait", parent: "tool", name: "claude_code.tool.blocked_on_user", attributes: { ...session, "span.type": "tool.blocked_on_user" } },
    { id: "exec", parent: "tool", name: "claude_code.tool.execution", attributes: { ...session, "span.type": "tool.execution", "gen_ai.tool.call.id": "toolu_1" } },
  ];

  test("a turn, its model calls and its tools are read, each once", async () => {
    const { records, by } = await send(spans, { service: "claude-code" });
    expect(records.map(({ kind }) => kind).sort()).toEqual(["agent", "model", "tool"]);
    expect(by("claude_code.interaction")).toMatchObject({ agent: "Claude Code", conversation: "s1", user: "u1" });
    expect(by("claude_code.llm_request")).toMatchObject({
      provider: "anthropic",
      model: "claude-opus-5-5",
      finishReason: "tool_use",
      timeToFirstTokenMs: 850,
      // Its own input leaves the cache out.
      usage: { inputTokens: 1110, outputTokens: 20, cacheReadTokens: 1000, cacheWriteTokens: 100 },
      costSource: "calculated",
    });
    expect(by("claude_code.tool")).toMatchObject({ tool: "Bash", content: { full_command: "npm run build", "gen_ai.tool.call.result": "Build passed" } });
    expect(said(records)).toEqual([
      ["input", "Fix the build"],
      ["output", "Looking at the error first."],
    ]);
  });

  test("a sub-agent's calls carry its name, and text that was held back is not a prompt", async () => {
    const { by } = await send([
      { id: "turn", name: "claude_code.interaction", attributes: { user_prompt: "<REDACTED>" } },
      {
        id: "llm",
        parent: "turn",
        name: "claude_code.llm_request",
        attributes: { model: "claude-haiku-5-5", query_source_safe: "agent.builtin.general-purpose", input_tokens: 1, output_tokens: 1 },
      },
    ]);
    expect(by("claude_code.llm_request")?.agent).toBe("general-purpose");
    expect(by("claude_code.interaction")?.content).toBeUndefined();
  });

  test("a dataset that keeps no prompts keeps none from its spans, its events or its logs", async () => {
    const { records, entries } = await send(spans, { service: "claude-code", aiContent: false });
    const logs = [
      await sendLog("claude_code.user_prompt", { "event.name": "user_prompt", prompt: "Fix the build", prompt_length: 13 }),
      await sendLog("claude_code.tool_result", { "event.name": "tool_result", tool_name: "Bash", tool_input: '{"command":"npm run build"}' }),
      await sendLog("claude_code.api_request_body", { "event.name": "api_request_body", body: '{"messages":["Fix the build"]}' }),
    ];
    const kept = JSON.stringify([records, entries, logs.map((log) => log.entries)]);
    for (const secret of ["Fix the build", "npm run build", "Build passed", "Looking at the error"]) expect(kept).not.toContain(secret);
    expect(kept).toContain("prompt_length");
    expect(tokens(records)).toBe(1130);
  });
});

describe("Anthropic", () => {
  const claude = { "gen_ai.provider.name": "anthropic", "gen_ai.request.model": "claude-opus-5-5" };
  const api = { service: "claude-platform", scope: "com.anthropic.claude-platform" };
  const request = { ...claude, "gen_ai.operation.name": "chat", ...usage(100, 50), "anthropic.message.stop_reason": "end_turn" };

  test("a request to the API counts once, however many times it ran the model", async () => {
    const { records } = await send(
      [
        { id: "req", name: "anthropic.messages.create", attributes: request },
        { id: "run1", parent: "req", name: "anthropic.model_request", attributes: { ...claude, ...usage(60, 30) } },
        { id: "search", parent: "req", name: "anthropic.tool_use web_search", attributes: { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": "web_search" } },
        { id: "run2", parent: "req", name: "anthropic.model_request", attributes: { ...claude, ...usage(40, 20) } },
      ],
      api,
    );
    expect(tokens(records)).toBe(150);
    expect(records.map(({ kind }) => kind)).toEqual(["model", "tool"]);
    expect(records[0]?.finishReason).toBe("end_turn");
  });

  test("a request traced by the app is counted from the app's span only", async () => {
    const fromSdk = await send([{ id: "sdk", name: "anthropic.messages.create", attributes: request }], { scope: "com.anthropic.sdk.python" });
    const fromApi = await send([{ id: "api", parent: "sdk", name: "anthropic.messages.create", attributes: request }], api);
    expect(tokens([...fromSdk.records, ...fromApi.records])).toBe(150);
    // Counting the tokens of a prompt is not a model call.
    expect((await send([{ id: "n", name: "anthropic.messages.count_tokens", attributes: claude }], { scope: "com.anthropic.sdk.python" })).records).toEqual([]);
  });

  test("a hosted session is one conversation, read from its turns", async () => {
    const session = { "anthropic.session.id": "sesn_1", "gen_ai.conversation.id": "thread_1" };
    const message = (role: string, content: string) => JSON.stringify([{ role, parts: [{ type: "text", content }] }]);
    const { records, by } = await send(
      [
        {
          id: "turn",
          name: "anthropic.session.turn",
          attributes: {
            ...claude,
            ...session,
            "gen_ai.operation.name": "invoke_agent",
            "gen_ai.agent.name": "Reviewer",
            "gen_ai.input.messages": message("user", "Review this"),
            "gen_ai.output.messages": message("assistant", "Looks good"),
          },
        },
        { id: "run", parent: "turn", name: "anthropic.model_request", attributes: { ...claude, ...session, "gen_ai.operation.name": "chat", ...usage(100, 50) } },
        {
          id: "mcp",
          parent: "turn",
          name: "anthropic.mcp_tool_use search",
          attributes: { ...session, "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": "search", "anthropic.tool_result.content": '[{"type":"text","text":"3 hits"}]' },
        },
        { id: "wire", parent: "mcp", name: "tools/call search", attributes: { "mcp.method.name": "tools/call", "gen_ai.tool.name": "search" } },
      ],
      api,
    );
    expect(tokens(records)).toBe(150);
    expect(records.filter(({ kind }) => kind === "tool")).toHaveLength(1);
    expect(new Set(records.map(({ conversation }) => conversation))).toEqual(new Set(["sesn_1"]));
    expect(by("anthropic.model_request")?.agent).toBe("Reviewer");
    expect(said(records)).toEqual([
      ["input", "Review this"],
      ["output", "Looks good"],
    ]);
  });
});

test("OpenRouter: cached tokens at their own rate, its bill as it is, and the provider it names", async () => {
  const call = {
    "gen_ai.operation.name": "chat",
    "gen_ai.system": "openai",
    "gen_ai.provider.name": "unknown",
    "gen_ai.request.model": "openai/gpt-6-luna",
    ...usage(1000, 100),
    "gen_ai.usage.input_tokens.cached": 800,
    "gen_ai.usage.output_tokens.reasoning": 40,
    "gen_ai.usage.total_cost": 0,
    "gen_ai.response.finish_reason": "stop",
    "trace.metadata.openrouter.first_token_ms": 320,
    "gen_ai.prompt": '{"messages":[{"role":"user","content":"Hi"}]}',
    "gen_ai.completion": '{"completion":"Hello","rawRequest":{"temperature":1}}',
    "session.id": "s1",
  };
  const { records } = await send([{ id: "gen", name: "chat openai/gpt-6-luna", attributes: call }], { service: "openrouter" });
  expect(records[0]).toMatchObject({
    provider: "openai",
    conversation: "s1",
    finishReason: "stop",
    timeToFirstTokenMs: 320,
    usage: { inputTokens: 1000, cacheReadTokens: 800, reasoningTokens: 40 },
    cost: 0,
    costSource: "reported",
  });
  expect(said(records)).toEqual([
    ["input", "Hi"],
    ["output", "Hello"],
  ]);
  const { entries } = await send([{ id: "gen", name: "chat", attributes: { ...call, "span.input": "copy of the prompt" } }], { service: "openrouter", aiContent: false });
  expect(JSON.stringify(entries)).not.toMatch(/copy of the prompt|Hello/);
});

test("OpenLIT's 0 for a model it has no price for is not a price", async () => {
  const call = { "gen_ai.operation.name": "chat", "gen_ai.system": "openai", ...usage(1000, 100), "gen_ai.usage.cost": 0 };
  const { records } = await send([
    { id: "known", name: "a", attributes: { ...call, "gen_ai.request.model": "gpt-6-luna" } },
    { id: "own", name: "b", attributes: { ...call, "gen_ai.request.model": "our-own-model" } },
  ]);
  expect(records[0]?.cost).toBeGreaterThan(0);
  expect(records[1]).toMatchObject({ costSource: "unpriced" });
  expect(records[1]?.cost).toBeUndefined();
});

test("OpenClaw: a run's calls are counted, not the span that adds them up", async () => {
  const model = { "gen_ai.system": "anthropic", "gen_ai.request.model": "claude-opus-5-5" };
  const { records, by } = await send(
    [
      { id: "run", name: "openclaw.run", attributes: { "openclaw.agent": "home", "openclaw.session.id": "s1", "input.value": "Turn it off", "output.value": "Done" } },
      { id: "call", parent: "run", name: "openclaw.model.call", attributes: { ...model, "gen_ai.operation.name": "chat", ...usage(100, 50) } },
      {
        id: "cli",
        parent: "run",
        name: "invoke_agent",
        attributes: { ...model, "gen_ai.operation.name": "invoke_agent", "openclaw.model_call.observation_unit": "turn", ...usage(10, 5) },
      },
      { id: "tool", parent: "run", name: "openclaw.tool.execution", attributes: { "gen_ai.tool.name": "lights", "gen_ai.operation.name": "execute_tool" } },
      { id: "sum", name: "openclaw.model.usage", attributes: { ...model, "gen_ai.operation.name": "chat", ...usage(110, 55) } },
    ],
    { service: "openclaw-gateway" },
  );
  expect(tokens(records)).toBe(165);
  expect(records.every(({ conversation }) => conversation === "s1")).toBe(true);
  expect(by("openclaw.tool.execution")).toMatchObject({ kind: "tool", tool: "lights" });
  expect(by("openclaw.run")?.agent).toBe("home");
});

test("Hermes: the step around a call is not another call, and only a real charge is a reported cost", async () => {
  const call = { "gen_ai.operation.name": "chat", "gen_ai.provider.name": "anthropic", "gen_ai.request.model": "claude-opus-5-5", ...usage(100, 50) };
  const { records } = await send(
    [
      {
        id: "root",
        name: "invoke_agent hermes.session",
        attributes: { "gen_ai.operation.name": "invoke_agent", "openinference.span.kind": "AGENT", "gen_ai.agent.name": "coder", "session.id": "s1", ...usage(200, 100) },
      },
      { id: "step", parent: "root", name: "hermes.logical_llm_call", attributes: { ...call, "openinference.span.kind": "CHAIN" } },
      { id: "a", parent: "step", name: "chat a", attributes: { ...call, "openinference.span.kind": "LLM", "hermes.cost.status": "actual", "hermes.cost.usage": 0.5 } },
      { id: "b", parent: "step", name: "chat b", attributes: { ...call, "openinference.span.kind": "LLM", "hermes.cost.status": "estimated", "hermes.cost.usage": 9 } },
    ],
    { service: "hermes-agent" },
  );
  const calls = records.filter(({ kind }) => kind === "model");
  expect(calls.map(({ name, costSource, agent }) => [name, costSource, agent])).toEqual([
    ["chat a", "reported", "coder"],
    ["chat b", "calculated", "coder"],
  ]);
  expect(tokens(records)).toBe(300);
});

describe("TanStack AI", () => {
  const model = { "gen_ai.provider.name": "openai", "gen_ai.system": "openai", "gen_ai.request.model": "gpt-6-luna", "gen_ai.conversation.id": "thread-1" };
  const spans: Sent[] = [
    { id: "root", name: "chat gpt-6-luna", attributes: { ...model, ...usage(300, 30), "tanstack.ai.iterations": 2 } },
    {
      id: "it0",
      parent: "root",
      name: "chat gpt-6-luna #0",
      attributes: { ...model, "gen_ai.operation.name": "chat", ...usage(100, 10) },
      events: [
        { name: "gen_ai.system.message", attributes: { content: "Be brief" } },
        { name: "gen_ai.user.message", attributes: { content: "Weather in Paris?" } },
        { name: "gen_ai.choice", attributes: { content: "Let me check" } },
      ],
    },
    { id: "tool", parent: "it0", name: "execute_tool get_weather", attributes: { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": "get_weather" } },
    { id: "it1", parent: "root", name: "chat gpt-6-luna #1", attributes: { ...model, "gen_ai.operation.name": "chat", ...usage(200, 20) } },
  ];

  test("the span around a chat is the run, and messages sent as events are read", async () => {
    const { records, by } = await send(spans);
    expect(by("chat gpt-6-luna")?.kind).toBe("agent");
    expect(tokens(records)).toBe(330);
    expect(buildThread(records).system).toEqual([{ agent: undefined, text: "Be brief" }]);
    expect(said(records)).toEqual([
      ["input", "Weather in Paris?"],
      ["output", "Let me check"],
    ]);
  });

  test("a dataset that keeps no prompts keeps none from its events", async () => {
    expect(JSON.stringify((await send(spans, { aiContent: false })).entries)).not.toMatch(/Paris|Be brief|Let me check/);
  });
});

describe("spans that wrap another", () => {
  const embed = { "gen_ai.operation.name": "embeddings", "gen_ai.provider.name": "openai", "gen_ai.request.model": "text-embedding-3-small" };
  const chat = { "gen_ai.operation.name": "chat", "gen_ai.system": "openai", "gen_ai.request.model": "gpt-6-luna" };

  test("the AI SDK's embedding is the request that has the tokens", async () => {
    const { records } = await send([
      { id: "outer", name: "embeddings", attributes: embed },
      { id: "inner", parent: "outer", name: "embeddings", attributes: { ...embed, "gen_ai.usage.input_tokens": 8 } },
    ]);
    expect(records).toHaveLength(1);
    expect(records[0]?.usage?.inputTokens).toBe(8);
  });

  test("LiteLLM's proxy request, its call and the provider's request are one call", async () => {
    const { records } = await send([
      { id: "proxy", name: "Received Proxy Server Request", attributes: { ...chat, ...usage(10, 5), "metadata.user_api_key_alias": "team-a" } },
      { id: "call", parent: "proxy", name: "litellm_request", attributes: { ...chat, ...usage(10, 5) } },
      { id: "raw", parent: "call", name: "raw_gen_ai_request", attributes: { "llm.openai.messages": "[]", "gen_ai.system": "openai", "llm.openai.model": "gpt-6-luna" } },
    ]);
    expect(records.map(({ name }) => name)).toEqual(["Received Proxy Server Request"]);
  });

  test("a wrapper that adds up several calls gives way to them", async () => {
    const { records } = await send([
      { id: "outer", name: "outer", attributes: { ...chat, ...usage(30, 3) } },
      { id: "one", parent: "outer", name: "one", attributes: { ...chat, ...usage(10, 1) } },
      { id: "two", parent: "outer", name: "two", attributes: { ...chat, ...usage(20, 2) } },
    ]);
    expect(records.map(({ name }) => name)).toEqual(["one", "two"]);
  });
});

test("MCP: a tool's call is a tool, and the rest of the protocol is not", async () => {
  const { records } = await send([
    { id: "init", name: "initialize", attributes: { "mcp.method.name": "initialize" } },
    { id: "list", name: "tools/list", attributes: { "mcp.method.name": "tools/list" } },
    { id: "call", name: "tools/call search_docs", attributes: { "mcp.method.name": "tools/call" } },
    { id: "outer", name: "execute_tool lookup", attributes: { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": "lookup" } },
    { id: "same", parent: "outer", name: "tools/call lookup", attributes: { "mcp.method.name": "tools/call", "gen_ai.tool.name": "lookup" } },
  ]);
  expect(records.map(({ kind, tool }) => [kind, tool])).toEqual([
    ["tool", "search_docs"],
    ["tool", "lookup"],
  ]);
});

test("MCP: one call is one tool, whoever else on the way has a span for it", async () => {
  const call = { "mcp.method.name": "tools/call" };
  const { records } = await send([
    { id: "client", name: "tools/call get_weather", attributes: { ...call, "gen_ai.tool.name": "get_weather", "gen_ai.operation.name": "execute_tool" } },
    { id: "sdk", parent: "client", name: "MCP send tools/call get_weather", attributes: call },
    { id: "server", parent: "sdk", name: "tools/call get_weather", attributes: { ...call, "gen_ai.tool.name": "get_weather", "gen_ai.operation.name": "execute_tool" } },
  ]);
  expect(records.map(({ tool, spanId }) => [tool, spanId])).toEqual([["get_weather", hex("client", 16)]]);
});

test("Pydantic AI and TanStack AI repeat the conversation on the run, which a dataset that keeps no prompts removes too", async () => {
  const messages = '[{"role":"user","parts":[{"type":"text","content":"Weather in Paris?"}]}]';
  const run = { "gen_ai.operation.name": "invoke_agent", "gen_ai.agent.name": "weather" };
  const pydantic = await send([{ id: "run", name: "invoke_agent weather", attributes: { ...run, "pydantic_ai.all_messages": messages, final_result: "Sunny in Paris" } }], {
    scope: "pydantic-ai",
    aiContent: false,
  });
  const tanstack = await send(
    [{ id: "run", name: "chat", attributes: { "tanstack.ai.iterations": 1, "langfuse.trace.input": messages, "langfuse.observation.output": messages } }],
    { aiContent: false },
  );
  expect(JSON.stringify([pydantic.entries, tanstack.entries])).not.toContain("Paris");
  // The same name on a span of the app's own is the app's.
  const own = await send([{ id: "job", name: "job", attributes: { final_result: "exported" } }], { aiContent: false });
  expect(own.entries[0]?._source).toMatchObject({ final_result: "exported" });
});

test("LangChain: every step is its agent's, and the steps around a call do not repeat what it said", async () => {
  const metadata = '{"lc_agent_name":"weather-agent","langgraph_node":"model"}';
  const { records } = await send(
    [
      { id: "graph", name: "LangGraph", attributes: { "openinference.span.kind": "AGENT", metadata, "input.value": '{"messages":[["user","Hi"]]}' } },
      { id: "node", parent: "graph", name: "model", attributes: { "openinference.span.kind": "CHAIN", metadata, "input.value": '{"messages":[["user","Hi"]]}' } },
      {
        id: "llm",
        parent: "node",
        name: "ChatOpenAI",
        attributes: {
          "openinference.span.kind": "LLM",
          metadata,
          "llm.model_name": "gpt-6-luna",
          "llm.token_count.prompt": 10,
          "llm.token_count.completion": 5,
          "llm.input_messages.0.message.role": "user",
          "llm.input_messages.0.message.content": "Hi",
          "llm.output_messages.0.message.role": "assistant",
          "llm.output_messages.0.message.content": "Hello",
        },
      },
    ],
    { scope: "openinference.instrumentation.langchain" },
  );
  expect(records.map(({ agent }) => agent)).toEqual(["weather-agent", "weather-agent", "weather-agent"]);
  expect(said(records)).toEqual([
    ["input", "Hi"],
    ["output", "Hello"],
  ]);
});

test("LiteLLM's own cost is the reported one", async () => {
  const { records } = await send([
    {
      id: "call",
      name: "litellm_request",
      attributes: { "gen_ai.operation.name": "chat", "gen_ai.system": "openai", "gen_ai.request.model": "gpt-6-luna", ...usage(10, 5), "gen_ai.cost.total_cost": 0.25 },
    },
  ]);
  expect(records[0]).toMatchObject({ cost: 0.25, costSource: "reported" });
});

test("Codex: a dataset that keeps no prompts keeps none from its logs", async () => {
  const { entries } = await sendLog("codex.user_prompt", { "event.name": "codex.user_prompt", prompt: "Refactor it", prompt_length: 11 }, { service: "codex_cli_rs" });
  expect(JSON.stringify(entries)).not.toContain("Refactor it");
  expect(JSON.stringify(entries)).toContain("prompt_length");
});

test("an ordinary event keeps attributes that only share a name with these", async () => {
  const { entries } = await sendLog("Order placed", { prompt: "checkout", content: "3 items", output: "ok" });
  expect(entries[0]?._source).toMatchObject({ prompt: "checkout", content: "3 items", output: "ok" });
});
