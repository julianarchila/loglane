import { expect, test } from "bun:test";
import { AI_DOUBLES } from "@loglane/receptors/processor/ai";
import { type FailedRun, findProblems } from "./health";
import { idBatches, longTracesSql } from "./sql";

const group = (name: string, calls: number, errors: number, unpricedCalls = 0) => ({ name, calls, errors, errorRate: errors / calls, unpricedCalls });
const run = (id: string, over: Partial<FailedRun>): [string, FailedRun] => [`c:${id}`, { id, failure: null, ratedDown: null, ...over }];
const refund = { kind: "tool" as const, name: "refund", error: "Timeout", at: 1 };

test("problems are ranked by how many conversations they hurt, a missing price last", () => {
  const down = { comment: null, user: null };
  const problems = findProblems({
    health: { failed: new Map([run("a", { failure: refund }), run("b", { failure: refund, ratedDown: down }), run("c", { ratedDown: down }), run("d", { ratedDown: down })]) },
    tools: [group("refund", 10, 4), group("flaky", 20, 5), group("fine", 1000, 4), group("rare", 1, 1)],
    models: [group("private", 10, 0, 10)],
    long: [{ traceId: "t", conversationId: null, calls: 80 }],
  });
  expect(problems.map((problem) => [problem.kind, "conversations" in problem ? problem.conversations : null])).toEqual([
    ["rating", 3],
    ["tool", 2],
    ["runaway", 1],
    // Every failure of this one was made up for.
    ["tool", 0],
    ["price", null],
  ]);
  expect(problems[1]).toMatchObject({ name: "refund", error: "Timeout", errorRate: 0.4 });
});

test("a healthy window has no problems", () => {
  expect(findProblems({ health: { failed: new Map() }, tools: [group("a", 100, 1)], models: [group("m", 100, 0)], long: [] })).toEqual([]);
});

test("every id is asked about, in queries Analytics Engine accepts", () => {
  const ids = Array.from({ length: 900 }, (_, i) => `conversation-with-a-fairly-long-id-${i}`);
  const batches = idBatches(ids);
  expect(batches.flat()).toEqual(ids);
  for (const batch of batches) expect(batch.map((id) => `'${id}'`).join(", ").length * 2).toBeLessThan(8_000);
  expect(idBatches(["x".repeat(20_000), "ok"])).toEqual([["ok"]]);
});

test("a long trace is told by the calls that arrived, not by what its points stand for", () => {
  const sql = longTracesSql({ workspaceId: `ws_${"0".repeat(32)}`, table: "ai", timeframe: { from: 0, to: 1000 } }, 50);
  expect(sql).toContain(`SUM(double${AI_DOUBLES.indexOf("traceCalls") + 1}) AS calls`);
  expect(sql).not.toContain("_sample_interval");
});
