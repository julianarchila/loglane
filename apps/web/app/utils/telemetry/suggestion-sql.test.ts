import { describe, expect, test } from "bun:test";
import type { TimeRange } from "./query";
import { SQL_CATALOG } from "./query-catalog";
import { SUGGESTED_QUERIES } from "./suggested-queries";
import { suggestionSql } from "./suggestion-sql";

// The API's own compiler. Its path is not a literal, so that the web app's type check does not take in the Worker's.
const API_COMPILER = "../../../../api/src/engine/user-sql";
const { compileUserSql } = (await import(API_COMPILER)) as { compileUserSql(sql: string, scope: object): unknown };

const HOUR: TimeRange = { kind: "relative", ms: 3_600_000 };
const sqlOf = (id: string) => suggestionSql(SUGGESTED_QUERIES.find((entry) => entry.id === id) as (typeof SUGGESTED_QUERIES)[number], HOUR);

describe("suggested queries as SQL", () => {
  test("the API takes every one of them, and no result has two columns with one name", () => {
    const scope = { workspaceId: "ws_0000000000000000000000000000000a", timeframe: { from: 0, to: 3_600_000 } };
    for (const service of SQL_CATALOG) {
      for (const suggestion of service.queries) {
        const sql = suggestionSql(suggestion, HOUR);
        expect(() => compileUserSql(sql, scope), `${service.id}: ${suggestion.title}\n${sql}`).not.toThrow();
        const names = [...sql.matchAll(/^ {2}(?!AND)(?:.* AS )?(\w+),?$/gm)].map(([, name]) => name);
        expect(new Set(names).size, sql).toBe(names.length);
      }
    }
  });

  test("no description names something only the builder's results do", () => {
    for (const { queries } of SQL_CATALOG) for (const { description } of queries) expect(description).not.toMatch(/\bdrag\b|\bopen one\b/i);
  });

  test("one with a limit is a ranking", () => {
    expect(sqlOf("slowest-endpoints")).toBe(`SELECT
  transactionName,
  approx_percentile_cont(durationMs, 0.99) AS p99_ms,
  SUM(sampleInterval) AS count
FROM events
WHERE type = 'span'
  AND kind IN ('server', 'consumer')
GROUP BY 1
ORDER BY p99_ms DESC
LIMIT 10`);
  });

  test("one without is over time, in the builder's bucket width", () => {
    expect(sqlOf("errors")).toMatch(
      /^SELECT\n {2}date_bin\(INTERVAL '\d+ (second|minute)s?', timestamp\) AS time,\n {2}service,\n[\s\S]*WHERE level = 'error'\nGROUP BY 1, 2\nORDER BY time DESC, count DESC$/,
    );
    expect(sqlOf("latency-heatmap")).toContain("approx_percentile_cont(durationMs, 0.95) AS p95_ms");
  });
});
