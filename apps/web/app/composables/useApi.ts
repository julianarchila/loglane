import type {
  KeyItem,
  KeysRequest,
  OutliersRequest,
  OutliersResult,
  PatternTokensRequest,
  PatternTokensResult,
  QueryRequest,
  QueryResult,
  ValueItem,
  ValuesRequest,
} from "@loglane/telemetry/query";
import type { Dashboard, IngestionRange, IngestionStats, LoglaneSettings, McpClient, SavedQuery, Session, WidgetDraft } from "~/utils/api-types";
import type { ApiKey, Invite, InvitePreview, Landing, Member, Membership, TelemetryToken } from "~/utils/workspaces";
import type { ExplorerQuery, TimeRange } from "~/utils/telemetry/query";
import type { SqlResult } from "~/utils/telemetry/sql";
import { version as APP_VERSION } from "../../package.json";

type FetchOptions = { method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; body?: unknown; query?: Record<string, string>; headers?: Record<string, string> };

// Every API call is same-origin: the web worker forwards /api/* to the api worker, and the session is an
// HttpOnly cookie the browser sends by itself. A 401 sends the person to /login.
// Tells the api the request is the app's, so the internal events it emits say so (origin "web").
export const CLIENT_HEADERS = { "x-loglane-client": "web", "x-loglane-client-version": APP_VERSION } as const;

export async function apiFetch<T>(path: string, options: FetchOptions = {}): Promise<T> {
  try {
    return (await $fetch(path as string, {
      method: options.method ?? "GET",
      body: options.body as Record<string, unknown> | undefined,
      query: options.query,
      headers: { ...CLIENT_HEADERS, ...options.headers },
      credentials: "same-origin",
    })) as T;
  } catch (error) {
    const status = (error as { response?: { status?: number } }).response?.status ?? (error as { statusCode?: number }).statusCode;
    if (status === 401 && import.meta.client) void redirectToLogin();
    throw error;
  }
}

async function redirectToLogin() {
  const route = useRoute();
  if (route.path === "/login") return;
  useState<Session | null>("loglane-session").value = null;
  await navigateTo({ path: "/login", query: { redirect: route.fullPath } });
}

// The sign-in routes answer 401 for a wrong password: they must not send the page to /login like apiFetch does.
const authPost = <T>(path: string, body: Record<string, unknown>): Promise<T> =>
  $fetch(path, { method: "POST", body, headers: CLIENT_HEADERS, credentials: "same-origin" }) as Promise<T>;

// Every workspace route names the workspace right after the resource: /api/v1/<resource>/<workspaceId>/…
// The open workspace (useWorkspace) is read when the call is made, so a composable made once in a page's
// setup always calls the workspace the page is in.
export function useWorkspaceUrl() {
  const current = useState<Membership | null>("workspace-current", () => null);
  return (resource: string, rest = ""): string => {
    const id = current.value?.id;
    if (!id) throw new Error("No workspace is open.");
    return `/api/v1/${resource}/${encodeURIComponent(id)}${rest}`;
  };
}

const enc = encodeURIComponent;

export function useApi() {
  const ws = useWorkspaceUrl();
  return {
    telemetry: {
      query: (body: QueryRequest) => apiFetch<QueryResult>(ws("telemetry", "/query"), { method: "POST", body }),
      sql: (body: { query: string; timeframe: { from: number; to: number } }) => apiFetch<SqlResult>(ws("telemetry", "/sql"), { method: "POST", body }),
      keys: (body: KeysRequest) => apiFetch<KeyItem[]>(ws("telemetry", "/keys"), { method: "POST", body }),
      values: (body: ValuesRequest) => apiFetch<ValueItem[]>(ws("telemetry", "/values"), { method: "POST", body }),
      outliers: (body: OutliersRequest) => apiFetch<OutliersResult>(ws("telemetry", "/outliers"), { method: "POST", body }),
      patternTokens: (body: PatternTokensRequest) => apiFetch<PatternTokensResult>(ws("telemetry", "/patterns/tokens"), { method: "POST", body }),
    },
    telemetryTokens: {
      list: () => apiFetch<{ tokens: TelemetryToken[] }>(ws("telemetry-tokens")).then((response) => response.tokens),
      create: (name: string) => apiFetch<{ token: TelemetryToken; secret: string }>(ws("telemetry-tokens"), { method: "POST", body: { name } }),
      rename: (id: string, name: string) => apiFetch<TelemetryToken>(ws("telemetry-tokens", `/${enc(id)}`), { method: "PATCH", body: { name } }),
      revoke: (id: string) => apiFetch<{ ok: true }>(ws("telemetry-tokens", `/${enc(id)}`), { method: "DELETE" }),
    },
    apiKeys: {
      list: () => apiFetch<{ apiKeys: ApiKey[] }>(ws("api-keys")).then((response) => response.apiKeys),
      create: (body: { name: string; scopes?: string[] }) => apiFetch<{ apiKey: ApiKey; secret: string }>(ws("api-keys"), { method: "POST", body }),
      rename: (id: string, name: string) => apiFetch<ApiKey>(ws("api-keys", `/${enc(id)}`), { method: "PATCH", body: { name } }),
      revoke: (id: string) => apiFetch<{ ok: true }>(ws("api-keys", `/${enc(id)}`), { method: "DELETE" }),
    },
    queries: {
      list: () => apiFetch<{ queries: SavedQuery[] }>(ws("queries")).then((response) => response.queries),
      get: (id: string) => apiFetch<SavedQuery>(ws("queries", `/${enc(id)}`)),
      create: (body: { name: string; description?: string | null; query: ExplorerQuery }) => apiFetch<SavedQuery>(ws("queries"), { method: "POST", body }),
      update: (id: string, body: { version: number; name?: string; description?: string | null; query?: ExplorerQuery }) =>
        apiFetch<SavedQuery>(ws("queries", `/${enc(id)}`), { method: "PATCH", body }),
      remove: (id: string) => apiFetch<{ ok: true }>(ws("queries", `/${enc(id)}`), { method: "DELETE" }),
    },
    dashboards: {
      list: () => apiFetch<{ dashboards: Dashboard[] }>(ws("dashboards")).then((response) => response.dashboards),
      get: (id: string) => apiFetch<Dashboard>(ws("dashboards", `/${enc(id)}`)),
      create: (body: { name: string; description?: string | null; widgets?: WidgetDraft[]; defaultRange?: TimeRange | null }) =>
        apiFetch<Dashboard>(ws("dashboards"), { method: "POST", body }),
      update: (id: string, body: { version: number; name?: string; description?: string | null; widgets?: WidgetDraft[]; defaultRange?: TimeRange | null }) =>
        apiFetch<Dashboard>(ws("dashboards", `/${enc(id)}`), { method: "PATCH", body }),
      remove: (id: string) => apiFetch<{ ok: true }>(ws("dashboards", `/${enc(id)}`), { method: "DELETE" }),
    },
    settings: () => apiFetch<LoglaneSettings>(ws("settings")),
    ingestion: (range: IngestionRange) =>
      apiFetch<IngestionStats>(ws("ingestion"), { query: typeof range === "string" ? { window: range } : { from: String(range.from), to: String(range.to) } }),
    mcpClients: () => apiFetch<{ clients: McpClient[] }>(ws("mcp/clients")).then((response) => response.clients),
    auth: {
      session: () => $fetch<Session>("/api/auth/session", { credentials: "same-origin" }),
      login: (body: { email: string; password: string }) => authPost<{ authenticated: true; landing?: Landing }>("/api/auth/login", body),
      signup: (body: { email: string; password: string }) => authPost<{ authenticated?: true; verify?: true; email?: string; landing?: Landing }>("/api/auth/signup", body),
      verifyEmail: (body: { email: string; code: string }) => authPost<{ authenticated: true; landing?: Landing }>("/api/auth/verify-email", body),
      resendCode: (email: string) => authPost<{ sent: true }>("/api/auth/resend-code", { email }),
      forgotPassword: (email: string) => authPost<{ sent: true }>("/api/auth/forgot-password", { email }),
      resetPassword: (body: { email: string; code: string; password: string }) => authPost<{ authenticated: true; landing?: Landing }>("/api/auth/reset-password", body),
      landing: () => authPost<Landing>("/api/auth/landing", {}),
      invite: (token: string) => $fetch<InvitePreview>(`/api/auth/invites/${enc(token)}`, { credentials: "same-origin" }),
      logout: () => $fetch<{ authenticated: boolean }>("/api/auth/logout", { method: "POST", credentials: "same-origin" }),
    },
  };
}

// The tenancy routes: workspaces, members, invites. Workspace ids are explicit here, since these calls also
// run where no workspace is open (the switcher, /new, the CLI approval page).
export function useWorkspacesApi() {
  return {
    list: () => apiFetch<{ workspaces: Membership[] }>("/api/v1/workspaces").then((response) => response.workspaces),
    bySlug: (slug: string) => apiFetch<Membership>(`/api/v1/workspaces/by-slug/${enc(slug)}`),
    create: (body: { name: string; slug?: string; description?: string | null }) =>
      apiFetch<Membership>("/api/v1/workspaces", { method: "POST", body: { ...body, createApiKey: false } }),
    update: (id: string, body: { name?: string; slug?: string; description?: string | null; domain?: string | null; autoJoinEnabled?: boolean }) =>
      apiFetch<Membership>(`/api/v1/workspaces/${enc(id)}`, { method: "PATCH", body }),
    remove: (id: string) => apiFetch<{ ok: true }>(`/api/v1/workspaces/${enc(id)}`, { method: "DELETE" }),
    visit: (id: string) => apiFetch<{ ok: true }>(`/api/v1/workspaces/${enc(id)}/visit`, { method: "POST" }),
    setIcon: (id: string, file: Blob) => apiFetch<Membership>(`/api/v1/workspaces/${enc(id)}/icon`, { method: "PUT", body: file, headers: { "content-type": file.type } }),
    removeIcon: (id: string) => apiFetch<Membership>(`/api/v1/workspaces/${enc(id)}/icon`, { method: "DELETE" }),
    settings: (id: string) => apiFetch<LoglaneSettings>(`/api/v1/settings/${enc(id)}`),
    members: {
      list: (id: string) => apiFetch<{ members: Member[] }>(`/api/v1/members/${enc(id)}`).then((response) => response.members),
      setPosition: (id: string, userId: string, position: "admin" | "member") =>
        apiFetch<{ ok: true }>(`/api/v1/members/${enc(id)}/${enc(userId)}`, { method: "PATCH", body: { position } }),
      remove: (id: string, userId: string) => apiFetch<{ ok: true }>(`/api/v1/members/${enc(id)}/${enc(userId)}`, { method: "DELETE" }),
    },
    invites: {
      list: (id: string) => apiFetch<{ invites: Invite[] }>(`/api/v1/invites/${enc(id)}`).then((response) => response.invites),
      create: (id: string, body: { email: string; position: "admin" | "member" }) =>
        apiFetch<{ invite: Invite; url: string; emailed: boolean }>(`/api/v1/invites/${enc(id)}`, { method: "POST", body }),
      revoke: (id: string, inviteId: string) => apiFetch<{ ok: true }>(`/api/v1/invites/${enc(id)}/${enc(inviteId)}`, { method: "DELETE" }),
      accept: (token: string) => apiFetch<Membership>("/api/v1/invites/accept", { method: "POST", body: { token } }),
    },
  };
}
