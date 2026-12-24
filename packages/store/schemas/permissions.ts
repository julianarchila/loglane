// Scopes: `resource:verb` strings. A member holds their position's defaults
// (owner, admin, member); an API key holds a subset of its creator's scopes, chosen when it is made.

export const permissionScopes = {
  WORKSPACES_READ: { resource: "workspaces", scope: "read", description: "View the workspace's name and settings" },
  WORKSPACES_WRITE: { resource: "workspaces", scope: "write", description: "Rename the workspace and change its settings" },
  WORKSPACES_DELETE: { resource: "workspaces", scope: "delete", description: "Delete the workspace and everything in it" },
  WORKSPACE_MEMBERS_READ: { resource: "workspace_members", scope: "read", description: "See members and invites" },
  WORKSPACE_MEMBERS_WRITE: { resource: "workspace_members", scope: "write", description: "Invite people and change positions" },
  WORKSPACE_MEMBERS_DELETE: { resource: "workspace_members", scope: "delete", description: "Remove members and revoke invites" },
  API_KEYS_READ: { resource: "api_keys", scope: "read", description: "See API keys" },
  API_KEYS_WRITE: { resource: "api_keys", scope: "write", description: "Create and rename API keys" },
  API_KEYS_DELETE: { resource: "api_keys", scope: "delete", description: "Revoke API keys" },
  TELEMETRY_TOKENS_READ: { resource: "telemetry_tokens", scope: "read", description: "See ingest tokens" },
  TELEMETRY_TOKENS_WRITE: { resource: "telemetry_tokens", scope: "write", description: "Create and rename ingest tokens" },
  TELEMETRY_TOKENS_DELETE: { resource: "telemetry_tokens", scope: "delete", description: "Revoke ingest tokens" },
  TELEMETRY_READ: { resource: "telemetry", scope: "read", description: "Query events, traces, services and patterns" },
  SAVED_QUERIES_READ: { resource: "saved_queries", scope: "read", description: "See saved queries" },
  SAVED_QUERIES_WRITE: { resource: "saved_queries", scope: "write", description: "Save and edit queries" },
  SAVED_QUERIES_DELETE: { resource: "saved_queries", scope: "delete", description: "Delete saved queries" },
  DASHBOARDS_READ: { resource: "dashboards", scope: "read", description: "See dashboards and their links" },
  DASHBOARDS_WRITE: { resource: "dashboards", scope: "write", description: "Create and edit dashboards and their public links" },
  DASHBOARDS_DELETE: { resource: "dashboards", scope: "delete", description: "Delete dashboards" },
  DATASETS_READ: { resource: "datasets", scope: "read", description: "See datasets and their settings" },
  DATASETS_WRITE: { resource: "datasets", scope: "write", description: "Create datasets and change their settings" },
  DATASETS_DELETE: { resource: "datasets", scope: "delete", description: "Delete datasets" },
  ALERTS_READ: { resource: "alerts", scope: "read", description: "See alert rules, destinations, heartbeats, endpoints and incidents" },
  ALERTS_WRITE: { resource: "alerts", scope: "write", description: "Create and edit alerts, and acknowledge and resolve incidents" },
  ALERTS_DELETE: { resource: "alerts", scope: "delete", description: "Delete alert rules, destinations, heartbeats and endpoints" },
  ISSUES_READ: { resource: "issues", scope: "read", description: "See issues" },
  ISSUES_WRITE: { resource: "issues", scope: "write", description: "Resolve, ignore and reopen issues" },
  SNAPSHOTS_READ: { resource: "snapshots", scope: "read", description: "See snapshots" },
  SNAPSHOTS_WRITE: { resource: "snapshots", scope: "write", description: "Take and edit snapshots" },
  SNAPSHOTS_DELETE: { resource: "snapshots", scope: "delete", description: "Revoke snapshots" },
  MARKERS_READ: { resource: "markers", scope: "read", description: "See deploy markers" },
  MARKERS_WRITE: { resource: "markers", scope: "write", description: "Record and edit deploy markers" },
  MARKERS_DELETE: { resource: "markers", scope: "delete", description: "Delete deploy markers" },
  AI_SCORES_WRITE: { resource: "ai_scores", scope: "write", description: "Score AI conversations and traces" },
  AI_SCORES_DELETE: { resource: "ai_scores", scope: "delete", description: "Delete scores" },
  SOURCE_MAPS_WRITE: { resource: "source_maps", scope: "write", description: "Upload source maps" },
  MCP_CLIENTS_READ: { resource: "mcp_clients", scope: "read", description: "See the agents that connected over MCP" },
} as const;

type PermissionScopes = typeof permissionScopes;
export type PermissionScopeKey = keyof PermissionScopes;
export type PermissionString = { [K in PermissionScopeKey]: `${PermissionScopes[K]["resource"]}:${PermissionScopes[K]["scope"]}` }[PermissionScopeKey];

export const PermissionScopes = Object.fromEntries(Object.entries(permissionScopes).map(([key, value]) => [key, `${value.resource}:${value.scope}`])) as {
  [K in PermissionScopeKey]: `${PermissionScopes[K]["resource"]}:${PermissionScopes[K]["scope"]}`;
};

export const ALL_PERMISSIONS = Object.values(PermissionScopes) as PermissionString[];

export function isPermissionString(value: string): value is PermissionString {
  return (ALL_PERMISSIONS as string[]).includes(value);
}

export function grantsPermission(held: readonly string[], permission: PermissionString): boolean {
  return held.includes(permission);
}

const ownerOnlyPermissions: readonly PermissionString[] = [PermissionScopes.WORKSPACES_DELETE];

const adminOnlyPermissions: readonly PermissionString[] = [
  PermissionScopes.WORKSPACES_WRITE,
  PermissionScopes.WORKSPACE_MEMBERS_WRITE,
  PermissionScopes.WORKSPACE_MEMBERS_DELETE,
  PermissionScopes.DATASETS_DELETE,
];

export const workspacePositions = ["owner", "admin", "member"] as const;
export type WorkspacePosition = (typeof workspacePositions)[number];

export function isAtLeastPosition(position: WorkspacePosition, required: WorkspacePosition): boolean {
  const hierarchy: WorkspacePosition[] = ["member", "admin", "owner"];
  return hierarchy.indexOf(position) >= hierarchy.indexOf(required);
}

export function getDefaultPermissionScopes(position: WorkspacePosition): PermissionString[] {
  switch (position) {
    case "owner":
      return [...ALL_PERMISSIONS];
    case "admin":
      return ALL_PERMISSIONS.filter((p) => !ownerOnlyPermissions.includes(p));
    case "member":
      return ALL_PERMISSIONS.filter((p) => !ownerOnlyPermissions.includes(p) && !adminOnlyPermissions.includes(p));
    default:
      return [];
  }
}

// Whether these scopes can change nothing: no write or delete among them. Holding none counts as read-only.
export function isReadOnlyScopes(held: readonly string[]): boolean {
  return held.every((scope) => scope.endsWith(":read"));
}

export function getReadPermissionScopes(): PermissionString[] {
  return ALL_PERMISSIONS.filter((p) => p.endsWith(":read"));
}
