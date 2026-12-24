import type { Event } from "./event";

export const operationEventTypes = ["telemetry.query_executed", "retention_run.completed", "retention_run.failed"] as const;

export type TelemetryQueryKind =
  | "query"
  | "sql"
  | "keys"
  | "values"
  | "outliers"
  | "pattern_tokens"
  | "services"
  | "service_breakdown"
  | "service_map"
  | "metrics"
  | "metric_series"
  | "issue_services"
  | "ingestion"
  | "ai";
// One query run against the workspace's telemetry, from the explorer, a dashboard, an alert preview, the CLI or an agent.
export type TelemetryQueryExecuted = Event<
  "telemetry.query_executed",
  "workspace",
  { kind: TelemetryQueryKind; datasets: string[]; view: string | null; timeframeMs: number | null; durationMs: number; ok: boolean; error: string | null }
>;

// Retention runs once a day for the whole deployment, so these carry no workspace.
type RetentionEvent<Type extends string> = Event<Type, "retention_run", { days: number; detail: string }>;
export type RetentionRunCompleted = RetentionEvent<"retention_run.completed">;
export type RetentionRunFailed = RetentionEvent<"retention_run.failed">;

export type OperationInternalEvent = TelemetryQueryExecuted | RetentionRunCompleted | RetentionRunFailed;
