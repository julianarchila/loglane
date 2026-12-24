import { CompletionContext } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { describe, expect, test } from "bun:test";
import type { KeyItem } from "@loglane/telemetry/query";
import { type AttributeLookup, attributeSource, FUNCTIONS, sqlLanguage } from "./sql-editor";

const none: AttributeLookup = async () => [];

// The labels offered where `|` is.
async function offered(sql: string, lookup = none): Promise<string[]> {
  const pos = sql.indexOf("|");
  const state = EditorState.create({ doc: sql.slice(0, pos) + sql.slice(pos + 1), extensions: sqlLanguage(lookup) });
  const context = new CompletionContext(state, pos, false);
  const results = await Promise.all(state.languageDataAt<(context: CompletionContext) => unknown>("autocomplete", pos).map((source) => source(context)));
  return (results as Array<{ options: Array<{ label: string; apply?: unknown }> } | null>).flatMap(
    (result) => result?.options.map((option) => (typeof option.apply === "string" ? option.apply : option.label)) ?? [],
  );
}

describe("what the SQL editor suggests", () => {
  test("columns as they are written, functions and keywords", async () => {
    const labels = await offered("SELECT tr| FROM events");
    for (const label of ["traceId", "COUNT", "attr", "FROM", "events"]) expect(labels.filter((entry) => entry === label)).toEqual([label]);
  });

  test("only columns after an alias", async () => {
    const labels = await offered("SELECT e.s| FROM events AS e");
    expect(labels).toContain("spanId");
    expect(labels).not.toContain("SELECT");
  });

  test("the CTEs defined above", async () => {
    expect(await offered("WITH slow AS (SELECT 1), fast AS (SELECT 2) SELECT * FROM s|")).toEqual(expect.arrayContaining(["slow", "fast"]));
  });

  test("nothing in a string or a comment", async () => {
    expect(await offered("SELECT 'se|' FROM events")).toEqual([]);
    expect(await offered("SELECT 1 -- se|")).toEqual([]);
  });

  test("a function's placeholders are names, not tab stops, which would leave them blank", () => {
    for (const [, args] of FUNCTIONS) expect(args).not.toMatch(/\$\{\d+[:}]/);
  });

  test("no word the API refuses", async () => {
    const labels = await offered("s|");
    for (const word of ["INSERT", "UPDATE", "DELETE", "LATERAL", "RECURSIVE", "EXTRACT", "WINDOW"]) expect(labels).not.toContain(word);
  });
});

describe("attribute names", () => {
  const keys = (["user.id:string", "cart.total:number", "beta:boolean", "$metadata.service:string", "dataset:string"] as const).map((entry) => {
    const [key, type] = entry.split(":") as [string, KeyItem["type"]];
    return { key, type, lastSeenAt: 0 };
  });

  test("text in attr, numbers in attr_num, and no fields that are columns", async () => {
    expect(await offered("SELECT attr('|') FROM events", async () => keys)).toEqual(["user.id", "beta"]);
    expect(await offered("SELECT e.attr_num('ca|", async () => keys)).toEqual(["cart.total"]);
  });

  test("a full list is asked for again as the name is typed, and a failed lookup offers nothing", async () => {
    const run = (lookup: AttributeLookup) => attributeSource(lookup)(new CompletionContext(EditorState.create({ doc: "attr('us" }), 8, false));
    expect((await run(async () => keys))?.validFor).toBeDefined();
    expect((await run(async () => Array.from({ length: 200 }, () => keys[0] as KeyItem)))?.validFor).toBeUndefined();
    expect((await run(() => Promise.reject(new Error("down"))))?.options).toEqual([]);
  });
});
