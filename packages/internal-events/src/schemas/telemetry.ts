import type { AiPrice, AiScore } from "@loglane/durable-workspaces/models/ai";
import type { Dataset } from "@loglane/durable-workspaces/models/datasets";
import type { Issue } from "@loglane/durable-workspaces/models/issues";
import type { Marker } from "@loglane/durable-workspaces/models/markers";
import type { Event } from "./event";

export const telemetryEventTypes = [
  "dataset.created",
  "dataset.updated",
  "dataset.deleted",
  "marker.created",
  "marker.updated",
  "marker.deleted",
  "ai_score.created",
  "ai_score.deleted",
  "ai_price.updated",
  "ai_price.deleted",
  "issue.detected",
  "issue.updated",
  "issue.resolved",
  "issue.archived",
  "issue.reopened",
] as const;

type DatasetEvent<Type extends string, Data extends Record<string, unknown> = { dataset: Dataset }> = Event<Type, "dataset", Data>;
// `automatic`: made by ingest the first time telemetry named it.
export type DatasetCreated = DatasetEvent<"dataset.created", { dataset: Dataset | { slug: string }; automatic: boolean }>;
export type DatasetUpdated = DatasetEvent<"dataset.updated", { dataset: Dataset; changes: string[] }>;
export type DatasetDeleted = DatasetEvent<"dataset.deleted">;

type MarkerEvent<Type extends string> = Event<Type, "marker", { marker: Marker }>;
export type MarkerCreated = MarkerEvent<"marker.created">;
export type MarkerUpdated = MarkerEvent<"marker.updated">;
export type MarkerDeleted = MarkerEvent<"marker.deleted">;

type ScoreEvent<Type extends string> = Event<Type, "ai_score", { score: Pick<AiScore, "id"> }>;
export type AiScoreCreated = ScoreEvent<"ai_score.created">;
export type AiScoreDeleted = ScoreEvent<"ai_score.deleted">;
export type AiPriceUpdated = Event<"ai_price.updated", "ai_price", { price: Pick<AiPrice, "model" | "input" | "output" | "cacheRead" | "cacheWrite"> }>;
export type AiPriceDeleted = Event<"ai_price.deleted", "ai_price", { model: string }>;

type IssueEvent<Type extends string, Data extends Record<string, unknown> = { issue: Issue }> = Event<Type, "issue", Data>;
export type IssueDetected = IssueEvent<"issue.detected", { issue: Pick<Issue, "id"> & Partial<Issue>; dataset: string; service: string | null }>;
export type IssueUpdated = IssueEvent<"issue.updated", { issue: Issue; changes: string[] }>;
export type IssueResolved = IssueEvent<"issue.resolved">;
export type IssueArchived = IssueEvent<"issue.archived">;
// A resolved issue that happened again (`regressed`, by ingest) or that someone reopened (`manual`).
export type IssueReopened = IssueEvent<"issue.reopened", { issue: Pick<Issue, "id"> & Partial<Issue>; how: "regressed" | "manual" }>;

export type TelemetryInternalEvent =
  | DatasetCreated
  | DatasetUpdated
  | DatasetDeleted
  | MarkerCreated
  | MarkerUpdated
  | MarkerDeleted
  | AiScoreCreated
  | AiScoreDeleted
  | AiPriceUpdated
  | AiPriceDeleted
  | IssueDetected
  | IssueUpdated
  | IssueResolved
  | IssueArchived
  | IssueReopened;
