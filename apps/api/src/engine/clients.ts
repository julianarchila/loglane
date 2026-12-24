import * as logger from "@loglane/core/logger";
import type { BasinSqlError, BasinSqlMaxAttempts, BasinSqlQueryResult } from "@loglane/basin-sql";
import { Exception } from "@loglane/core";

type Row = Record<string, unknown>;

// handleError logs an error's cause and returns its metadata to signed-in callers, so the provider's
// own text goes in the cause only.
function storeFailure(message: string, status: 400 | 500 | 503, metadata: Record<string, unknown>, providerDetail: Record<string, unknown>): Exception<400 | 500 | 503> {
  const failure = new Exception(message, status, metadata);
  failure.cause = providerDetail;
  return failure;
}

export interface LakeExecutor {
  execute(query: string, maxAttempts?: BasinSqlMaxAttempts): Promise<{ result?: BasinSqlQueryResult; error?: BasinSqlError }>;
}

export interface WaeExecutor {
  query(sql: string): Promise<Row[]>;
}

export class WaeSqlClient implements WaeExecutor {
  constructor(private readonly env: { CLOUDFLARE_ACCOUNT_ID: string; ANALYTICS_ENGINE_API_TOKEN: string }) {}

  async query(sql: string): Promise<Row[]> {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${this.env.CLOUDFLARE_ACCOUNT_ID}/analytics_engine/sql`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.env.ANALYTICS_ENGINE_API_TOKEN}` },
      body: sql,
    });
    if (!response.ok) {
      const body = (await response.text()).slice(0, 1000);
      throw storeFailure("The telemetry store did not answer the query", 500, { engine: "fast-path", status: response.status, providerFailure: true }, { body });
    }
    const payload = (await response.json()) as { data?: Row[] };
    return payload.data ?? [];
  }
}

// Runs every query through one place, so a dry run records the SQL and returns no rows, and the
// statistics see every row each engine returned.
export class QueryRunner {
  readonly sql: string[] = [];
  rowsRead = 0;

  constructor(
    private readonly lake: LakeExecutor,
    private readonly wae: WaeExecutor,
    readonly dry: boolean,
  ) {}

  async runLake(query: string): Promise<Row[]> {
    this.sql.push(query);
    if (this.dry) return [];
    const { result, error } = await this.lake.execute(query);
    if (error || !result) {
      const status = Number(error?.code);
      if (status === 404) {
        // The bucket has no Basin Catalog: a setup problem, not a query problem.
        if (/warehouse/i.test(error?.message ?? "")) {
          throw storeFailure(
            "The telemetry lake is not set up: the R2 bucket has no Basin Catalog. Run `loglane install` (or enable the catalog on the bucket) and try again.",
            503,
            { engine: "lake", code: error?.code, kind: error?.kind, providerFailure: false },
            { engineError: error?.message },
          );
        }
        // The pipeline creates the table with its first write, so before any data lands there is nothing to read.
        return [];
      }
      const callerMistake = error?.kind === "rejected" && status >= 400 && status < 500 && status !== 401 && status !== 403;
      // A rejected query is usually SQL this engine wrote, so the reason is worth seeing: it is logged with
      // the query. The client gets the guidance only: an engine message stays on the server.
      if (callerMistake) logger.warn("The lake rejected a query", { code: error?.code, reason: error?.message, query: query.slice(0, 4000) });
      throw storeFailure(
        "The telemetry lake did not answer the query",
        callerMistake ? 400 : 500,
        {
          engine: "lake",
          code: error?.code,
          kind: error?.kind,
          providerFailure: !callerMistake,
          guidance: callerMistake ? "Check the regex patterns and key types in the request, then try again." : undefined,
        },
        { engineError: error?.message },
      );
    }
    this.rowsRead += result.rowCount;
    return result.rows;
  }

  async runWae(query: string): Promise<Row[]> {
    this.sql.push(query);
    if (this.dry) return [];
    const rows = await this.wae.query(query);
    this.rowsRead += rows.length;
    return rows;
  }
}
