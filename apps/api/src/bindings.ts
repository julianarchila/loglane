import type { BaseInternalEvent } from "@loglane/internal-events";
import type { DurableAlert } from "@loglane/durable-alerts";
import type { DurableUser } from "@loglane/durable-users";
import type { DurableWorkspace } from "@loglane/durable-workspaces";
import type { ApiKey } from "@loglane/store/api-keys";
import type { PermissionString } from "@loglane/store/permissions";
import type { Workspace, WorkspaceMember } from "@loglane/store/workspaces";
import type { LakeOps } from "./lake-ops";

export type Bindings = {
  /** Core D1: users, sessions, workspaces, members, invites, API keys and ingest tokens. */
  DB: D1Database;
  /** The DO index D1: which workspace holds a public link's token. */
  DO_INDEX: D1Database;
  KV: KVNamespace;
  /** One Durable Object per workspace (hosted by loglane-workspace-objects) and one per person (loglane-user-objects). */
  DurableWorkspace: DurableObjectNamespace<DurableWorkspace>;
  DurableUser: DurableObjectNamespace<DurableUser>;
  // One per alert rule and heartbeat: each owns its schedule and evaluation state.
  DurableAlert: DurableObjectNamespace<DurableAlert>;
  /** Requests per API key, session or IP. Optional: without it nothing is limited. */
  API_RATE_LIMITER?: RateLimit;
  LAKE_OPS?: DurableObjectNamespace<LakeOps>;
  LOGIN_RATE_LIMITER?: RateLimit;
  /** Public share links, per viewer IP and link. Optional: without it share requests are not limited. */
  SHARE_RATE_LIMITER?: RateLimit;
  /** Shared query results (snapshots). Optional: without it sharing results is unavailable. */
  SNAPSHOTS?: R2Bucket;
  /** Source maps of browser bundles, which ingest reads. Optional: without it uploading them is unavailable. */
  SOURCE_MAPS?: R2Bucket;
  /** Prompts and replies of AI spans, which ingest writes. Optional: without it conversations cannot be read. */
  AI_CONTENT?: R2Bucket;
  /** Dynamic Workers for the MCP server's code mode (search, execute, runCode). Optional: without it those tools say so. */
  LOADER?: WorkerLoader;

  /** What POST /api/setup stores, set by a deployment made as code. With them, only people invited can sign up. */
  SETUP_INGEST_TOKEN?: string;
  SETUP_API_KEY?: string;
  SETUP_OWNER_EMAIL?: string;
  SETUP_OWNER_PASSWORD?: string;

  /** The domain loglane is deployed on; ingest lives on events., otel. and otel-grpc. of it. */
  LOGLANE_DOMAIN: string;
  /** Overrides the ingest base URL shown in the UI, for local development. */
  INGEST_URL?: string;
  CLOUDFLARE_ACCOUNT_ID: string;
  LAKE_BUCKET: string;
  TELEMETRY_EVENTS_DATASET: string;
  AI_SPANS_DATASET?: string;
  RECEPTOR_METRICS_DATASET: string;
  RETENTION_DAYS?: string;

  BASIN_SQL_TOKEN: string;
  ANALYTICS_ENGINE_API_TOKEN: string;
  LAKE_CATALOG_TOKEN?: string;

  /** Sign in with GitHub, when both are set: an OAuth app whose callback is <APP_URL>/api/auth/github/callback. */
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  /** Sign in with Google, when both are set: an OAuth client whose redirect URI is <APP_URL>/api/auth/google/callback. */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** The key that encrypts secrets stored in D1 (webhook URLs, share tokens). Without it a key kept in KV is used. */
  LOGLANE_SESSION_SECRET?: string;
  /** The sender of sign-in codes; defaults to noreply@<LOGLANE_DOMAIN>. Its domain must be onboarded to Email Service. */
  AUTH_EMAIL_FROM?: string;
  /** The terms of service and privacy policy the sign-in pages link to, when both are set. */
  TERMS_URL?: string;
  PRIVACY_URL?: string;

  /** Sign-in codes and alert emails, through Cloudflare Email Service. Optional: without it sign-in codes are written
   * to the worker's logs and email destinations are unavailable. */
  EMAIL?: SendEmail;
  /** The sender of alert emails; defaults to alerts@<LOGLANE_DOMAIN>. Its domain must be onboarded to Email Service. */
  ALERTS_EMAIL_FROM?: string;
  /** The UI's base URL, for OAuth callbacks and links in alert notifications; defaults to https://<LOGLANE_DOMAIN>. */
  APP_URL?: string;

  /** loglane-internal-events: every action is an internal event here (see events.ts). loglane-ingest consumes it,
   * writing each to its workspace's loglane-audit dataset. Optional: without it events
   * are dropped. */
  INTERNAL_EVENTS?: Queue<BaseInternalEvent>;
  CF_VERSION_METADATA?: WorkerVersionMetadata;
  /** The commit `loglane deploy` deployed, stamped on every event. */
  LOGLANE_COMMIT?: string;
};

export type SessionUser = { id: string; email: string; name: string | null; avatarUrl: string | null };

// Who is calling. An API key acts as the person who made it, within its workspace and its scopes.
export type Principal = { method: "session"; user: SessionUser } | { method: "api-key"; user: SessionUser; apiKey: ApiKey };

// What the middlewares set: `authenticate` sets principal, user and apiKey;
// `authorize(scopes)` sets the workspace, the caller's membership and the scopes that apply.
export type Variables = {
  requestId: string;
  principal: Principal;
  user: SessionUser;
  apiKey: ApiKey | null;
  workspace: Workspace;
  member: WorkspaceMember;
  scopes: PermissionString[];
};
