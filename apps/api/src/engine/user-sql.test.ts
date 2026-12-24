import { describe, expect, test } from "bun:test";
import * as hegel from "@hegeldev/hegel";
import * as gs from "@hegeldev/hegel/generators";
import { Exception } from "@loglane/core";
import { EVENTS_TABLE_COLUMNS } from "@loglane/telemetry/sql";
import { runSql } from "./run-sql";
import { compileUserSql, MAX_SQL_CHARS, SQL_COLUMNS, scopedEventsSql } from "./user-sql";

const WS = "ws_0000000000000000000000000000000a";
const scope = { workspaceId: WS, timeframe: { from: 0, to: 3_600_000 } };
const compile = (query: string) => compileUserSql(query, scope).sql;
// What follows the scoped CTE: the caller's part, as it is sent.
const PREFIX = `WITH "events" AS (${scopedEventsSql(scope)})`;
const own = (query: string) => {
  const sql = compile(query);
  expect(sql.startsWith(PREFIX)).toBe(true);
  return sql.slice(PREFIX.length).replace(/\s+/g, " ").trim();
};

describe("the events a query can see", () => {
  test("one workspace, one window, without the audit trail", () => {
    const sql = scopedEventsSql(scope);
    expect(sql).toContain(`WHERE "workspaceId" = '${WS}'\n`);
    expect(sql).toContain(`"timestamp" < CAST('1970-01-01T01:00:00.000Z' AS TIMESTAMP)`);
    expect(sql).toContain(`"dataset" != 'loglane-audit'`);
    expect(compileUserSql("SELECT * FROM events", { ...scope, datasets: ["prod"] }).sql).toContain(`"dataset" IN ('prod')`);
  });

  test("every column is NULL on another workspace's row, so no expression can read one", () => {
    const select = scopedEventsSql(scope).split("\nFROM ")[0] as string;
    for (const name of SQL_COLUMNS) expect(select).toContain(`CASE WHEN "workspaceId" = '${WS}' THEN "${name}" END AS "${name}"`);
    expect(select.match(/ END AS /g)?.length).toBe(SQL_COLUMNS.length);
    expect(SQL_COLUMNS as readonly string[]).not.toContain("workspaceId");
  });
});

test("the columns the app suggests are the table's", () => {
  expect(EVENTS_TABLE_COLUMNS.map((column) => column.name).sort()).toEqual([...SQL_COLUMNS].sort());
});

describe("queries that work", () => {
  const ACCEPTED = [
    "SELECT service, COUNT(*) AS n FROM events WHERE level = 'error' GROUP BY service ORDER BY n DESC LIMIT 20",
    "SELECT * FROM events e LIMIT 5;",
    "select distinct service from events",
    "SELECT e.*, f.service FROM events AS e LEFT JOIN events f ON e.traceId = f.traceId AND f.isError WHERE e.durationMs > 1.5e3",
    "SELECT a.service FROM events a, events b WHERE a.spanId = b.parentSpanId",
    "WITH a AS (SELECT service FROM events), b AS (SELECT service FROM a) SELECT * FROM b JOIN a USING (service)",
    "SELECT n FROM (SELECT COUNT(*) AS n FROM events GROUP BY service) t WHERE n > (SELECT AVG(durationMs) FROM events)",
    "SELECT service FROM events WHERE EXISTS (SELECT 1 FROM events x WHERE x.level IN ('error', 'fatal')) UNION ALL SELECT service FROM events ORDER BY service",
    "SELECT row_number() OVER (PARTITION BY traceId ORDER BY timestamp ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS rn FROM events QUALIFY rn = 1",
    "SELECT COUNT(*) FILTER (WHERE isError) AS bad, percentile_cont(0.9) WITHIN GROUP (ORDER BY durationMs) AS p FROM events HAVING COUNT(*) > 1",
    "SELECT CAST(timestamp AS TIMESTAMP) AS t, timestamp - INTERVAL '1 hour', statusCode::bigint, left(message, 10), -1 + 2 FROM events",
    "SELECT CASE WHEN message LIKE '%it''s%' THEN 'a -- b' ELSE \"error\" END AS \"where\" FROM events -- FROM secrets",
    "SELECT /* from secrets */ service FROM events LIMIT 10 OFFSET 20",
  ];
  for (const query of ACCEPTED) test(query, () => void own(query));

  test("attributes are read by name, on an alias too", () => {
    expect(own("SELECT attr('user.id') FROM events LIMIT 1")).toBe(`SELECT "attrValues"[CAST(array_position("attrNames", 'user.id') AS BIGINT)] FROM "events" LIMIT 1`);
    expect(own("SELECT e.attr_num('a') FROM events e LIMIT 1")).toBe(
      `SELECT "e"."numAttrValues"[CAST(array_position("e"."numAttrNames", 'a') AS BIGINT)] FROM "events" AS "e" LIMIT 1`,
    );
    expect(() => compile("SELECT attr(service) FROM events")).toThrow("takes one attribute's name");
  });

  test("a query without a LIMIT gets one, and a subquery's is not the query's", () => {
    expect(compileUserSql("SELECT * FROM events", scope)).toMatchObject({ limit: 1000 });
    expect(own("SELECT * FROM (SELECT * FROM events LIMIT 5) t")).toEndWith("LIMIT 1000");
    expect(compileUserSql("SELECT * FROM events LIMIT 7", scope).limit).toBe(7);
  });
});

describe("queries that are refused", () => {
  const REFUSED: Array<[string, string]> = [
    ["another table", "SELECT * FROM secrets"],
    ["the lake's own table", "SELECT * FROM loglane.events"],
    ["the lake's own table, quoted", `SELECT * FROM "loglane"."events"`],
    ["the lake's own table as one name", `SELECT * FROM "loglane.events"`],
    ["a CTE named as the lake's table", `WITH "loglane.events" AS (SELECT * FROM events) SELECT * FROM "loglane.events"`],
    ["a spaced and commented namespace", "SELECT * FROM loglane /* x */ . events"],
    ["a comma join", "SELECT * FROM events, loglane.events"],
    ["a comma join after ON", "SELECT * FROM events a JOIN events b ON a.spanId = b.spanId, secrets"],
    ["a comma join hidden by a clause word as a name", "SELECT * FROM events a JOIN events b ON where = 1, secrets"],
    ["a comma join hidden after an operator", "SELECT * FROM events a JOIN events b ON 2 * where, secrets"],
    ["a comma join hidden by an alias", "SELECT * FROM events AS where, secrets"],
    ["a join", "SELECT * FROM events JOIN secrets ON true"],
    ["a join to a parenthesis", "SELECT * FROM events JOIN (secrets) ON true"],
    ["a parenthesised table", "SELECT * FROM (loglane.events)"],
    ["a subquery", "SELECT (SELECT max(message) FROM loglane.events) FROM events"],
    ["a set operator", "SELECT service FROM events UNION SELECT message FROM loglane.events"],
    ["a table in a CTE", "WITH a AS (SELECT * FROM loglane.events) SELECT * FROM a"],
    ["a CTE before it is defined", "WITH a AS (SELECT * FROM b), b AS (SELECT * FROM events) SELECT * FROM a"],
    ["a CTE that reads itself", "WITH RECURSIVE a AS (SELECT * FROM a) SELECT * FROM a"],
    ["a CTE in the place of events", "WITH events AS (SELECT * FROM events) SELECT * FROM events"],
    ["a WITH inside", "SELECT * FROM (WITH a AS (SELECT * FROM events) SELECT * FROM a) t"],
    ["an alias named as the namespace", "SELECT loglane.message FROM events loglane"],
    ["a qualifier nobody declared", "SELECT secrets.x FROM events"],
    ["three parts", "SELECT events.a.b FROM events"],
    ["a table function", "SELECT * FROM read_parquet('x')"],
    ["UNNEST", "SELECT * FROM events, UNNEST(attrNames)"],
    ["LATERAL", "SELECT * FROM events, LATERAL (SELECT 1) x"],
    ["TABLE", "SELECT * FROM events UNION TABLE secrets"],
    ["a write", "DELETE FROM events"],
    ["a metadata statement", "SHOW TABLES IN loglane"],
    ["EXPLAIN", "EXPLAIN SELECT * FROM events"],
    ["two statements", "SELECT * FROM events; SELECT 1"],
    ["a closing parenthesis that leaves the scoped CTE", "SELECT * FROM events) SELECT * FROM loglane.events"],
    ["an open parenthesis", "SELECT (1 FROM events"],
    ["an open string", "SELECT 'a FROM events"],
    ["a backslash before a quote", "SELECT 'a\\' FROM events"],
    ["a dollar-quoted string", "SELECT $$a$$ FROM events"],
    ["a backtick", "SELECT * FROM `events`"],
    ["a nested comment", "SELECT /* /* */ */ * FROM events"],
    ["a non-breaking space", "SELECT\u00a0* FROM events"],
    ["LIMIT over the most", "SELECT * FROM events LIMIT 10001"],
    ["LIMIT 0", "SELECT * FROM events LIMIT 0"],
    ["LIMIT with a comma", "SELECT * FROM events LIMIT 1, 2"],
    ["OFFSET alone", "SELECT * FROM events OFFSET 5"],
    ["FROM in a function", "SELECT EXTRACT(HOUR FROM timestamp) FROM events"],
    ["nothing", " -- "],
    ["too much nesting", `SELECT ${"(".repeat(60)}1${")".repeat(60)} FROM events`],
    ["too much text", `SELECT '${"x".repeat(MAX_SQL_CHARS)}' FROM events`],
  ];
  for (const [name, query] of REFUSED) {
    test(name, () => {
      let error: unknown;
      try {
        compile(query);
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(Exception);
      expect((error as Exception).statusCode).toBe(400);
    });
  }
});

test("whatever the tokens, a query compiles to reads of known tables or is refused", () => {
  const PIECES =
    `SELECT|SELECT|FROM|FROM|FROM|JOIN|LEFT|ON|WHERE|GROUP BY|ORDER BY|LIMIT|UNION|AS|AND|NOT|IN|DISTINCT|INTERVAL|CASE|END|*|,|,|(|)|.|=|1|'x'|events|events|e|secrets|loglane|"loglane"|loglane.events|"loglane.events"|where|"where"|--\n|/*|*/|;|WITH a AS (SELECT * FROM events)`.split(
      "|",
    );
  hegel.test((tc) => {
    const pieces = tc.draw(gs.arrays(gs.sampledFrom(PIECES), { maxSize: 14 }));
    let sent: string;
    try {
      sent = own(`SELECT * FROM events ${pieces.join(" ")}`);
    } catch (error) {
      expect(error).toBeInstanceOf(Exception);
      return;
    }
    // `"loglane.events"` in one pair of quotes is a name with a dot in it, not the table.
    expect(sent.replaceAll('"loglane.events"', "")).not.toMatch(/"?loglane"?\s*\.\s*"?events/);
    for (const [, table] of sent.matchAll(/\b(?:FROM|JOIN) (?!\()(\S+)/g)) expect([`"events"`, `"a"`]).toContain(table as string);
  });
});

describe("running one", () => {
  const request = { ...scope, query: "SELECT service FROM events LIMIT 2" };
  const failing = (code: string, message: string, kind: "rejected" | "engine_shed" = "rejected") => ({ lake: { execute: async () => ({ error: { code, message, kind } }) } });

  test("returns the rows, and says when the limit cut them", async () => {
    const calls: unknown[][] = [];
    const rows = [{ service: "api" }, { service: "web" }];
    const execute = async (...args: unknown[]) => {
      calls.push(args);
      return { result: { columns: [{ name: "service", type: "string" }], rows, rowCount: 2, executionTimeMs: 12, bytesScanned: 34 } };
    };
    expect(await runSql({ lake: { execute } }, request)).toEqual({
      columns: [{ name: "service", type: "string" }],
      rows,
      rowCount: 2,
      limit: 2,
      limitReached: true,
      statistics: { elapsed: 12 },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[1]).toBe(1);
  });

  test("the caller sees why its SQL failed, but not why the lake did", async () => {
    await expect(
      runSql(failing("400", "invalid query: No field named foo.\nValid fields are events.__ingest_ts"), { ...request, query: "SELECT foo FROM events" }),
    ).rejects.toMatchObject({
      statusCode: 400,
      detail: 'The query failed: There is no column "foo". Names are case-sensitive.',
      metadata: { code: "sql_failed" },
    });
    await expect(runSql(failing("403", "bad token"), request)).rejects.toMatchObject({ statusCode: 500, detail: "The telemetry lake did not answer the query" });
    await expect(runSql(failing("422", "", "engine_shed"), request)).rejects.toMatchObject({ statusCode: 503 });
  });

  test("the engine's text reaches neither the caller nor the cause that is logged", async () => {
    const SAID = [
      ["400", "invalid query: Cannot cast string 'canary' to value of Int64 type"],
      ["400", "invalid query: No field named canary."],
      ["400", "invalid query: Function 'canary' failed to match any signature"],
      ["400", "invalid query: sql parser error: Expected: end of statement, found: canary"],
      ["400", "something new about 'canary'"],
      ["403", "canary"],
      ["404", "no warehouse canary"],
      ["500", "canary"],
    ] as const;
    for (const [code, message] of SAID) {
      const error = (await runSql(failing(code, message), request).catch((e: unknown) => e)) as Exception;
      expect(error).toBeInstanceOf(Exception);
      expect(JSON.stringify([error.message, error.detail, error.metadata, error.cause])).not.toContain("canary");
      expect(error.metadata?.code).toBeString();
    }
  });

  test("before the first event there are no rows", async () => {
    expect(await runSql(failing("404", "table loglane.events not found"), request)).toMatchObject({ rows: [], limitReached: false });
  });

  test("a bad workspace or window runs nothing", async () => {
    const lake = {
      execute: async () => {
        throw new Error("ran");
      },
    };
    await expect(runSql({ lake }, { ...request, workspaceId: "acme" })).rejects.toThrow("no valid workspace");
    await expect(runSql({ lake }, { ...request, timeframe: { from: 0, to: 91 * 86_400_000 } })).rejects.toThrow("longer than 90 days");
  });
});
