import { describe, expect, test } from "bun:test";
import {
  excludeListFilterValue,
  filterOptionCounts,
  formatListFilter,
  hiddenRowCount,
  listFilterOperator,
  listFilterValueText,
  markTabValues,
  matchesListFilter,
  negateListFilter,
  orderListFilterOptions,
  parseListFilter,
  sameFilterValue,
  toggleListFilterValue,
  valuesInRows,
} from "./list-filters";
import { matchesFilters } from "./record-list";

describe("parseListFilter / formatListFilter", () => {
  test("reads one value, several, and a negation", () => {
    expect(parseListFilter("traces")).toEqual({ values: ["traces"], negated: false });
    expect(parseListFilter("a, b,a")).toEqual({ values: ["a", "b"], negated: false });
    expect(parseListFilter("!a,b")).toEqual({ values: ["a", "b"], negated: true });
    expect(parseListFilter("")).toBeNull();
    expect(parseListFilter("!")).toBeNull();
  });

  test("round trips", () => {
    expect(formatListFilter(parseListFilter("!a,b"))).toBe("!a,b");
    expect(formatListFilter(null)).toBe("");
  });
});

describe("matchesListFilter", () => {
  test("any of the values matches", () => {
    expect(matchesListFilter("a", "a,b")).toBe(true);
    expect(matchesListFilter("c", "a,b")).toBe(false);
  });

  test("a negated filter excludes its values and empty fields", () => {
    expect(matchesListFilter("c", "!a,b")).toBe(true);
    expect(matchesListFilter("a", "!a,b")).toBe(false);
    expect(matchesListFilter(null, "!a")).toBe(false);
  });

  test("an array field matches when any element does", () => {
    expect(matchesListFilter(["x", "a"], "a")).toBe(true);
    expect(matchesListFilter(["x", "a"], "!a")).toBe(false);
    expect(matchesListFilter([], "a")).toBe(false);
  });

  test("an empty filter passes everything", () => {
    expect(matchesListFilter(undefined, "")).toBe(true);
  });
});

test("toggle and negate", () => {
  expect(toggleListFilterValue(undefined, "a")).toBe("a");
  expect(toggleListFilterValue("a", "b")).toBe("a,b");
  expect(toggleListFilterValue("a,b", "a")).toBe("b");
  expect(toggleListFilterValue("!a", "a")).toBe("");
  expect(negateListFilter("a,b", true)).toBe("!a,b");
  expect(negateListFilter("!a", false)).toBe("a");
  expect(negateListFilter(undefined, true)).toBe("");
});

test("sameFilterValue ignores order", () => {
  expect(sameFilterValue("a,b", "b,a")).toBe(true);
  expect(sameFilterValue("a", "!a")).toBe(false);
  expect(sameFilterValue(undefined, "")).toBe(true);
  expect(sameFilterValue(undefined, "a")).toBe(false);
});

test("valuesInRows lists held values A to Z, plus a picked one no row holds", () => {
  const rows = [{ v: "b" }, { v: "a" }, { v: null }, { v: "b" }];
  expect(valuesInRows(rows, (row) => row.v)).toEqual(["a", "b"]);
  expect(valuesInRows(rows, (row) => row.v, "!z")).toEqual(["a", "b", "z"]);
  expect(valuesInRows([{ tags: ["x", "y"] }], (row) => row.tags)).toEqual(["x", "y"]);
});

test("markTabValues marks held options", () => {
  const properties = [
    {
      key: "view",
      label: "View",
      icon: "",
      plural: "views",
      options: [
        { value: "a", label: "A" },
        { value: "b", label: "B" },
      ],
    },
  ];
  expect(markTabValues(properties, undefined)).toBe(properties);
  expect(markTabValues(properties, { view: ["a"] })[0]?.options).toEqual([
    { value: "a", label: "A", held: true },
    { value: "b", label: "B" },
  ]);
});

test("operator and value text", () => {
  expect(listFilterOperator(1, false)).toBe("is");
  expect(listFilterOperator(2, false)).toBe("is any of");
  expect(listFilterOperator(1, true)).toBe("is not");
  expect(listFilterOperator(3, true)).toBe("is none of");
  expect(listFilterValueText({ plural: "views" }, [{ label: "Traces" }])).toBe("Traces");
  expect(listFilterValueText({ plural: "views" }, [{ label: "A" }, { label: "B" }])).toBe("2 views");
});

test("orderListFilterOptions follows the menu and keeps unknown values", () => {
  const property = {
    options: [
      { value: "a", label: "A" },
      { value: "b", label: "B" },
    ],
  };
  expect(orderListFilterOptions(property, ["z", "b", "a"]).map((option) => option.label)).toEqual(["A", "B", "z"]);
});

describe("counts", () => {
  const rows = [
    { view: "traces", creator: "ann" },
    { view: "traces", creator: "bob" },
    { view: "events", creator: "ann" },
  ];

  test("filterOptionCounts holds the other filters", () => {
    const counts = filterOptionCounts(rows, matchesFilters, { creator: "ann", view: "events" }, "view", ["traces", "events"]);
    expect([...counts]).toEqual([
      ["traces", 1],
      ["events", 1],
    ]);
  });

  test("hiddenRowCount counts rows the chips hide beyond the tab", () => {
    expect(hiddenRowCount(rows, matchesFilters, { view: "traces", creator: "ann" }, { view: "traces" })).toBe(1);
    expect(hiddenRowCount(rows, matchesFilters, { creator: "bob" }, {})).toBe(2);
  });
});

test("excluding a value adds to what is excluded already, and replaces a filter that is not an exclusion", () => {
  expect(excludeListFilterValue(undefined, "a")).toBe("!a");
  expect(excludeListFilterValue("!a", "b")).toBe("!a,b");
  expect(excludeListFilterValue("!a", "a")).toBe("!a");
  expect(excludeListFilterValue("a,b", "b")).toBe("!b");
});
