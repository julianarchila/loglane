import { describe, expect, mock, test } from "bun:test";
import type { LakeExecutor, WaeExecutor } from "./clients";
import { runKeys, runValues } from "./run-keys";
import { type EngineDeps, runQuery, type WorkspaceQueryRequest } from "./run-query";
import type { FilterNode, QueryRequest } from "@loglane/telemetry/query";

type Row = Record<string, unknown>;

const HOUR = 60 * 60_000;
const TO = Date.UTC(2026, 11, 2, 12, 0, 0);
const timeframe = { from: TO - HOUR, to: TO };
const WS = "ws_0000000000000000000000000000000a";

function deps(lakeRows: (sql: string) => Row[] = () => [], waeRows: (sql: string) => Row[] = () => []) {
  const lakeSql: string[] = [];
  const waeSql: string[] = [];
  const lake: LakeExecutor = {
    execute: mock(async (query: string) => {
      lakeSql.push(query);
      const rows = lakeRows(query);
      return { result: { columns: [], rows, rowCount: rows.length, executionTimeMs: 1 } };
    }),
  };
  const wae: WaeExecutor = {
    query: mock(async (query: string) => {
      waeSql.push(query);
      return waeRows(query);
    }),
  };
  const value: EngineDeps = { lake, wae, waeDataset: "loglane_telemetry_events", newRunId: () => "run_1", now: () => 0 };
  return { deps: value, lakeSql, waeSql, lake };
}

function request(overrides: Partial<QueryRequest>): WorkspaceQueryRequest {
  return { workspaceId: WS, timeframe, view: "events", ...overrides };
}

describe("validation", () => {
  test("refuses a reversed or over-long timeframe", async () => {
    const { deps: d } = deps();
    await expect(runQuery(d, request({ timeframe: { from: TO, to: TO - 1 } }))).rejects.toThrow("Telemetry timeframe must start before it ends");
    await expect(runQuery(d, request({ timeframe: { from: TO - 91 * 24 * HOUR, to: TO } }))).rejects.toThrow("Telemetry timeframe is longer than 90 days");
  });
});

describe("events view", () => {
  test("reads events from the lake and the count series from Analytics Engine", async () => {
    const eventRow: Row = {
      tsMs: TO - 1000,
      dataset: "otel",
      type: "span",
      service: "cart",
      spanId: "abc",
      statusCode: 200,
      durationMs: 12.5,
      attrNames: ["http.route", "cache.hit"],
      attrValues: ["/cart", "true"],
      numAttrNames: ["bytes"],
      numAttrValues: [512],
      truncated: false,
    };
    const {
      deps: d,
      lakeSql,
      waeSql,
    } = deps(
      () => [eventRow],
      () => [{ bucket: TO - 5 * 60_000, n: 230.4, r: 128 }],
    );
    const result = await runQuery(d, request({ parameters: { filters: [{ key: "$metadata.service", operation: "eq", type: "string", value: "cart" }] } }));

    expect(lakeSql).toHaveLength(1);
    expect(lakeSql[0]).toContain(`FROM loglane.events`);
    expect(lakeSql[0]).toContain(`WHERE "workspaceId" = '${WS}'\n  AND __ingest_ts >=`);
    expect(lakeSql[0]).toContain(`__ingest_ts >= CAST('2026-11-30T10:50:00.000Z' AS TIMESTAMP)`);
    expect(lakeSql[0]).toContain(`__ingest_ts < CAST('2026-12-04T12:10:00.000Z' AS TIMESTAMP)`);
    expect(lakeSql[0]).toContain(`"timestamp" >= CAST('2026-12-02T11:00:00.000Z' AS TIMESTAMP)`);
    expect(lakeSql[0]).toContain(`"service" = 'cart'`);
    expect(lakeSql[0]).toContain(`ORDER BY "tsMs" DESC, "tieKey" DESC\nLIMIT 101`);

    expect(waeSql).toHaveLength(1);
    expect(waeSql[0]).toContain(`FROM "loglane_telemetry_events"`);
    expect(waeSql[0]).toContain(`WHERE index1 = '${WS}'\n  AND timestamp >=`);
    expect(waeSql[0]).toContain(`SUM(double4 * double6 * _sample_interval) AS n`);
    expect(waeSql[0]).toContain(`floor(double1 / 300000) * 300000 AS bucket`);
    expect(waeSql[0]).toContain(`blob3 = 'cart'`);

    const events = result.events;
    expect(events?.events[0]).toEqual({
      $metadata: { id: `${TO - 1000}:abc`, type: "span", service: "cart", spanId: "abc", statusCode: 200, duration: 12.5 },
      dataset: "otel",
      timestamp: TO - 1000,
      source: { "http.route": "/cart", "cache.hit": "true", bytes: 512 },
    });
    expect(events?.series).toHaveLength(12);
    expect(events?.series[0]?.time).toBe("2026-12-02T11:00:00Z");
    expect(events?.series[11]).toEqual({ time: "2026-12-02T11:55:00Z", data: [{ value: 230, count: 230, interval: 300, sampleInterval: 1.8, groups: [] }] });
    expect(events?.series[0]?.data).toEqual([{ value: 0, count: 0, interval: 300, sampleInterval: 1, groups: [] }]);
    expect(events?.count).toBe(230);
    expect(events?.fields.map((field) => field.key)).toEqual([
      "$metadata.duration",
      "$metadata.service",
      "$metadata.spanId",
      "$metadata.statusCode",
      "$metadata.type",
      "bytes",
      "cache.hit",
      "dataset",
      "http.route",
    ]);
    expect(result.run).toEqual({ id: "run_1", view: "events", granularity: 12, timeframe, status: "COMPLETED", dry: false });
    expect(result.statistics.engine).toBe("lake");
  });

  test("pages older events from the cursor and builds a text event source", async () => {
    const { deps: d, lakeSql } = deps((sql) => (sql.includes('"tsMs"') ? [{ tsMs: TO - 5000, dataset: "http", source: "plain line", insertId: "i1" }] : []));
    const result = await runQuery(
      d,
      request({ offset: `${TO - 2000}:x`, limit: 5000, parameters: { needle: { value: "line" }, filters: [{ key: "user.id", operation: "exists", type: "string" }] } }),
    );
    expect(lakeSql[0]).toContain(`"timestamp" < CAST('2026-12-02T11:59:58.001Z' AS TIMESTAMP)`);
    expect(lakeSql[0]).toContain(`= ${TO - 2000} AND COALESCE("insertId", "spanId", md5(`);
    expect(lakeSql[0]).toContain("LIMIT 2001");
    expect(lakeSql[1]).toContain(`GROUP BY "bucket"`);
    expect(result.events?.events[0]?.source).toEqual({ message: "plain line" });
    expect(result.events?.events[0]?.$metadata.id).toBe(`${TO - 5000}:i1`);
  });

  test("a dry run returns the SQL plan without running it", async () => {
    const { deps: d, lake } = deps();
    const result = await runQuery(d, request({ dry: true }));
    expect(lake.execute).not.toHaveBeenCalled();
    expect(result.run.dry).toBe(true);
    expect(result.run.sql).toHaveLength(2);
    expect(result.events?.events).toEqual([]);
  });
});

describe("calculations view", () => {
  test("runs fixed-field calculations on Analytics Engine, one query per calculation", async () => {
    const {
      deps: d,
      waeSql,
      lakeSql,
    } = deps(
      () => [],
      (sql) =>
        sql.includes("AS bucket")
          ? [{ bucket: TO - 5 * 60_000, g0: "cart", c0: 7, n: 7, r: 7 }]
          : [
              { g0: "cart", c0: 7, n: 7, r: 7 },
              { g0: "api", c0: 3, n: 3, r: 3 },
            ],
    );
    const result = await runQuery(
      d,
      request({
        view: "calculations",
        parameters: {
          calculations: [{ operator: "count" }, { operator: "p95", key: "$metadata.duration", alias: "latency" }],
          groupBys: [{ type: "string", value: "$metadata.service" }],
          havings: [{ key: "count", operation: "gt", value: 1 }],
          limit: 5,
        },
      }),
    );
    expect(lakeSql).toHaveLength(0);
    // Totals and series for each calculation, and whether the window was sampled, as the answer is sparse.
    expect(waeSql).toHaveLength(5);
    const countSql = waeSql.find((sql) => sql.includes("SUM(double4 * double6 * _sample_interval) AS c0") && !sql.includes("AS bucket"));
    expect(countSql).toContain("GROUP BY g0");
    expect(countSql).toContain("HAVING SUM(double4 * double6 * _sample_interval) > 1");
    expect(countSql).toContain("LIMIT 5");
    const p95Sql = waeSql.find(
      (sql) => sql.includes("quantileExactWeighted(0.95)(double2, toUInt32(round(double4 * 1000)) * toUInt32(double6) * _sample_interval) AS c0") && !sql.includes("AS bucket"),
    );
    expect(p95Sql).toContain("double2 >= 0");
    expect(p95Sql).toContain(`((blob3 = 'cart') OR (blob3 = 'api'))`);
    expect(p95Sql).not.toContain("HAVING");
    expect(p95Sql).not.toContain("ORDER BY");
    const seriesSql = waeSql.find((sql) => sql.includes("AS bucket"));
    expect(seriesSql).toContain(`((blob3 = 'cart') OR (blob3 = 'api'))`);

    expect(result.statistics.engine).toBe("fast-path");
    expect(result.calculations?.map((c) => [c.alias, c.calculation])).toEqual([
      ["count", "count"],
      ["latency", "p95($metadata.duration)"],
    ]);
    const count = result.calculations?.[0];
    expect(count?.aggregates).toEqual([
      { value: 7, count: 7, interval: 3600, sampleInterval: 1, groups: [{ key: "$metadata.service", value: "cart" }] },
      { value: 3, count: 3, interval: 3600, sampleInterval: 1, groups: [{ key: "$metadata.service", value: "api" }] },
    ]);
    expect(count?.series[11]?.data).toEqual([
      { value: 7, count: 7, interval: 300, sampleInterval: 1, groups: [{ key: "$metadata.service", value: "cart" }] },
      { value: 0, count: 0, interval: 300, sampleInterval: 1, groups: [{ key: "$metadata.service", value: "api" }] },
    ]);
    expect(result.calculations?.[1]?.series[0]?.data).toEqual([]);
  });

  test("runs attribute calculations on the lake in one aggregate and one series query", async () => {
    const {
      deps: d,
      lakeSql,
      waeSql,
    } = deps((sql) => (sql.includes('AS "bucket"') ? [{ bucket: TO - 60 * 60_000, g0: "true", c0: 4, c1: 2.5, n: 4 }] : [{ g0: "true", c0: 4, c1: 2.5, n: 4 }]));
    const result = await runQuery(
      d,
      request({
        view: "calculations",
        granularity: 60,
        parameters: {
          calculations: [
            { operator: "uniq", key: "user.id" },
            { operator: "avg", key: "http.latency" },
          ],
          groupBys: [{ type: "boolean", value: "cache.hit" }],
          orderBy: { value: "avg(http.latency)", order: "asc" },
        },
      }),
    );
    expect(waeSql).toHaveLength(0);
    expect(lakeSql).toHaveLength(2);
    expect(lakeSql[0]).toContain(`approx_distinct("attrValues"[CAST(array_position("attrNames", 'user.id') AS BIGINT)]) AS "c0"`);
    const latency = `"numAttrValues"[CAST(array_position("numAttrNames", 'http.latency') AS BIGINT)]`;
    expect(lakeSql[0]).toContain(`SUM(CAST(${latency} AS DOUBLE) * "sampleInterval") / SUM(CASE WHEN ${latency} IS NOT NULL THEN "sampleInterval" END) AS "c1"`);
    expect(lakeSql[0]).toContain(`ORDER BY "c1" ASC\nLIMIT 10`);
    expect(lakeSql[1]).toContain(`CAST(FLOOR(date_part('epoch', "timestamp") * 1000 / 60000) AS BIGINT) * 60000 AS "bucket"`);
    expect(lakeSql[1]).toContain(`GROUP BY "bucket", "g0"`);
    expect(result.run.granularity).toBe(60);
    expect(result.calculations?.[0]?.aggregates[0]?.groups).toEqual([{ key: "cache.hit", value: true }]);
    expect(result.calculations?.[1]?.aggregates[0]?.value).toBe(2.5);
    expect(result.statistics.engine).toBe("lake");
  });

  test("a lake count weighs each event by its sample interval, and is zero over nothing", async () => {
    const calculations = [{ operator: "count" as const }, { operator: "count" as const, key: "user.id" }];
    const parameters = { calculations, filters: [{ key: "user.id", operation: "exists" as const, type: "string" as const }] };
    const sampled = deps((sql) => (sql.includes('AS "bucket"') ? [] : [{ c0: 40, c1: 30, n: 40, r: 4 }]));
    const result = await runQuery(sampled.deps, request({ view: "calculations", parameters }));
    expect(sampled.lakeSql[0]).toContain(`SUM("sampleInterval") AS "c0"`);
    expect(sampled.lakeSql[0]).toContain(`IS NOT NULL THEN "sampleInterval" ELSE 0 END) AS "c1"`);
    expect(result.calculations?.[0]?.aggregates).toEqual([{ value: 40, count: 40, interval: 3600, sampleInterval: 10, groups: [] }]);

    const empty = await runQuery(deps(() => [{ c0: null, c1: null, n: null, r: 0 }]).deps, request({ view: "calculations", parameters }));
    expect(empty.calculations?.map((calculation) => calculation.aggregates[0]?.value)).toEqual([0, 0]);
  });

  test("refuses a having that names no calculation", async () => {
    const { deps: d } = deps();
    await expect(runQuery(d, request({ view: "calculations", parameters: { havings: [{ key: "nope", operation: "gt", value: 1 }] } }))).rejects.toThrow(
      "Telemetry having names no calculation",
    );
  });
});

describe("a sparse answer from Analytics Engine", () => {
  const filters: FilterNode[] = [{ key: "$span.target", operation: "eq", type: "string", value: "status.example.com" }];
  const window = { from: Date.UTC(2026, 11, 20, 11), to: Date.UTC(2026, 11, 20, 12) };
  const groupBys = [{ type: "string" as const, value: "$metadata.service" }];
  const isSampling = (sql: string) => sql.startsWith("SELECT SUM(double4 * _sample_interval) AS n, count() AS r\n");
  // Analytics Engine answers `points` for the filtered query, over a window with one point kept in `interval`.
  const wae = (points: Row[], interval: number) => (sql: string) => (isSampling(sql) ? [{ n: 1000 * interval, r: 1000 }] : points);
  const lakeOne = (sql: string): Row[] =>
    sql.includes('AS "c0"')
      ? [{ ...(sql.includes('AS "bucket"') ? { bucket: window.to - 5 * 60_000 } : {}), g0: "outages", c0: 1, n: 1, r: 1 }]
      : sql.includes('AS "bucket"')
        ? [{ bucket: window.to - 5 * 60_000, n: 1, r: 1 }]
        : [{ tsMs: window.to - 1000, dataset: "otel", type: "span", spanId: "abc" }];
  const calculations = request({ view: "calculations", timeframe: window, parameters: { filters, groupBys } });

  test("a rare event the sample left out is counted from the lake", async () => {
    const { deps: d, waeSql } = deps(lakeOne, wae([], 15));
    const result = await runQuery(d, calculations);
    expect(result.statistics.engine).toBe("lake");
    expect(result.calculations?.[0]?.aggregates).toEqual([{ value: 1, count: 1, interval: 3600, sampleInterval: 1, groups: [{ key: "$metadata.service", value: "outages" }] }]);
    expect(result.calculations?.[0]?.series[11]?.data[0]?.value).toBe(1);
    expect(waeSql.filter(isSampling)).toHaveLength(1);
    expect(waeSql.find(isSampling)).not.toContain("status.example.com");
  });

  test("the events view counts the event it lists", async () => {
    const result = await runQuery(deps(lakeOne, wae([], 15)).deps, request({ timeframe: window, parameters: { filters } }));
    expect(result.events?.events).toHaveLength(1);
    expect(result.events?.count).toBe(1);
  });

  test("an unsampled window, or enough points, stays on the fast path", async () => {
    const unsampled = deps(lakeOne, wae([], 1));
    expect((await runQuery(unsampled.deps, calculations)).statistics.engine).toBe("fast-path");
    expect(unsampled.lakeSql).toHaveLength(0);

    const dense = deps(lakeOne, wae([{ g0: "outages", c0: 1500, n: 1500, r: 100 }], 15));
    expect((await runQuery(dense.deps, calculations)).calculations?.[0]?.aggregates[0]?.value).toBe(1500);
    expect(dense.lakeSql).toHaveLength(0);
    expect(dense.waeSql.filter(isSampling)).toHaveLength(0);
  });

  test("the fast path's answer stands when the lake is behind or fails", async () => {
    const points = wae([{ g0: "outages", c0: 45, n: 45, r: 3 }], 15);
    const behind = await runQuery(deps(lakeOne, points).deps, calculations);
    expect(behind.statistics.engine).toBe("fast-path");
    expect(behind.calculations?.[0]?.aggregates[0]?.value).toBe(45);

    const failing = deps(() => {
      throw new Error("lake down");
    }, points);
    expect((await runQuery(failing.deps, calculations)).calculations?.[0]?.aggregates[0]?.value).toBe(45);
  });

  test("a heatmap falls back with its summary", async () => {
    const { deps: d } = deps(
      (sql) => {
        if (sql.includes('AS "lo"')) return [{ lo: 0, hi: 64, n: 1 }];
        if (sql.includes('AS "bin"')) return [{ bucket: window.to - 5 * 60_000, bin: 50, n: 1 }];
        return [{ c0: 1, c1: 64, c2: 64, c3: 64, c4: 64, n: 1, r: 1 }];
      },
      wae([], 15),
    );
    const result = await runQuery(
      d,
      request({ view: "calculations", timeframe: window, parameters: { filters, calculations: [{ operator: "heatmap", key: "$metadata.duration" }] } }),
    );
    expect(result.calculations?.[0]?.heatmap?.count).toBe(1);
    expect(result.calculations?.[0]?.summary?.[0]?.aggregates[0]?.value).toBe(1);
  });
});

describe("traces, invocations and patterns views", () => {
  test("folds trace summaries across services and errors", async () => {
    const { deps: d, lakeSql } = deps((sql) => {
      if (sql.includes(`AS "lastMs"`)) return [{ traceId: "t1", lastMs: TO - 10 }];
      return [
        { traceId: "t1", service: "api", err: null, spans: 2, startMs: TO - 100, endMs: TO - 20, rootSpanName: "GET /cart", rootTransactionName: "cart" },
        { traceId: "t1", service: "db", err: "timeout", spans: 1, startMs: TO - 90, endMs: TO - 10, rootSpanName: null, rootTransactionName: null },
      ];
    });
    const result = await runQuery(d, request({ view: "traces" }));
    expect(lakeSql[1]).toContain(`"traceId" IN ('t1')`);
    expect(lakeSql[1]).toContain(`CASE WHEN "statusCode" >= 500 THEN concat('HTTP ', CAST("statusCode" AS VARCHAR)) END`);
    expect(lakeSql[1]).toContain(`CASE WHEN lower("level") IN ('error', 'fatal', 'critical') THEN COALESCE("message", "level") END`);
    expect(result.traces).toEqual([
      {
        traceId: "t1",
        rootSpanName: "GET /cart",
        rootTransactionName: "cart",
        service: ["api", "db"],
        spans: 3,
        errors: ["timeout"],
        traceStartMs: TO - 100,
        traceEndMs: TO - 10,
        traceDurationMs: 90,
      },
    ]);
  });

  test("groups invocation events by request id", async () => {
    const { deps: d } = deps((sql) =>
      sql.includes(`"requestId", MAX`)
        ? [{ requestId: "r1" }, { requestId: "r2" }]
        : [
            { tsMs: TO - 5, dataset: "w", requestId: "r1", insertId: "a" },
            { tsMs: TO - 6, dataset: "w", requestId: "r1", insertId: "b" },
          ],
    );
    const result = await runQuery(d, request({ view: "invocations" }));
    expect(Object.keys(result.invocations ?? {})).toEqual(["r1", "r2"]);
    expect(result.invocations?.r1?.map((event) => event.$metadata.id)).toEqual([`${TO - 5}:a`, `${TO - 6}:b`]);
    expect(result.invocations?.r2).toEqual([]);
  });

  test("returns top patterns with their series, merging templates that differ in a word", async () => {
    const { deps: d, lakeSql } = deps((sql) =>
      sql.includes('AS "bucket"')
        ? [
            { bucket: TO - 5 * 60_000, pattern: "user alice failed", field: "messageTemplate", service: "auth", n: 6 },
            { bucket: TO - 5 * 60_000, pattern: "user bob failed", field: "messageTemplate", service: "auth", n: 3 },
            { bucket: TO - 5 * 60_000, pattern: "disk <n>% full", field: "errorTemplate", service: "db", n: 2 },
          ]
        : [
            { pattern: "user alice failed", field: "messageTemplate", service: "auth", n: 6 },
            { pattern: "user bob failed", field: "messageTemplate", service: "auth", n: 3 },
            { pattern: "disk <n>% full", field: "errorTemplate", service: "db", n: 2 },
          ],
    );
    const result = await runQuery(d, request({ view: "patterns" }));
    expect(lakeSql[0]).toContain(`COALESCE("messageTemplate", "errorTemplate") AS "pattern"`);
    expect(lakeSql[0]).toContain(`GROUP BY "pattern", "field", "service"`);
    expect(lakeSql[1]).toContain(`COALESCE("messageTemplate", "errorTemplate") = 'user bob failed'`);
    expect(result.patterns?.map((p) => [p.pattern, p.field, p.count, p.templates])).toEqual([
      ["user <*> failed", "messageTemplate", 9, ["user alice failed", "user bob failed"]],
      ["disk <n>% full", "errorTemplate", 2, ["disk <n>% full"]],
    ]);
    expect(result.patterns?.[0]?.series[11]?.data[0]?.value).toBe(9);
  });

  test("maps a lake rejection to a caller error", async () => {
    const lake: LakeExecutor = { execute: async () => ({ error: { code: "400", message: "invalid regex", kind: "rejected" } }) };
    const d: EngineDeps = { lake, wae: { query: async () => [] }, waeDataset: "x" };
    await expect(runQuery(d, request({ view: "traces" }))).rejects.toMatchObject({ detail: "The telemetry lake did not answer the query", statusCode: 400 });
  });

  test("a bucket without Basin Catalog is a setup problem, not a caller error", async () => {
    const lake: LakeExecutor = { execute: async () => ({ error: { code: "404", message: "warehouse does not exist", kind: "rejected" } }) };
    const d: EngineDeps = { lake, wae: { query: async () => [] }, waeDataset: "x" };
    await expect(runQuery(d, request({ view: "events" }))).rejects.toMatchObject({ statusCode: 503 });
  });

  test("before the pipeline's first write creates the table, the lake reads as empty", async () => {
    const lake: LakeExecutor = { execute: async () => ({ error: { code: "404", message: "table loglane.events not found", kind: "rejected" } }) };
    const d: EngineDeps = { lake, wae: { query: async () => [] }, waeDataset: "x" };
    const result = await runQuery(d, request({ view: "events" }));
    expect(result.run.status).toBe("COMPLETED");
  });
});

describe("keys and values", () => {
  test("folds keys from the newest rows", async () => {
    const { deps: d, lakeSql } = deps(() => [
      { tsMs: TO - 10, attrNames: ["http.route"], numAttrNames: ["bytes"], has_service: 1, has_durationMs: 1 },
      { tsMs: TO - 20, attrNames: ["http.route", "user.id"], numAttrNames: [], has_service: 1 },
    ]);
    const keys = await runKeys(d, { workspaceId: WS, timeframe, keyNeedle: { value: "HTTP" } });
    expect(lakeSql[0]).toContain("LIMIT 1000");
    expect(keys).toEqual([{ key: "http.route", type: "string", lastSeenAt: TO - 10 }]);
    const all = await runKeys(d, { workspaceId: WS, timeframe });
    expect(all.map((item) => item.key)).toEqual(["$metadata.duration", "$metadata.service", "bytes", "dataset", "http.route", "user.id"]);
  });

  test("lists fixed-field values from Analytics Engine and attribute values from the lake", async () => {
    const {
      deps: d,
      waeSql,
      lakeSql,
    } = deps(
      () => [{ dataset: "otel", value: "200", n: 4 }],
      () => [{ ds: "otel", v: "cart", n: 10.4 }],
    );
    expect(await runValues(d, { workspaceId: WS, timeframe, key: "$metadata.service", type: "string" })).toEqual([
      { key: "$metadata.service", type: "string", value: "cart", dataset: "otel", count: 10 },
    ]);
    expect(waeSql[0]).toContain("blob3 != ''");
    expect(await runValues(d, { workspaceId: WS, timeframe, key: "http.status", type: "number", needle: { value: "20" } })).toEqual([
      { key: "http.status", type: "number", value: 200, dataset: "otel", count: 4 },
    ]);
    expect(lakeSql[0]).toContain(`array_has("numAttrNames", 'http.status')`);
    expect(lakeSql[0]).toContain(`strpos(lower(CAST("numAttrValues"[CAST(array_position("numAttrNames", 'http.status') AS BIGINT)] AS VARCHAR)), '20') > 0`);
  });
});

describe("series coverage, write-time bounds and paging", () => {
  test("keeps every bucket that holds part of the window", async () => {
    const from = Date.UTC(2026, 11, 2, 11, 2);
    const to = Date.UTC(2026, 11, 2, 11, 17);
    const { deps: d, waeSql } = deps(
      () => [],
      () => [
        { bucket: Date.UTC(2026, 11, 2, 11, 0), n: 2, r: 2 },
        { bucket: Date.UTC(2026, 11, 2, 11, 15), n: 3, r: 3 },
      ],
    );
    const result = await runQuery(d, request({ timeframe: { from, to } }));
    expect(result.events?.series.map((point) => point.time)).toEqual(["2026-12-02T11:00:00Z", "2026-12-02T11:05:00Z", "2026-12-02T11:10:00Z", "2026-12-02T11:15:00Z"]);
    expect(result.events?.count).toBe(5);
    expect(waeSql[0]).toContain("GROUP BY bucket\nORDER BY bucket\nLIMIT 4");
  });

  test("bounds the write time by the accepted event-time skew on both engines", async () => {
    const { deps: d, lakeSql, waeSql } = deps();
    await runQuery(d, request({}));
    const from = timeframe.from - 2 * 24 * HOUR - 10 * 60_000;
    const to = timeframe.to + 2 * 24 * HOUR + 10 * 60_000;
    expect(lakeSql[0]).toContain(`__ingest_ts >= CAST('${new Date(from).toISOString()}' AS TIMESTAMP)`);
    expect(lakeSql[0]).toContain(`__ingest_ts < CAST('${new Date(to).toISOString()}' AS TIMESTAMP)`);
    expect(waeSql[0]).toContain(`timestamp >= toDateTime(${from / 1000})`);
    expect(waeSql[0]).toContain(`timestamp < toDateTime(${to / 1000})`);
    expect(waeSql[0]).toContain(`double1 >= ${timeframe.from}`);
  });

  test("pages through 101 events that share one millisecond", async () => {
    const ms = TO - 1000;
    const keys = Array.from({ length: 101 }, (_, i) => `k${String(i).padStart(3, "0")}`);
    const { deps: d } = deps((sql) => {
      if (!sql.includes(`AS "tieKey"`)) return [];
      const limit = Number(/LIMIT (\d+)$/.exec(sql)?.[1]);
      const after = /md5\(concat_ws\([^)]*\)\)\) < '(k\d+)'\)\)/.exec(sql)?.[1];
      return keys
        .filter((key) => after === undefined || key < after)
        .sort()
        .reverse()
        .slice(0, limit)
        .map((key) => ({ tsMs: ms, dataset: "otel", message: key, tieKey: key }));
    });
    const first = await runQuery(d, request({ limit: 100 }));
    expect(first.events?.events).toHaveLength(100);
    expect(first.events?.hasMore).toBe(true);
    const last = first.events?.events.at(-1)?.$metadata.id;
    expect(last).toBe(`${ms}:k001`);
    const second = await runQuery(d, request({ limit: 100, offset: last }));
    expect(second.events?.events.map((event) => event.$metadata.id)).toEqual([`${ms}:k000`]);
    expect(second.events?.hasMore).toBe(false);
    const seen = new Set([...(first.events?.events ?? []), ...(second.events?.events ?? [])].map((event) => event.$metadata.id));
    expect(seen.size).toBe(101);
  });

  test("pages traces by last time and trace id, inside the request filters", async () => {
    const filters: FilterNode[] = [{ key: "$metadata.service", operation: "eq", type: "string", value: "cart" }];
    const { deps: d, lakeSql } = deps((sql) => (sql.startsWith("SELECT MAX(") ? [{ lastMs: TO - 10 }] : []));
    await runQuery(d, request({ view: "traces", offset: "t5", parameters: { filters } }));
    const maxMs = `MAX(CAST(date_part('epoch', "timestamp") * 1000 AS BIGINT))`;
    expect(lakeSql[0]).toContain(`"service" = 'cart'`);
    expect(lakeSql[0]).toContain(`"traceId" = 't5'`);
    expect(lakeSql[1]).toContain(`HAVING (${maxMs} < ${TO - 10} OR (${maxMs} = ${TO - 10} AND "traceId" < 't5'))`);
    expect(lakeSql[1]).toContain(`ORDER BY "lastMs" DESC, "traceId" DESC`);
  });
});

describe("Analytics Engine group selection", () => {
  test("selects one group set from the ordering calculation", async () => {
    const { deps: d, waeSql } = deps(
      () => [],
      (sql) => {
        if (sql.includes("AS bucket")) return [];
        if (sql.includes("quantileExactWeighted")) return [{ g0: "api", c0: 900, n: 3, r: 3 }];
        return [
          { g0: "cart", c0: 50, n: 50, r: 50 },
          { g0: "api", c0: 3, n: 3, r: 3 },
        ];
      },
    );
    const result = await runQuery(
      d,
      request({
        view: "calculations",
        parameters: {
          calculations: [{ operator: "count" }, { operator: "p95", key: "$metadata.duration", alias: "latency" }],
          groupBys: [{ type: "string", value: "$metadata.service" }],
          orderBy: { value: "latency", order: "desc" },
          havings: [{ key: "latency", operation: "gt", value: 100 }],
          limit: 1,
        },
      }),
    );
    expect(waeSql[0]).toContain("HAVING quantileExactWeighted(0.95)(double2, toUInt32(round(double4 * 1000)) * toUInt32(double6) * _sample_interval) > 100");
    expect(waeSql[0]).toContain("ORDER BY c0 DESC\nLIMIT 1");
    const countSql = waeSql.find((sql) => sql.includes("SUM(double4 * double6 * _sample_interval) AS c0") && !sql.includes("AS bucket"));
    expect(countSql).toContain(`((blob3 = 'api'))`);
    expect(countSql).not.toContain("ORDER BY");
    expect(result.calculations?.map((calculation) => calculation.aggregates.map((aggregate) => aggregate.groups[0]?.value))).toEqual([["api"], ["api"]]);
    expect(result.calculations?.[0]?.aggregates[0]?.value).toBe(3);
  });

  test("groups an absent double as an absent value", async () => {
    const { deps: d, waeSql } = deps(
      () => [],
      (sql) =>
        sql.includes("AS bucket")
          ? []
          : [
              { g0: -1, c0: 4, n: 4, r: 4 },
              { g0: 200, c0: 2, n: 2, r: 2 },
            ],
    );
    const result = await runQuery(d, request({ view: "calculations", parameters: { groupBys: [{ type: "number", value: "$metadata.statusCode" }] } }));
    expect(result.calculations?.[0]?.aggregates.map((aggregate) => aggregate.groups[0]?.value)).toEqual(["", 200]);
    const seriesSql = waeSql.find((sql) => sql.includes("AS bucket"));
    expect(seriesSql).toContain("((double3 < 0) OR (double3 = 200))");
  });
});
