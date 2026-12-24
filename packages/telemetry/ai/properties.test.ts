import { expect, test } from "bun:test";
import * as hegel from "@hegeldev/hegel";
import * as gs from "@hegeldev/hegel/generators";
import { type AiRecord, aiContentOf, aiSpanOf, buildThread, lastUserText, readExchange } from ".";

// What applications send as messages is whatever their SDK made of it: any JSON, cut JSON, or plain text.
const KEYS = [
  "gen_ai.input.messages",
  "gen_ai.output.messages",
  "gen_ai.system_instructions",
  "gen_ai.prompt.0.content",
  "gen_ai.prompt.0.role",
  "ai.prompt.messages",
  "ai.response.toolCalls",
  "input.value",
  "output.value",
  "gen_ai.tool.call.arguments",
];
const words = gs.sampledFrom(["user", "assistant", "tool", "text", "tool_call", "tool-result", "reasoning", "", "{", "[]", "null", "é\u0000", "hello"]);
const field = gs.sampledFrom(["role", "content", "parts", "type", "text", "id", "name", "arguments", "result", "input", "messages", "tool_calls", "function"]);

function anything(tc: hegel.TestCase, depth: number): unknown {
  const kind = tc.draw(gs.integers({ minValue: 0, maxValue: depth > 0 ? 6 : 3 }));
  if (kind === 0) return null;
  if (kind === 1) return tc.draw(gs.booleans());
  if (kind === 2) return tc.draw(gs.integers({ minValue: -5, maxValue: 5 }));
  if (kind === 3) return tc.draw(words);
  const size = tc.draw(gs.integers({ minValue: 0, maxValue: 3 }));
  if (kind === 4) return Array.from({ length: size }, () => anything(tc, depth - 1));
  return Object.fromEntries(Array.from({ length: size + 1 }, () => [tc.draw(field), anything(tc, depth - 1)]));
}

test("any text sent as messages is read without failing, and every message can be drawn", () =>
  hegel.test(
    (tc) => {
      const attributes: Record<string, unknown> = { "gen_ai.operation.name": "chat", "gen_ai.request.model": "m" };
      for (const key of tc.draw(gs.arrays(gs.sampledFrom(KEYS), { minSize: 1, maxSize: 4 }))) {
        const text = JSON.stringify(anything(tc, 4));
        attributes[key] = tc.draw(gs.booleans()) ? text : text.slice(0, tc.draw(gs.integers({ minValue: 0, maxValue: text.length })));
      }
      const span = aiSpanOf(attributes);
      const content = aiContentOf(attributes)?.content;
      if (!span || !content) return;
      const exchange = readExchange(content, span.kind);
      for (const { role, parts } of [...exchange.system, ...exchange.input, ...exchange.output]) {
        expect(["system", "user", "assistant", "tool"]).toContain(role);
        for (const part of parts) for (const [name, value] of Object.entries(part)) if (value !== undefined) expect([name, typeof value]).toEqual([name, "string"]);
      }
      expect(typeof (lastUserText(content, span.kind) ?? "")).toBe("string");
      const record = { ...span, traceId: "t", spanId: "s", dataset: "d", startMs: 1, durationMs: 1, content } as AiRecord;
      const { items } = buildThread([record]);
      // The same call again, as a retried turn repeats it, adds none of its prompt a second time.
      const again = buildThread([record, { ...record, spanId: "s2", startMs: 5 }]).items;
      expect(again.filter((item) => item.direction === "input").length).toBe(items.filter((item) => item.direction === "input").length);
    },
    { testCases: 300 },
  ));
