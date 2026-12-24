import { describe, expect, test } from "bun:test";
import { alertScheduleProblem } from "@loglane/core/alert-schedule";
import { toolLogo } from "./ai-logos";
import {
  agentsPath,
  aiMetricQuery,
  aiRowMetricQuery,
  aiTableQuery,
  argumentsText,
  eventsConversation,
  metricAlert,
  rowAlert,
  stuckAlert,
  summarizeScores,
  threadBlocks,
  thumbsSplit,
} from "./ai";
import type { ThreadItem } from "@loglane/telemetry/ai";
import {
  AI_ALERT_TEMPLATES,
  type AiSpanInfo,
  change,
  costText,
  failureChange,
  formatCost,
  modelLogo,
  outcomesOf,
  parseJson,
  reasonOf,
  scoreText,
  threadOutcome,
  threadRows,
} from "./ai";

describe("costs", () => {
  test("a small cost is never shown as nothing", () => {
    expect([0, 0.00012, 0.0345, 1.5, 1234.5].map(formatCost)).toEqual(["$0", "$0.00012", "$0.035", "$1.50", "$1,234.50"]);
    expect(formatCost(1e-9)).toBe("<$0.000001");
  });
  test("calls without a price are not free", () => {
    expect(costText({ cost: 0, calls: 3, unpricedCalls: 3 })).toBe("Unpriced");
    expect(costText({ cost: 0, calls: 0, unpricedCalls: 0 })).toBe("$0");
    expect(costText({ cost: 2, calls: 3, unpricedCalls: 1 })).toBe("$2.00");
  });
  test("a change needs something to compare with", () => {
    expect(change(5, 0)).toBeNull();
    expect(change(null, 3)).toBeNull();
    expect([change(150, 100), change(50, 100), change(100, 100), change(5000, 100)]).toEqual(["+50%", "-50%", "no change", "50x"]);
  });
});

const item = (over: Partial<ThreadItem> & Pick<ThreadItem, "message">): ThreadItem => ({ type: "message", at: 100, traceId: "t", spanId: "s1", direction: "output", ...over });
const span = (over: Partial<AiSpanInfo>): AiSpanInfo => ({ traceId: "t", spanId: "s1", kind: "model", dataset: "d", startMs: 0, durationMs: 100, ...over }) as AiSpanInfo;

describe("a thread", () => {
  const call = item({ message: { role: "assistant", parts: [{ type: "tool_call", id: "c1", name: "refund", arguments: "{}" }] } });
  const result = item({ at: 300, spanId: "s2", direction: "input", message: { role: "tool", parts: [{ type: "tool_result", id: "c1", result: "done" }] } });

  test("a tool's result and its run are shown with the call that asked for it", () => {
    const rows = threadRows([call, result], [span({}), span({ spanId: "x", kind: "tool", tool: "refund", startMs: 120, error: "Declined" })]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ message: { call: { spanId: "s1" }, parts: [{ name: "refund", output: "done", span: { spanId: "x", error: "Declined" } }] } });
  });

  test("a failed call without a reply is still shown, where it happened", () => {
    const rows = threadRows([call], [span({}), span({ spanId: "s9", startMs: 500, error: "Overloaded" })]);
    expect(rows.map((row) => row.type)).toEqual(["message", "failure"]);
    expect(rows[1]).toMatchObject({ recovered: true });
    expect(threadRows([], [span({ error: "Overloaded" })], [{ traceId: "t", spanId: "s1" }])).toMatchObject([{ recovered: false }]);
  });

  test("a result without its call stands alone", () => {
    expect(threadRows([result], [])).toMatchObject([{ message: { parts: [{ type: "tool_result", result: "done" }] } }]);
  });
});

describe("outcomes", () => {
  const row = { failed: false, failure: null, ratedDown: null, stuckCalls: null, expensive: false, failures: 0 };
  const failure = { kind: "tool" as const, name: "refund", error: "Timeout", at: 1 };
  test("a retry that worked is not a failure", () => {
    expect(outcomesOf({ ...row, failures: 2 })).toEqual(["recovered"]);
    expect(reasonOf({ ...row, failures: 2 })?.bad).toBe(false);
    expect(outcomesOf(row)).toEqual(["ok"]);
    expect(reasonOf(row)).toBeNull();
  });
  test("what broke says more than the thumbs down it got", () => {
    const both = { ...row, failed: true, failure, ratedDown: { comment: "Bad", user: null }, failures: 1 };
    expect(outcomesOf(both)).toEqual(["failed", "down"]);
    expect(reasonOf(both)).toEqual({ text: "refund failed: Timeout", bad: true });
  });
  test("a thread opens with what never worked, then with a thumbs down, then with a recovery", () => {
    const thread = (over: object) => ({ unresolved: [], spans: [], totals: { failures: 0 }, ...over }) as unknown as Parameters<typeof threadOutcome>[0];
    const down = { name: "thumbs", value: 0, comment: "No", user: "ada" };
    expect(threadOutcome(thread({ unresolved: [{ ...failure, traceId: "t", spanId: "s" }] }), [down])).toMatchObject({ tone: "error", detail: "Timeout", span: { spanId: "s" } });
    expect(threadOutcome(thread({}), [down]).title).toBe("Rated down by ada");
    expect(threadOutcome(thread({ totals: { failures: 1 } }), [])).toMatchObject({ tone: "ok", title: "Recovered" });
    expect(threadOutcome(thread({ spans: Array.from({ length: 51 }, () => span({})) }), [])).toMatchObject({ tone: "warning" });
    expect(threadOutcome(thread({}), []).title).toBe("Nothing failed");
  });
  test("a run that went on and on is worth a look, whatever it cost", () => {
    const stuck = { ...row, stuckCalls: 64, expensive: true };
    expect(outcomesOf(stuck)).toEqual(["stuck", "expensive"]);
    expect(reasonOf(stuck)).toEqual({ text: "May be stuck: 64 model calls in one run", bad: false });
  });
});

test("every ready-made alert can be saved as it is", () => {
  for (const { draft } of AI_ALERT_TEMPLATES) {
    const rule = draft();
    expect(alertScheduleProblem(rule)).toBeNull();
    expect(rule.name).not.toBe("");
    expect(rule.query.calculations).toHaveLength(1);
  }
});

test("a thumbs score reads as up or down, any other as its number", () => {
  expect([scoreText({ name: "thumbs", value: 1 }), scoreText({ name: "thumbs", value: 0 }), scoreText({ name: "accuracy", value: 1 })]).toEqual(["Up", "Down", "1"]);
});

test("a model shows who makes it, wherever it runs", () => {
  const logos = [
    ["claude-sonnet-5-6"],
    ["us.anthropic.claude-opus-5-6-v1:0", "aws.bedrock"],
    ["gpt-6-luna"],
    ["openai/o3-mini"],
    ["my-model", "openai"],
    ["my-model", "acme"],
    ["foo1-large"],
    ["us.amazon.nova-lite-v1:0", "aws.bedrock"],
    ["meta/muse-spark-1.3", "openrouter"],
    ["phi-4-mini", "azure"],
    ["nova-3", "deepgram"],
    ["qwen3-coder-flash", "alibaba"],
    ["accounts/fireworks/models/glm-5p3", "fireworks-ai"],
    ["accounts/fireworks/models/ember-1", "fireworks-ai"],
    ["us.moonshotai.kimi-k3", "aws.bedrock"],
    ["nvidia/llama-3.3-nemotron-super", "openrouter"],
    ["my-model", "cerebras"],
  ];
  expect(logos.map(([model, provider]) => modelLogo(model, provider))).toEqual([
    "Anthropic",
    "Anthropic",
    "Openai",
    "Openai",
    "Openai",
    null,
    null,
    "Aws",
    "Meta",
    "Microsoft",
    null,
    "Qwen",
    "Zai",
    "Fireworks",
    "Kimi",
    "Nvidia",
    "Cerebras",
  ]);
  expect(modelLogo(null)).toBeNull();
});

test("only JSON that can be shown exactly goes to the viewer", () => {
  expect(parseJson('{"id":"12345678901234567890","a.b":1}')).toEqual({ id: "12345678901234567890", "a.b": 1 });
  expect(parseJson("[1]")).toEqual([1] as never);
  expect(["hello", "42", "{broken", '{"id":12345678901234567890}'].map(parseJson)).toEqual([null, null, null, null]);
});

test("the share of failed conversations says what it was", () => {
  const totals = (failedConversations: number, conversations: number) => ({ failedConversations, conversations }) as Parameters<typeof failureChange>[0];
  expect(failureChange(totals(21, 131), totals(1, 60))).toBe("16% failed, was 1.7% the period before");
  expect(failureChange(totals(1, 4), totals(0, 0))).toBe("25% failed");
  expect(failureChange(totals(0, 0), totals(1, 2))).toBeNull();
});

describe("the blocks of a thread", () => {
  const say = (role: "user" | "assistant", text: string, over = {}) => item({ message: { role, parts: [{ type: "text", text }] }, ...over });
  const run = (at: number, spanId: string) => item({ at, spanId, message: { role: "assistant", parts: [{ type: "tool_call", id: spanId, name: "search", arguments: "{}" }] } });

  test("everything the agent did between two messages is one group", () => {
    const spans = [
      span({ spanId: "a", startMs: 0, cost: 1 }),
      span({ spanId: "b", startMs: 1000, cost: 2 }),
      span({ spanId: "c", startMs: 2000, cost: 4 }),
      span({ spanId: "t", kind: "tool", tool: "search", startMs: 200, durationMs: 50, error: "Down" }),
    ];
    const blocks = threadBlocks(
      threadRows([say("user", "Hi", { at: 0, direction: "input" }), run(100, "a"), run(1100, "b"), say("assistant", "Done", { at: 2100, spanId: "c" })], spans),
    );
    expect(blocks.map((block) => block.type)).toEqual(["message", "steps", "message"]);
    expect(blocks[1]).toMatchObject({ cost: 3, durationMs: 1100, failed: 1, tools: [{ name: "search", count: 2 }] });
  });
  test("a reply that speaks and calls a tool is a message, then a step, and keeps its cost", () => {
    const both = item({
      message: {
        role: "assistant",
        parts: [
          { type: "text", text: "Let me look" },
          { type: "tool_call", id: "1", name: "search", arguments: "{}" },
        ],
      },
    });
    const blocks = threadBlocks(threadRows([both], [span({ cost: 1 })]));
    expect(blocks.map((block) => block.type)).toEqual(["message", "steps"]);
    expect(blocks[1]).toMatchObject({ cost: 0 });
    expect(new Set(blocks.map((block) => block.key)).size).toBe(2);
  });
  test("nothing said, nothing shown", () => expect(threadBlocks([])).toEqual([]));
});

test("arguments read as words", () => {
  expect(argumentsText('{"order_id":"FW-1","limit":3,"tags":["a"]}')).toBe('order_id: FW-1, limit: 3, tags: ["a"]');
  expect(argumentsText("plain\n text")).toBe("plain text");
});

test("a tool of a known product shows its logo", () => {
  expect(["slack_read_channel", "mcp__github__get_commit", "issue_refund", "constructor", null].map(toolLogo)).toEqual(["Slack", "Github", null, null, null]);
});

describe("Explorer and Agents", () => {
  const range = { kind: "relative" as const, ms: 3_600_000 };
  test("a query about AI spans leads to what it is about, any other nowhere", () => {
    expect(agentsPath(aiMetricQuery("cost", range))).toEqual({ path: "/agents/conversations" });
    expect(agentsPath(aiTableQuery("agent", range))).toEqual({ path: "/agents/agents" });
    expect(agentsPath(aiTableQuery("tool", range))).toEqual({ path: "/agents/tools" });
    const eq = (key: string, value: string) => ({ filters: [{ key, type: "string" as const, operation: "eq" as const, value }], groupBys: [], calculations: [] });
    expect(agentsPath(eq("$ai.tool", "refund"))).toEqual({ path: "/agents/conversations", query: { tool: "refund" } });
    expect(agentsPath(eq("$ai.conversation", "c1"))).toEqual({ path: "/agents/conversations/thread", query: { conversation: "c1" } });
    expect(agentsPath(eq("$metadata.service", "api"))).toBeNull();
  });
  test("a row's charts count what its table counts", () => {
    const keys = (by: "tool" | "user", metric: "cost" | "errors") => aiRowMetricQuery(by, "x", metric, range).filters.map(({ key, value }) => [key, value]);
    expect(keys("user", "cost")).toEqual([
      ["$ai.kind", "model"],
      ["$ai.user", "x"],
    ]);
    expect(keys("tool", "errors").slice(0, 2)).toEqual([
      ["$ai.kind", "tool"],
      ["$ai.tool", "x"],
    ]);
    expect(keys("tool", "errors")).toHaveLength(3);
  });
  test("events lead to their conversation, or to their trace", () => {
    const event = (source: Record<string, unknown>) => ({ source, $metadata: { traceId: "t1" } });
    expect(eventsConversation([event({}), event({ "$ai.kind": "model" }), event({ "$ai.kind": "tool", "$ai.conversation": "c1" })])).toEqual({
      conversationId: "c1",
      traceId: null,
    });
    expect(eventsConversation([event({ "$ai.kind": "model" })])).toEqual({ conversationId: null, traceId: "t1" });
    expect(eventsConversation([event({})])).toBeNull();
  });
});

test("every rule offered next to a number, a row or a conversation can be saved as it is", () => {
  const drafts = [
    ...(["cost", "tokens", "calls", "errors"] as const).map(metricAlert),
    ...(["model", "agent", "tool", "user"] as const).map((by) => rowAlert(by, "x")),
    stuckAlert(),
  ];
  for (const draft of drafts) {
    expect(draft && alertScheduleProblem(draft)).toBeNull();
    expect(draft?.name).toBeTruthy();
  }
});

test("thumbs split into up and down, and other scores do not", () => {
  const given = [1, 1, 0].map((value) => ({ name: "thumbs", value }));
  const [thumbs, accuracy] = summarizeScores([...given, { name: "accuracy", value: 0.5 }]);
  expect(thumbs && thumbsSplit(thumbs)).toEqual({ up: "67%", down: "33%", ups: 2, downs: 1 });
  expect(accuracy).toEqual({ name: "accuracy", count: 1, average: 0.5 });
  expect(accuracy && thumbsSplit(accuracy)).toBeNull();
});
