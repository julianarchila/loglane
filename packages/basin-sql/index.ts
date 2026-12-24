import { Exception } from "@loglane/core";
import { readBoundedBody } from "@loglane/core/bounded-body";

const QUERY_TIMEOUT_MS = 30_000;
const MAX_ATTEMPTS = 3;
const RETRY_BACKOFF_MS = 1_000;
// A shed means the engine could not process the scan under concurrent load.
// Basin SQL scans in this lake took 4 to 21 s when observed, so a shed retry waits
// about as long as those accepted scans usually run and adds jitter so the shed
// callers do not all retry at the same instant and recreate the same concurrent
// load. A slower accepted scan can still overlap a retry.
export const SHED_BACKOFF_MS = 17_000;
const SHED_BACKOFF_JITTER_MS = 5_000;
function shedDelay(): number {
  return SHED_BACKOFF_MS + Math.floor(Math.random() * SHED_BACKOFF_JITTER_MS);
}

// The worker isolate holds 128 MB. A JSON body is parsed into an object graph
// several times its wire size, so the raw body is capped well below the budget:
// a wide raw scan is refused instead of exhausting the isolate.
export const MAX_RESULT_BYTES = 8 * 1024 * 1024;

export type BasinSqlMaxAttempts = 1 | 3;

export interface BasinSqlClientConfig {
  CLOUDFLARE_ACCOUNT_ID: string;
  BASIN_SQL_TOKEN: string;
  /** The R2 bucket that holds the Basin Catalog warehouse. */
  LAKE_BUCKET: string;
}

export interface BasinSqlQueryResult {
  columns: Array<{ name: string; type: string }>;
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  executionTimeMs: number;
  /** What the query read from R2, which is what Basin SQL bills. */
  bytesScanned?: number;
}

// Every non-ok response carries a `kind`. `engine_shed` is the message-less
// `422` the engine answers when it sheds a query under concurrent scan load:
// a transient provider condition. `rejected` covers the other non-ok responses
// in three cases: caller `4xx`, `401`/`403`, and `5xx`. A caller `4xx` such as
// an unknown column is the caller's mistake. A broken token at `401`/`403` and
// an engine failure at `5xx` are provider failures.
export type BasinSqlErrorKind = "engine_shed" | "rejected";

export interface BasinSqlError {
  code: string;
  message: string;
  kind: BasinSqlErrorKind;
}

// The Iceberg table the pipeline sink writes. `loglane install` creates it under this name.
export const LAKE_NAMESPACE = "loglane";
export const LAKE_TABLE_NAME = "events";
export const LAKE_TABLE_ADDRESS = `${LAKE_NAMESPACE}.${LAKE_TABLE_NAME}`;

// Pipelines adds this column to every lake and partitions the table by its UTC day.
export const LAKE_INGEST_COLUMN = "__ingest_ts";

type BoundedBody = { kind: "json"; data: unknown } | { kind: "too-large" } | { kind: "unreadable" };

async function readBoundedJsonBody(response: Response, maxBytes: number): Promise<BoundedBody> {
  if (!response.body) {
    return { kind: "json", data: {} };
  }
  let bytes: Uint8Array | null;
  try {
    bytes = await readBoundedBody(response, maxBytes);
  } catch {
    return { kind: "unreadable" };
  }
  if (!bytes) return { kind: "too-large" };
  try {
    return { kind: "json", data: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    return { kind: "unreadable" };
  }
}

interface BasinSqlResponseBody {
  success?: boolean;
  result?: {
    schema?: Array<{
      name: string;
      descriptor: { type: { name: string } };
    }>;
    rows?: Array<Record<string, unknown>>;
    metrics?: { bytes_scanned?: number };
  };
  errors?: Array<{ message: string }>;
}

// The engine sheds a query it cannot process under concurrent scan load and
// answers 422 with no engine message. Only that outcome is transient: a 401 or a
// 403 is a broken token and a 400 with no message is still a bad query, so a
// message-less body alone never makes a response retryable.
const ENGINE_SHED_STATUS = 422;
function isEngineShed(response: Response, body: BoundedBody): boolean {
  if (response.status !== ENGINE_SHED_STATUS) return false;
  if (body.kind === "too-large") return false;
  const data = body.kind === "json" ? (body.data as BasinSqlResponseBody) : ({} as BasinSqlResponseBody);
  return !(data.errors ?? []).some((entry) => entry.message);
}
export class BasinSqlClient {
  private readonly sqlEndpoint: string;
  private readonly sqlToken: string;
  private readonly accountId: string;
  private readonly bucket: string;

  constructor(env: BasinSqlClientConfig) {
    this.accountId = env.CLOUDFLARE_ACCOUNT_ID;
    this.sqlToken = env.BASIN_SQL_TOKEN;
    this.bucket = env.LAKE_BUCKET;
    this.sqlEndpoint = "https://api.sql.cloudflarestorage.com/api/v1";
  }

  async execute(query: string, maxAttempts: BasinSqlMaxAttempts = MAX_ATTEMPTS): Promise<{ result?: BasinSqlQueryResult; error?: BasinSqlError }> {
    const startTime = Date.now();
    const bucket = this.bucket;

    // Basin SQL latency is highly variable (identical queries observed between 3s
    // and 16s), so a single attempt hitting the timeout is usually a flake on a
    // read-only SELECT; retry before surfacing it. The engine also sheds a
    // query it cannot process under concurrent scan load and answers 422
    // without a message, so that outcome is retried the same way.
    let response: Response | undefined;
    let body: BoundedBody | undefined;
    let lastReason = "";
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const candidate = await fetch(`${this.sqlEndpoint}/accounts/${this.accountId}/basin-sql/query/${bucket}`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.sqlToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ query }),
          signal: AbortSignal.timeout(QUERY_TIMEOUT_MS),
        });
        const candidateBody = await readBoundedJsonBody(candidate, MAX_RESULT_BYTES);
        if (isEngineShed(candidate, candidateBody) && attempt < maxAttempts) {
          lastReason = `${candidate.status} ${candidate.statusText}`.trim();
          await new Promise((resolve) => setTimeout(resolve, shedDelay()));
          continue;
        }
        response = candidate;
        body = candidateBody;
        break;
      } catch (error) {
        lastReason = error instanceof Error ? error.message : String(error);
        if (attempt < maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, RETRY_BACKOFF_MS * attempt));
        }
      }
    }
    if (!response || !body) {
      throw new Exception("Basin SQL query did not complete in time or could not reach the endpoint", 500, {
        bucket,
        timeoutMs: QUERY_TIMEOUT_MS,
        attempts: maxAttempts,
        reason: lastReason,
        providerFailure: true,
      });
    }

    const executionTimeMs = Date.now() - startTime;
    if (body.kind === "too-large") {
      throw new Exception("Basin SQL query result exceeds the maximum response size", 400, {
        bucket,
        maxResultBytes: MAX_RESULT_BYTES,
        guidance: "Add a tighter LIMIT, aggregate the rows, or narrow the time range with __ingest_ts, then try again.",
        providerFailure: false,
      });
    }
    const responseData = (body.kind === "json" ? body.data : {}) as BasinSqlResponseBody;

    if (!response.ok || !responseData.success) {
      const errorMessage = responseData.errors?.[0]?.message || response.statusText || "Query failed";
      return {
        error: {
          code: response.status.toString(),
          message: errorMessage,
          kind: isEngineShed(response, body) ? "engine_shed" : "rejected",
        },
      };
    }

    const columns = (responseData.result?.schema || []).map((col) => ({
      name: col.name,
      type: col.descriptor?.type?.name || "unknown",
    }));

    const rows = responseData.result?.rows || [];

    return {
      result: {
        columns,
        rows,
        rowCount: rows.length,
        executionTimeMs,
        bytesScanned: responseData.result?.metrics?.bytes_scanned,
      },
    };
  }
}
