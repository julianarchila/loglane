import { expect, test } from "bun:test";
import type { Endpoint } from "./alerts-types";
import { conditionsProblem, newRow, rowText, toDraft, toForm, toRows } from "./endpoint-form";

const endpoint = {
  name: "API",
  group: "",
  url: "https://api.example.com/",
  method: "GET",
  timeoutSeconds: 10,
  conditions: ["[STATUS]   == 200", "[BODY].status == 'ok'", "[BODY].age == [BODY].id"],
  conditionCombination: "or",
  intervalSeconds: 60,
  failureThreshold: 3,
  successThreshold: 2,
  renotifyMinutes: 60,
  destinationIds: [],
  enabled: true,
} as unknown as Endpoint;

test("opening and saving an endpoint keeps its conditions exactly as they were written", () => {
  const form = toForm(endpoint);
  expect(conditionsProblem(form.conditions)).toBeNull();
  expect(toDraft(form)).toMatchObject({ conditions: endpoint.conditions, conditionCombination: "or" });
  // The builder shows the first two; the third compares two fields, so it stays text.
  expect(form.conditions.map((row) => row.parts?.field ?? null)).toEqual(["status", "json", null]);
});

test("a new line needs its value before the step is complete", () => {
  const row = newRow({ field: "json", path: "status", operation: "eq", value: "" });
  expect(conditionsProblem([])).toBe("Add a condition.");
  expect(conditionsProblem([row])).toContain("Enter a value");
  const filled = { ...row, parts: { field: "json", path: "status", operation: "eq", value: "UP" } as const };
  expect(conditionsProblem([filled])).toBeNull();
  expect(rowText(filled)).toBe("[BODY].status == UP");
  expect(conditionsProblem(toRows(["nonsense"]))).toContain("spaces around");
});
