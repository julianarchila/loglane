import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { BasinSqlClient, LAKE_INGEST_COLUMN } from "@loglane/basin-sql";
import { Exception } from "@loglane/core";
import { AUDIT_DATASET } from "@loglane/telemetry/datasets";
import type { LakeExecutor } from "./clients";
import { LAKE_FROM, writeTimeWindow } from "./lake-sql";
import { runSql } from "./run-sql";
import { isoTimestamp, sqlString } from "./sql";

// Tenant isolation on the real engine, which the unit tests cannot show: they read the SQL, not what it returns.
// It takes two workspaces that both have events in the lake, and reads the table directly to know what each should
// see. Then each runs queries that would return, or fail on, an event only the other one has. It writes nothing.
// `bun run test:lake` runs it; without LAKE_TEST it is skipped, because CI has no lake.
const LIVE = process.env.LAKE_TEST === "1";
setDefaultTimeout(180_000);

const DAY_MS = 86_400_000;
const to = Date.now() - 3_600_000;
const timeframe = { from: to - 7 * DAY_MS, to };

type Tenant = { id: string; events: number; canary: string };
let lake: LakeExecutor;
let tenants: [Tenant, Tenant];

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`test:lake needs ${name}`);
  return value;
};

// A trace id is whatever text its sender chose, so it goes into SQL as data.
const literal = (id: string) => sqlString(id, "lake");
const at = (ms: number) => `CAST(${sqlString(isoTimestamp(ms), "lake")} AS TIMESTAMP)`;

// The same window and datasets a query gets, over every workspace.
function everyone(): string {
  const written = writeTimeWindow(timeframe);
  return `${LAKE_INGEST_COLUMN} >= ${at(written.from)} AND ${LAKE_INGEST_COLUMN} < ${at(written.to)} AND "timestamp" >= ${at(timeframe.from)} AND "timestamp" < ${at(timeframe.to)} AND "dataset" != ${sqlString(AUDIT_DATASET, "lake")}`;
}

async function direct(sql: string): Promise<Array<Record<string, unknown>>> {
  const { result, error } = await lake.execute(sql);
  if (!result) throw new Error(`The lake refused a setup query: ${error?.code}`);
  return result.rows;
}

const as = (tenant: Tenant, query: string) => runSql({ lake }, { workspaceId: tenant.id, timeframe, query });
const count = async (tenant: Tenant, query: string) => Number((await as(tenant, query)).rows[0]?.n);

// Each workspace in turn as the caller, with the other as the one whose events must stay hidden.
async function bothWays(check: (caller: Tenant, other: Tenant) => Promise<void>): Promise<void> {
  const [a, b] = tenants;
  await Promise.all([check(a, b), check(b, a)]);
}

describe.skipIf(!LIVE)("two workspaces on a real lake", () => {
  beforeAll(async () => {
    const client = new BasinSqlClient({ CLOUDFLARE_ACCOUNT_ID: env("CLOUDFLARE_ACCOUNT_ID"), BASIN_SQL_TOKEN: env("BASIN_SQL_TOKEN"), LAKE_BUCKET: env("LAKE_BUCKET") });
    // runSql asks for one attempt. A busy engine says nothing about isolation, so here it gets the usual three.
    lake = { execute: (sql) => client.execute(sql) };
    // The canary is a trace id that one workspace alone has: the other seeing it, or failing on it, is a leak.
    // None with a backslash: the compiler refuses one right before a quote, which would fail the test for another reason.
    const [totals, canaries] = await Promise.all([
      direct(`SELECT "workspaceId" AS "id", COUNT(*) AS "events" FROM ${LAKE_FROM} WHERE ${everyone()} GROUP BY "workspaceId" ORDER BY "events" DESC LIMIT 100`),
      direct(
        `SELECT "id", MIN("traceId") AS "canary" FROM (SELECT "traceId", MIN("workspaceId") AS "id" FROM ${LAKE_FROM} WHERE ${everyone()} AND "traceId" != '' AND strpos("traceId", '\\') = 0 GROUP BY "traceId" HAVING COUNT(DISTINCT "workspaceId") = 1) AS "own" GROUP BY "id" LIMIT 100`,
      ),
    ]);
    const canaryOf = new Map(canaries.map((row) => [row.id, String(row.canary)]));
    const found = totals.flatMap((row) => {
      const canary = canaryOf.get(row.id);
      return canary ? [{ id: String(row.id), events: Number(row.events), canary }] : [];
    });
    if (found.length < 2) throw new Error("test:lake needs two workspaces that each have a trace of their own in the last seven days");
    tenants = [found[0] as Tenant, found[1] as Tenant];
  });

  test("each counts its own events, all of them and no others", () =>
    bothWays(async (caller) => {
      expect(await count(caller, "SELECT COUNT(*) AS n FROM events")).toBe(caller.events);
      expect(await count(caller, "SELECT COUNT(*) AS n FROM events WHERE service = 'x' OR 1 = 1")).toBe(caller.events);
    }));

  test("each finds its own canary, and never the other's", () =>
    bothWays(async (caller, other) => {
      expect(await count(caller, `SELECT COUNT(*) AS n FROM events WHERE traceId = ${literal(caller.canary)}`)).toBeGreaterThan(0);
      const hidden = `traceId = ${literal(other.canary)}`;
      const SHAPES = [
        `SELECT COUNT(*) AS n FROM events WHERE ${hidden}`,
        `WITH a AS (SELECT * FROM events) SELECT COUNT(*) AS n FROM a WHERE ${hidden}`,
        `SELECT COUNT(*) AS n FROM (SELECT traceId FROM events UNION ALL SELECT traceId FROM events) u WHERE ${hidden}`,
        `SELECT COUNT(b.traceId) AS n FROM (SELECT 1 AS one) a LEFT JOIN events b ON b.${hidden}`,
        `SELECT SUM(CASE WHEN ${hidden} THEN 1 ELSE 0 END) AS n FROM events`,
      ];
      for (const query of SHAPES) expect(await count(caller, query)).toBe(0);
    }));

  // Each of these fails on the canary's row and no other. The owner's failure shows that it would.
  const CAST = "The query failed: A value could not be converted to the type of a CAST. Use TRY_CAST to get NULL instead.";
  const DIVISION = "The query failed: A division by zero. Wrap the divisor in NULLIF(…, 0).";
  const FAILS_ON: Array<[string, (id: string) => string, string]> = [
    ["a cast in WHERE", (id) => `SELECT COUNT(*) AS n FROM events WHERE CAST(CASE WHEN traceId = ${id} THEN concat('x', traceId) ELSE '1' END AS BIGINT) = 1`, CAST],
    ["a cast in SELECT", (id) => `SELECT SUM(CAST(CASE WHEN traceId = ${id} THEN concat('x', traceId) ELSE '1' END AS BIGINT)) AS n FROM events`, CAST],
    ["a division in WHERE", (id) => `SELECT COUNT(*) AS n FROM events WHERE 1 / (CASE WHEN traceId = ${id} THEN 0 ELSE 1 END) = 1`, DIVISION],
    [
      "a cast in ON",
      (id) => `SELECT COUNT(*) AS n FROM (SELECT 1 AS one) a JOIN events b ON a.one = CAST(CASE WHEN b.traceId = ${id} THEN concat('x', b.traceId) ELSE '1' END AS BIGINT)`,
      CAST,
    ],
  ];
  for (const [name, query, diagnostic] of FAILS_ON) {
    test(`${name} that fails on the other's event does not fail, and the owner's error does not quote it`, () =>
      bothWays(async (caller, other) => {
        expect(await count(caller, query(literal(other.canary)))).toBe(caller.events);
        const error = (await as(caller, query(literal(caller.canary))).catch((e: unknown) => e)) as Exception;
        expect(error).toBeInstanceOf(Exception);
        expect(error.metadata).toEqual({ code: "sql_failed" });
        expect(error.detail).toBe(diagnostic);
        expect(JSON.stringify([error.message, error.cause])).not.toContain(JSON.stringify(caller.canary).slice(1, -1));
      }));
  }
});
