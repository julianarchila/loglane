// Workspaces, as the web app reads them from the tenancy API (apps/api/src/routes/workspaces.ts), and the
// helpers that put a workspace's slug at the front of every app URL (/<slug>/explore).

export type WorkspacePosition = "owner" | "admin" | "member";

export interface Workspace {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  domain: string | null;
  autoJoinEnabled: boolean;
  ownerId: string;
  createdBy: string;
  lastEditedBy: string;
  createdAt: number;
  updatedAt: number;
  // When the icon last changed; null without one (the app shows the initial).
  iconUpdatedAt: number | null;
}

// The icon's URL, versioned so a new icon is fetched at once; null when the workspace has none.
export function workspaceIconUrl(workspace: Pick<Workspace, "id" | "iconUpdatedAt">): string | null {
  return workspace.iconUpdatedAt ? `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/icon?v=${workspace.iconUpdatedAt}` : null;
}

// A workspace as one of its members sees it: with their position in it.
export interface Membership extends Workspace {
  position: WorkspacePosition;
}

export interface Member {
  userId: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
  position: WorkspacePosition;
  scopes: string[];
  invitedBy: string | null;
  lastActiveAt: number | null;
  createdAt: number;
}

export interface Invite {
  id: string;
  email: string;
  position: WorkspacePosition;
  status: string;
  createdBy: string;
  lastEditedBy: string;
  expiresAt: number;
  createdAt: number;
}

export interface InvitePreview {
  email: string;
  workspace: { name: string; slug: string };
  inviter: string | null;
}

export interface ApiKey {
  id: string;
  name: string;
  hint: string;
  workspaceId: string;
  ownerId: string;
  scopes: string[];
  createdBy: string;
  lastEditedBy: string;
  lastActiveAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface TelemetryToken {
  id: string;
  name: string;
  hint: string;
  workspaceId: string;
  createdBy: string;
  lastEditedBy: string;
  lastUsedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

// Where a sign-in sends someone: their last workspace, one they just joined or the one made for them.
export type LandingKind = "existing" | "joined" | "created" | "verify_email" | "none";
export interface Landing {
  kind: LandingKind;
  workspaceId?: string;
  workspaceSlug?: string;
}

export const POSITION_LABELS: Record<WorkspacePosition, string> = { owner: "Owner", admin: "Admin", member: "Member" };

// The scopes a member or an API key can hold, as packages/store/schemas/permissions.ts lists them, grouped
// by what they open so a key's scopes can be picked per resource.
export const SCOPE_GROUPS: Array<{ resource: string; label: string; scopes: Array<{ scope: string; label: string }> }> = [
  { resource: "telemetry", label: "Telemetry", scopes: [{ scope: "telemetry:read", label: "Query" }] },
  { resource: "saved_queries", label: "Saved queries", scopes: crud("saved_queries") },
  { resource: "dashboards", label: "Dashboards", scopes: crud("dashboards") },
  { resource: "datasets", label: "Datasets", scopes: crud("datasets") },
  { resource: "alerts", label: "Alerts", scopes: crud("alerts") },
  {
    resource: "issues",
    label: "Issues",
    scopes: [
      { scope: "issues:read", label: "Read" },
      { scope: "issues:write", label: "Write" },
    ],
  },
  { resource: "snapshots", label: "Snapshots", scopes: crud("snapshots") },
  { resource: "markers", label: "Markers", scopes: crud("markers") },
  {
    resource: "ai_scores",
    label: "AI scores",
    scopes: [
      { scope: "ai_scores:write", label: "Write" },
      { scope: "ai_scores:delete", label: "Delete" },
    ],
  },
  { resource: "source_maps", label: "Source maps", scopes: [{ scope: "source_maps:write", label: "Upload" }] },
  { resource: "telemetry_tokens", label: "Ingest tokens", scopes: crud("telemetry_tokens") },
  { resource: "api_keys", label: "API keys", scopes: crud("api_keys") },
  { resource: "workspace_members", label: "Members", scopes: crud("workspace_members") },
  { resource: "workspaces", label: "Workspace", scopes: crud("workspaces") },
  { resource: "mcp_clients", label: "MCP clients", scopes: [{ scope: "mcp_clients:read", label: "Read" }] },
];

// Every read scope: what a read-only API key holds. Members of every position hold all of them.
export const READ_SCOPES: string[] = SCOPE_GROUPS.flatMap((group) => group.scopes.map((entry) => entry.scope)).filter((scope) => scope.endsWith(":read"));

function crud(resource: string) {
  return [
    { scope: `${resource}:read`, label: "Read" },
    { scope: `${resource}:write`, label: "Write" },
    { scope: `${resource}:delete`, label: "Delete" },
  ];
}

// The words the app routes itself at the root, which a slug can never be (packages/core/src/slugify.ts).
const RESERVED_SLUGS = new Set([
  "404",
  "account",
  "accounts",
  "admin",
  "alert",
  "alerts",
  "api",
  "api-key",
  "api-keys",
  "auth",
  "cli",
  "config",
  "console",
  "create",
  "dashboard",
  "dashboards",
  "datasets",
  "error",
  "errors",
  "event",
  "events",
  "explore",
  "forgot-password",
  "global",
  "heartbeat",
  "heartbeats",
  "home",
  "invite",
  "invites",
  "issues",
  "join",
  "login",
  "logout",
  "markers",
  "mcp",
  "new",
  "oauth",
  "onboarding",
  "public",
  "queries",
  "random",
  "request",
  "requests",
  "reset-password",
  "services",
  "settings",
  "share",
  "signup",
  "snapshot",
  "snapshots",
  "team",
  "undefined",
  "usage",
  "users",
  "verify-email",
  "workspace",
  "workspaces",
]);

const SLUG_SHAPE = /^[a-z0-9_]+(?:-[a-z0-9_]+)*$/;

export function slugProblem(slug: string): string | null {
  if (slug.length < 3) return "At least 3 characters.";
  if (slug.length > 64) return "At most 64 characters.";
  if (!SLUG_SHAPE.test(slug)) return "Lowercase letters, digits, - and _ only.";
  if (RESERVED_SLUGS.has(slug)) return "Loglane uses this word. Choose another.";
  return null;
}

// The slug a name suggests, as the API's slugify makes it, without the random suffix it adds to short or
// reserved names: the person sees the slug and can change it.
export function slugFromName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_\s-]/g, "")
    .trim()
    .replace(/[\s-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

// The sections of a workspace: the first path segment after the slug. Unprefixed links to these (from before
// workspaces, or from an email) are sent to the current workspace.
export const WORKSPACE_SECTIONS = ["explore", "services", "issues", "alerts", "dashboards", "markers", "queries", "settings", "onboarding"] as const;

// Puts the workspace's slug in front of an app path: "/explore?q=…" → "/acme/explore?q=…", and a route
// location's `path` likewise. Anything that is not a path on this site (a full URL, a location without a
// path, nothing) is returned as is.
export function workspacePath<T>(slug: string, to: T): T {
  const prefix = `/${encodeURIComponent(slug)}`;
  const join = (path: string) => (path === "/" || path === "" ? prefix : `${prefix}${path}`);
  if (typeof to === "string") return (to.startsWith("/") && !to.startsWith("//") ? join(to) : to) as T;
  if (to && typeof to === "object" && "path" in to && typeof to.path === "string" && to.path.startsWith("/")) return { ...to, path: join(to.path) } as T;
  return to;
}

// The path inside the workspace: "/acme/settings/tokens" → "/settings/tokens".
export function pathInWorkspace(path: string): string {
  const rest = path.replace(/^\/[^/?#]+/, "");
  return rest === "" ? "/" : rest;
}

// Where a finished sign-in goes: the page that asked for it, else the workspace the API landed them in.
// A path in this app, or "/". Parsed as the browser would, which drops tabs and reads "\\" as "/", so
// "/<tab>/evil.com" is another host and not a path.
export function localPath(value: string): string {
  if (!value.startsWith("/")) return "/";
  const base = "https://app.invalid";
  try {
    const url = new URL(value, base);
    return url.origin === base && !url.pathname.startsWith("//") ? `${url.pathname}${url.search}${url.hash}` : "/";
  } catch {
    return "/";
  }
}

export function landingPath(landing: Landing | undefined, redirect: string | null): string {
  if (redirect && redirect !== "/") return redirect;
  if (landing?.workspaceSlug) return `/${landing.workspaceSlug}`;
  return "/";
}
