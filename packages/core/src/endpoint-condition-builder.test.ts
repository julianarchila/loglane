import { expect, test } from "bun:test";
import { type ConditionParts, describeCondition, partsProblem, readCondition, writeCondition } from "./endpoint-condition-builder";
import { conditionProblem, conditionsHold, parseCondition } from "./endpoint-conditions";

test("conditions written as text open as parts, and the parts write the same condition", () => {
  const cases: [string, ConditionParts][] = [
    ["[STATUS] == 200", { field: "status", path: "", operation: "eq", value: "200" }],
    ["[STATUS] < 400", { field: "status", path: "", operation: "lt", value: "400" }],
    ["[STATUS] == any(200, 204)", { field: "status", path: "", operation: "in", value: "200, 204" }],
    ["[STATUS] == pat(2*)", { field: "status", path: "", operation: "starts_with", value: "2" }],
    ["[RESPONSE_TIME] < 1s", { field: "response_time", path: "", operation: "lt", value: "1s" }],
    ["[CONNECTED] == true", { field: "connected", path: "", operation: "eq", value: "true" }],
    ["[BODY].status == ok", { field: "json", path: "status", operation: "eq", value: "ok" }],
    ["[BODY].items[0].id != 1", { field: "json", path: "items[0].id", operation: "neq", value: "1" }],
    ['[BODY]["a.b"] == ok', { field: "json", path: '["a.b"]', operation: "eq", value: "ok" }],
    ["[BODY].note == ''", { field: "json", path: "note", operation: "is_empty", value: "" }],
    ["[BODY].name == pat(*doe)", { field: "json", path: "name", operation: "ends_with", value: "doe" }],
    ["[BODY].name != pat(j*e)", { field: "json", path: "name", operation: "not_matches", value: "j*e" }],
    ["len([BODY].items) > 0", { field: "json_length", path: "items", operation: "gt", value: "0" }],
    ["has([BODY].error) == false", { field: "json", path: "error", operation: "not_exists", value: "" }],
    ["has([BODY].error) == true", { field: "json", path: "error", operation: "exists", value: "" }],
    ["[BODY] == pat(*Welcome*)", { field: "body", path: "", operation: "contains", value: "Welcome" }],
    ["[BODY] != pat(*error*)", { field: "body", path: "", operation: "not_contains", value: "error" }],
    ["[BODY] == Bearer ok", { field: "body", path: "", operation: "eq", value: "Bearer ok" }],
  ];
  for (const [text, parts] of cases) {
    expect([text, readCondition(text)]).toEqual([text, parts]);
    expect(parseCondition(writeCondition(parts))).toEqual(parseCondition(text));
    expect([text, partsProblem(parts)]).toEqual([text, null]);
  }
});

test("what the builder has no parts for is left as text", () => {
  for (const text of ["[BODY].age == [BODY].id", "200 == [STATUS]", "any(200, 204) == [STATUS]", "has([BODY].error) == maybe"]) {
    expect(conditionProblem(text)).toBeNull();
    expect([text, readCondition(text)]).toEqual([text, null]);
    expect(describeCondition(text)).toBe(text);
  }
  expect(readCondition("[STATUS]==200")).toBeNull();
});

test("values that look like syntax are quoted, and paths can be pasted as people know them", () => {
  const json = (path: string, value: string): ConditionParts => ({ field: "json", path, operation: "eq", value });
  for (const value of ["[draft]", "any(1)", '"quoted"', "a == b", "it's"])
    expect([value, readCondition(writeCondition(json("status", value)))]).toEqual([value, json("status", value)]);
  for (const path of ["status", ".status", "$.status", "[BODY].status"]) expect(writeCondition(json(path, "ok"))).toBe("[BODY].status == ok");
  expect(writeCondition(json("$[0].id", "1"))).toBe("[BODY][0].id == 1");
});

test("parts say what they still need", () => {
  const status: ConditionParts = { field: "status", path: "", operation: "eq", value: "" };
  expect(partsProblem(status)).toBe("Enter a value for “Status code equals”.");
  expect(partsProblem({ ...status, value: "ok" })).toContain("needs a number");
  expect(partsProblem({ ...status, operation: "in", value: " , " })).toContain("Enter a value");
  expect(partsProblem({ field: "json", path: "", operation: "exists", value: "" })).toBe("Enter the JSON field to look at.");
  expect(partsProblem({ field: "json", path: "a..b", operation: "exists", value: "" })).toContain("not a path");
  expect(partsProblem({ field: "response_time", path: "", operation: "lt", value: "2s" })).toBeNull();
});

test("conditions read as sentences", () => {
  expect(describeCondition("[STATUS] == 200")).toBe("Status code equals 200");
  expect(describeCondition("[RESPONSE_TIME] < 500")).toBe("Response time is below 500 ms");
  expect(describeCondition("[BODY].status == UP")).toBe("status equals UP");
  expect(describeCondition("has([BODY].error) == false")).toBe("error does not exist");
});

test("and needs every condition, or needs one", () => {
  const results = [true, false].map((ok) => ({ condition: "", ok, actual: null }));
  expect(conditionsHold(results, "and")).toBe(false);
  expect(conditionsHold(results, "or")).toBe(true);
  expect(conditionsHold(results.slice(1), "or")).toBe(false);
});
