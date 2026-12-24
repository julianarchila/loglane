import type { Context } from "hono";
import type { TelemetryQueryKind } from "@loglane/internal-events";
import { Exception } from "@loglane/core";
import { emitEvent } from "./events";
import type { RouteEnv } from "./routes/types";

type QueryShape = { datasets?: string[] | null; view?: string | null; timeframe?: { from: number; to: number } | null };

// A message about someone's SQL can quote the SQL, or the events it read. The event gets a code instead.
function sqlErrorCode(error: unknown): string {
  if (!(error instanceof Exception)) return "internal_error";
  return typeof error.metadata?.code === "string" ? error.metadata.code : `http_${error.statusCode}`;
}

// Runs one read of the workspace's telemetry and emits telemetry.query_executed for it, failed or not: which
// kind of read, over which datasets and how long a window, and how long it took. Never the filters or values.
export async function trackQuery<T>(c: Context<RouteEnv>, kind: TelemetryQueryKind, shape: QueryShape, run: () => Promise<T>): Promise<T> {
  const started = Date.now();
  const emitFor = (ok: boolean, error: string | null) =>
    void emitEvent(c, {
      type: "telemetry.query_executed",
      resource: { type: "workspace", id: c.get("workspace").id },
      data: {
        kind,
        datasets: shape.datasets ?? [],
        view: shape.view ?? null,
        timeframeMs: shape.timeframe ? shape.timeframe.to - shape.timeframe.from : null,
        durationMs: Date.now() - started,
        ok,
        error,
      },
    });
  try {
    const result = await run();
    emitFor(true, null);
    return result;
  } catch (error) {
    emitFor(false, kind === "sql" ? sqlErrorCode(error) : String((error as Error)?.message ?? error).slice(0, 500));
    throw error;
  }
}
