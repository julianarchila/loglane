import type { BaseInternalEvent } from "@loglane/internal-events";
import type { AnalyticsRecord } from "@loglane/internal-events/analytics-record";
import type { Pipeline } from "cloudflare:pipelines";
import type { DurableAlertEnv } from "@loglane/durable-alerts/stub";
import type { DurableWorkspaceEnv } from "@loglane/durable-workspaces/stub";

export interface IngestBindings {
  DB: D1Database;
  KV: KVNamespace;
  /** The DO index D1: maps a heartbeat token to its workspace. */
  DO_INDEX: D1Database;
  /** One Durable Object per workspace (hosted by loglane-workspace-objects): dataset settings, issues, heartbeats. */
  DurableWorkspace: DurableWorkspaceEnv["DurableWorkspace"];
  // Heartbeat pings go to the heartbeat's own object.
  DurableAlert: DurableAlertEnv["DurableAlert"];
  /** Source maps of browser bundles, stored by the api. Optional: without it minified stack traces stay minified. */
  SOURCE_MAPS?: R2Bucket;
  /** The prompts and replies of AI spans, which the api reads. Optional: without it only their start is kept, on the event. */
  AI_CONTENT?: R2Bucket;
  TELEMETRY_PIPELINE: Pipeline;
  TELEMETRY_EVENTS?: AnalyticsEngineDataset;
  /** One point per AI span, with its tokens and cost. */
  AI_SPANS?: AnalyticsEngineDataset;
  RECEPTOR_METRICS?: AnalyticsEngineDataset;
  TOKEN_RATE_LIMITER?: RateLimit;
  CF_VERSION_METADATA?: WorkerVersionMetadata;
  LOGLANE_DOMAIN?: string;
  /** loglane-internal-events: this worker produces to it (datasets made, issues detected) and consumes it, writing
   * each event to its workspace's loglane-audit dataset. */
  INTERNAL_EVENTS?: Queue<BaseInternalEvent>;
  LOGLANE_COMMIT?: string;
  /** Loglane Cloud only: Polylane's worker on the same account, which takes a reduced copy of each internal event. */
  POLYLANE_EVENTS?: { record(records: AnalyticsRecord[]): Promise<void> };
}
