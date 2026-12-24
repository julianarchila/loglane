// The shapes of the management API (apps/api), as the web app reads them.

export type AuthMethod = "session" | "api-key";

export interface SessionUser {
  id: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
}

// The ways in this deployment offers: GitHub and Google when their OAuth apps are set up, email always.
export interface AuthProviders {
  github: boolean;
  google: boolean;
  email: true;
}

export interface Session {
  authenticated: boolean;
  method: AuthMethod | null;
  user: SessionUser | null;
  providers: AuthProviders;
  /** Set when this deployment has its own terms and privacy policy. */
  legal?: { termsUrl: string; privacyUrl: string };
}

export type TokenKind = "ingest" | "api";

// An agent that has connected to /mcp: one per caller (API key, Access user or password) and client name.
export interface McpClient {
  id: string;
  auth: "api-key" | "session" | "access" | "password";
  tokenId: string | null;
  tokenName: string | null;
  tokenRevoked: boolean;
  email: string | null;
  clientName: string;
  clientVersion: string | null;
  protocolVersion: string | null;
  userAgent: string | null;
  firstSeenAt: number;
  lastSeenAt: number;
  sessions: number;
  toolCalls: number;
  lastTool: string | null;
}

// An ingest token or an API key as the token lists show it. `ownerId` and `scopes` are an API key's only.
export interface Token {
  id: string;
  kind: TokenKind;
  name: string;
  hint: string;
  createdBy: string | null;
  ownerId: string | null;
  scopes: string[] | null;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface RetentionRun {
  id: string;
  startedAt: number;
  finishedAt: number | null;
  status: "running" | "succeeded" | "failed";
  retentionDays: number;
  cutoff: string;
  detail: string | null;
}

export interface LoglaneSettings {
  domain: string;
  endpoints: { events: string; otlp: string; otlpGrpc: string | null };
  auth: { providers: AuthProviders; method: AuthMethod | null; user: SessionUser | null };
  // The caller's place in this workspace: what they may do here.
  member: { position: "owner" | "admin" | "member"; scopes: string[] };
  retention: { days: number; configured: boolean; runs: RetentionRun[] };
  maxQueryDays: number;
  lastIngestedAt: number | null;
  counts: { ingestTokens: number; apiKeys: number };
}

export const INGESTION_WINDOWS = ["1d", "7d", "30d", "90d"] as const;
export type IngestionWindow = (typeof INGESTION_WINDOWS)[number];

export interface IngestionPoint {
  time: string;
  requests: number;
  ingested: number;
  dropped: number;
  failed: number;
  invalidToken: number;
  invalidDataset: number;
  rateLimited: number;
}

// A custom range is one dragged on a chart: Unix ms, at least a minute and at most 90 days long.
export type IngestionRange = IngestionWindow | { from: number; to: number };

export interface IngestionStats {
  window: IngestionWindow | "custom";
  grainMs: number;
  totals: Omit<IngestionPoint, "time">;
  series: IngestionPoint[];
  tokens: Array<{ tokenId: string; ingested: number; dropped: number; failed: number; lastSeen: number | null }>;
  datasets: Array<{ dataset: string; ingested: number; lastSeen: number | null }>;
  receptors: Array<{ receptor: string; event: string; message: string; events: number; requests: number }>;
}

export interface ApiError {
  message: string;
  status?: number;
  // Tells two 409s apart: "version_conflict" (reload, then save again) or "name_taken" (choose another name).
  code?: string;
  // What to do about it, when the API says.
  guidance?: string;
}

// The message an API failure carries, or the fallback when it has none.
export function getApiError(fallback: string, error: unknown): ApiError {
  const data = (error as { data?: { message?: unknown } } | null)?.data;
  const status = (error as { statusCode?: number; response?: { status?: number } } | null)?.statusCode ?? (error as { response?: { status?: number } } | null)?.response?.status;
  const message = typeof data?.message === "string" && data.message ? data.message : fallback;
  const { code, guidance } = (data as { data?: { code?: unknown; guidance?: unknown } } | undefined)?.data ?? {};
  return { message, status, code: typeof code === "string" ? code : undefined, guidance: typeof guidance === "string" ? guidance : undefined };
}

// ---------- saved queries and dashboards ----------

import type { ExplorerQuery, TimeRange } from "~/utils/telemetry/query";

// Mirrors the api's widget schema (packages/store/schemas/dashboards.ts).
export const WIDGET_TYPES = ["timeseries", "stacked", "bar", "statistic", "table", "heatmap", "list"] as const;
export type WidgetType = (typeof WIDGET_TYPES)[number];
// The ways to draw a calculation query; `list` is for the other views and follows from the query.
export const CHART_TYPES = ["timeseries", "stacked", "bar", "statistic", "table", "heatmap"] as const satisfies readonly WidgetType[];
export const WIDGET_WIDTHS = [4, 6, 12] as const;
export type WidgetWidth = (typeof WIDGET_WIDTHS)[number];

// A widget carries its own copy of a query; it does not follow the saved query it may have come from.
export interface Widget {
  id: string;
  title: string;
  type: WidgetType;
  width: WidgetWidth;
  query: ExplorerQuery;
}

export interface SavedQuery {
  id: string;
  name: string;
  description: string | null;
  query: ExplorerQuery;
  // User ids: who made it, and who changed it last.
  createdBy: string | null;
  lastEditedBy: string | null;
  createdAt: number;
  updatedAt: number;
  version: number;
}

export interface Dashboard {
  id: string;
  name: string;
  description: string | null;
  widgets: Widget[];
  defaultRange: TimeRange | null;
  // User ids: who made it, and who changed it last.
  createdBy: string | null;
  lastEditedBy: string | null;
  createdAt: number;
  updatedAt: number;
  version: number;
}

// A widget before it is saved has no id yet.
export type WidgetDraft = Omit<Widget, "id"> & { id?: string };
