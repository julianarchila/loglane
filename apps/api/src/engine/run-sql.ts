import type { BasinSqlError, BasinSqlQueryResult } from "@loglane/basin-sql";
import { Exception } from "@loglane/core";
import * as logger from "@loglane/core/logger";
import type { Timeframe } from "@loglane/telemetry/query";
import type { EngineDeps } from "./run-query";
import { sqlDiagnostic } from "./sql-errors";
import { compileUserSql } from "./user-sql";
import { validateScope } from "./validate";

export type SqlRequest = { workspaceId: string; timeframe: Timeframe; datasets?: string[]; query: string };

export type SqlResult = {
  columns: BasinSqlQueryResult["columns"];
  rows: BasinSqlQueryResult["rows"];
  rowCount: number;
  limit: number;
  limitReached: boolean;
  statistics: { elapsed: number };
};

export async function runSql(deps: Pick<EngineDeps, "lake">, request: SqlRequest): Promise<SqlResult> {
  validateScope(request);
  const { sql, limit } = compileUserSql(request.query, request);
  // Once: a query that ran out of time would read, and bill, the same data again.
  const { result, error } = await deps.lake.execute(sql, 1).catch((failure: unknown) => {
    if (!(failure instanceof Exception)) throw failure;
    if (failure.metadata?.maxResultBytes !== undefined)
      throw new Exception("The result is too large. Select fewer columns, aggregate, or lower the LIMIT.", 400, { code: "sql_result_too_large" });
    if (failure.metadata?.timeoutMs === undefined) throw failure;
    const slow = new Exception("The query did not finish in 30 seconds, or the lake could not be reached. Use a shorter timeframe, or filter before joining.", 503, {
      code: "sql_timeout",
    });
    slow.cause = failure.metadata;
    throw slow;
  });
  if (error) return failed(error, request.query, limit);
  const { columns = [], rows = [], rowCount = 0, executionTimeMs = 0, bytesScanned } = result ?? {};
  // For whoever runs the deployment, and only in the worker's log: the files a query reads also hold other
  // workspaces' events, so neither the response nor the workspace's audit trail can carry this.
  logger.info("A SQL query read the lake", { workspaceId: request.workspaceId, bytesScanned: bytesScanned ?? null, elapsedMs: executionTimeMs, rowCount });
  return { columns, rows, rowCount, limit, limitReached: rowCount >= limit, statistics: { elapsed: executionTimeMs } };
}

// The engine's text can quote events, so it goes neither to the caller nor to a log: the `code` says what happened.
function failed(error: BasinSqlError, query: string, limit: number): SqlResult {
  const status = Number(error.code);
  const fail = (message: string, statusCode: 400 | 500 | 503, code: string): never => {
    const failure = new Exception(message, statusCode, { code });
    failure.cause = { engine: "lake", code: error.code, kind: error.kind };
    throw failure;
  };
  if (status === 404) {
    if (/warehouse/i.test(error.message))
      fail("The telemetry lake is not set up: the R2 bucket has no Basin Catalog. Run `loglane install` and try again.", 503, "lake_not_set_up");
    // The pipeline creates the table with its first write, so before any event lands there is nothing to read.
    return { columns: [], rows: [], rowCount: 0, limit, limitReached: false, statistics: { elapsed: 0 } };
  }
  if (error.kind === "engine_shed") fail("The lake is busy. Try again in a few seconds.", 503, "lake_busy");
  if (status >= 400 && status < 500 && status !== 401 && status !== 403) fail(`The query failed: ${sqlDiagnostic(error.message, query)}`, 400, "sql_failed");
  return fail("The telemetry lake did not answer the query", 500, "lake_failed");
}
