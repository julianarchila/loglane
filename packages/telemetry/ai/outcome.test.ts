import { expect, test } from "bun:test";
import { isThumbsDown, mainFailure, unresolvedFailures } from ".";

const step = (kind: "model" | "tool" | "agent", startMs: number, error?: string, name = "x") => ({ kind, startMs, error, tool: name, agent: name });
const at = (steps: ReturnType<typeof step>[]) => unresolvedFailures(steps).map((item) => item.startMs);

test("a failure is made up for only when the same step works afterwards", () => {
  expect(at([step("tool", 1, "down"), step("tool", 2)])).toEqual([]);
  expect(at([step("tool", 1), step("tool", 2, "down")])).toEqual([2]);
  expect(at([step("tool", 1, "down", "refund"), step("tool", 2, undefined, "lookup")])).toEqual([1]);
  // The reply that apologises for a refund that never happened does not make up for it.
  expect(at([step("tool", 1, "down"), step("model", 2)])).toEqual([1]);
  // Falling back to another model does make up for a failed call.
  expect(at([step("model", 1, "busy", "a"), step("model", 2, undefined, "b")])).toEqual([]);
  expect(at([])).toEqual([]);
});

test("the inner step is named as the cause, and the latest of its kind", () => {
  expect(
    mainFailure([
      { kind: "agent", at: 9 },
      { kind: "tool", at: 1 },
      { kind: "tool", at: 3 },
    ]),
  ).toEqual({ kind: "tool", at: 3 });
  expect(mainFailure([])).toBeNull();
});

test("only a thumbs score can be a thumbs down", () => {
  expect([0, -1, 1].map((value) => isThumbsDown({ name: "Thumbs", value }))).toEqual([true, true, false]);
  expect(isThumbsDown({ name: "accuracy", value: 0 })).toBe(false);
});
