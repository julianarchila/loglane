import { describe, expect, test } from "bun:test";
import { buildSqlRequest, explorerMode, isNumericColumn, modeRoute, routeSql, sqlCell, sqlFile } from "./sql";

describe("the Explorer's mode in the URL", () => {
  test("is the builder unless the URL says SQL", () => {
    expect(explorerMode({})).toBe("builder");
    expect(explorerMode({ mode: ["sql"] })).toBe("builder");
    expect(explorerMode({ mode: "sql" })).toBe("sql");
  });

  test("switching keeps both queries, and leaves the saved query and the other mode's range behind", () => {
    const builder = { q: "abc", saved: "qry_1", outliers: "x" };
    const sql = modeRoute(builder, "sql", { range: { kind: "relative", ms: 60_000 } });
    expect(sql).toEqual({ q: "abc", mode: "sql", last: "60000" });
    expect(modeRoute({ ...sql, sql: "SELECT 1" }, "builder")).toEqual({ q: "abc", sql: "SELECT 1" });
    expect(modeRoute({ last: "5" }, "sql", { range: { kind: "absolute", from: 1, to: 2 } })).toEqual({ mode: "sql", from: "1", to: "2" });
  });

  test("SQL deleted from the editor does not come back, and an edit that was not run is no reason to drop it", () => {
    expect(modeRoute({ mode: "sql", sql: "SELECT 1" }, "builder", { draft: " " })).toEqual({});
    expect(modeRoute({ mode: "sql", sql: "SELECT 1" }, "builder", { draft: "SELECT 2" })).toEqual({ sql: "SELECT 1" });
  });

  test("a repeated or blank sql parameter is no query", () => {
    expect(routeSql({ sql: ["a", "b"] })).toBe("");
    expect(routeSql({ sql: "  " })).toBe("");
  });
});

test("a relative range ends when the query runs", () => {
  expect(buildSqlRequest("SELECT 1", { kind: "relative", ms: 1_000 }, 5_000)).toEqual({ query: "SELECT 1", timeframe: { from: 4_000, to: 5_000 } });
});

test("cells keep null apart from an empty string, and show lists as JSON", () => {
  expect([null, undefined, "", 0, false, ["a"]].map(sqlCell)).toEqual([null, null, "", "0", "false", '["a"]']);
});

test("numbers are told by the engine's type names", () => {
  expect(["int64", "float64", "decimal128", "string", "timestamp", "boolean"].map((type) => isNumericColumn({ name: "a", type }))).toEqual([true, true, true, false, false, false]);
});

describe("a result as a file", () => {
  const columns = ["name", "n", "tags"].map((name) => ({ name, type: "string" }));
  const csv = (rows: Array<Record<string, unknown>>) => sqlFile({ columns, rows }, "csv").body;

  test("CSV quotes what needs it, and leaves null empty", () => {
    expect(
      csv([
        { name: 'a "b", c\nd', n: -1.5, tags: ["x", "y"] },
        { name: null, n: 0, tags: "" },
      ]),
    ).toBe('name,n,tags\r\n"a ""b"", c\nd",-1.5,"[""x"",""y""]"\r\n,0,\r\n');
  });

  test("text that a spreadsheet would run as a formula stays text", () => {
    for (const name of ["=1+1", "+1", "-1", "@SUM(A1)", "\t=1"]) expect(csv([{ name }])).toContain(`'${name}`);
  });

  test("JSON keeps the values as they came", () => {
    const rows = [{ name: "=1", n: null, tags: ["x"] }];
    expect(JSON.parse(sqlFile({ columns, rows }, "json").body)).toEqual(rows);
  });
});
