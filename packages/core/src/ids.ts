import { randomChars } from "./random";

let lastTimestamp = 0;
let counter = 0;
const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

function randomBase36(length: number): string {
  return randomChars(ALPHABET, length);
}

// A 26-character id whose first 12 hex characters encode the time, so ids sort by creation.
export function sortableId(order: "ascending" | "descending" = "ascending", timestamp?: number): string {
  const now = timestamp ?? Date.now();
  if (now !== lastTimestamp) {
    lastTimestamp = now;
    counter = 0;
  }
  counter++;
  let encoded = BigInt(now) * 0x1000n + BigInt(counter);
  if (order === "descending") encoded = ~encoded;
  let hex = "";
  for (let i = 0; i < 6; i++)
    hex += Number((encoded >> BigInt(40 - 8 * i)) & 0xffn)
      .toString(16)
      .padStart(2, "0");
  return `${hex}${randomBase36(14)}`;
}

export function randomToken(bytes = 32): string {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(raw, (b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------- resource ids ----------
// Every stored resource gets an id `<prefix>_<time hex><random base36>` of a fixed length per type:
// ids sort by creation, say what they point at, and can be validated by shape. The
// registry is the one place a prefix is chosen.

function createSortableId(prefix: string, totalLength: number, order: "ascending" | "descending", timestamp?: number): string {
  const now = timestamp ?? Date.now();
  if (now !== lastTimestamp) {
    lastTimestamp = now;
    counter = 0;
  }
  counter++;
  let encoded = BigInt(now) * 0x1000n + BigInt(counter);
  if (order === "descending") encoded = ~encoded;
  let hex = "";
  for (let i = 0; i < 6; i++)
    hex += Number((encoded >> BigInt(40 - 8 * i)) & 0xffn)
      .toString(16)
      .padStart(2, "0");
  return `${prefix}_${hex}${randomBase36(totalLength - 12)}`;
}

export const resourcePrefixes = {
  telemetry_token: { prefix: "tt_id", category: "telemetry_tokens", len: 64, example: "19b0c4e5a1f2hciswovf778y8r43gby4n332ey4u1oa9tjsnnxrmdncd7oaotb7v" },
  mcp_key: { prefix: "mcpk", category: "mcp_keys", len: 64, example: "19b0c4e5a1f2twz7duqh2vntphgam51681qxfgu5j21uvc31fi4g63kgu8ofbh1k" },
  api_key: { prefix: "key", category: "api_keys", len: 64, example: "19b0c4e5a1f2twz7duqh2vntphgam51681qxfgu5j21uvc31fi4g63kgu8ofbh1k" },
  saved_query: { prefix: "qry", category: "saved_queries", len: 24, example: "19b0c4e5a1f2h8t2efn8csrh" },
  dashboard: { prefix: "dsh", category: "dashboards", len: 24, example: "19b0c4e5a1f2h8t2efn8csrh" },
  widget: { prefix: "wdg", category: "widgets", len: 24, example: "19b0c4e5a1f2h8t2efn8csrh" },
  dashboard_share: { prefix: "shr", category: "dashboard_shares", len: 24, example: "19b0c4e5a1f2h8t2efn8csrh" },
  query_snapshot: { prefix: "snap", category: "query_snapshots", len: 24, example: "19b0c4e5a1f2h8t2efn8csrh" },
  dataset: { prefix: "dst", category: "datasets", len: 24, example: "19b0c4e5a1f2h8t2efn8csrh" },
  dataset_rule: { prefix: "rule", category: "datasets", len: 24, example: "19b0c4e5a1f2h8t2efn8csrh" },
  retention_run: { prefix: "ret", category: "retention_runs", len: 24, example: "19b0c4e5a1f2h8t2efn8csrh" },
  issue: { prefix: "iss", category: "issues", len: 24, example: "38mg3o4ibc92h8t2efn8csrh" },
  alert_rule: { prefix: "alr", category: "alert_rules", len: 24, example: "19b0c4e5a1f2h8t2efn8csrh" },
  incident: { prefix: "inc", category: "incidents", len: 24, example: "19b0c4e5a1f2h8t2efn8csrh" },
  incident_event: { prefix: "ievt", category: "incidents", len: 32, example: "19b0c4e5a1f2d18564pxsvozx979j353" },
  destination: { prefix: "dest", category: "destinations", len: 24, example: "19b0c4e5a1f2h8t2efn8csrh" },
  heartbeat: { prefix: "hb", category: "heartbeats", len: 24, example: "19b0c4e5a1f2h8t2efn8csrh" },
  endpoint: { prefix: "ep", category: "endpoints", len: 24, example: "19b0c4e5a1f2h8t2efn8csrh" },
  marker: { prefix: "mrk", category: "markers", len: 24, example: "19b0c4e5a1f2h8t2efn8csrh" },
  ai_score: { prefix: "scr", category: "ai_scores", len: 24, example: "19b0c4e5a1f2h8t2efn8csrh" },
  mcp_client: { prefix: "mcpc", category: "mcp_clients", len: 24, example: "19b0c4e5a1f2h8t2efn8csrh" },
  workspace: { prefix: "ws", category: "workspaces", len: 32, example: "19b0c4e5a1f2h8t2efn8csrhq2k4m7xz" },
  invite: { prefix: "inv", category: "invites", len: 24, example: "19b0c4e5a1f2h8t2efn8csrh" },
  user: { prefix: "user", category: "users", len: 24, example: "19b0c4e5a1f2h8t2efn8csrh" },
  internal_event: { prefix: "evt", category: "internal_events", len: 32, example: "19b0c4e5a1f2d18564pxsvozx979j353" },
  email_code: { prefix: "code", category: "email_codes", len: 24, example: "19b0c4e5a1f2h8t2efn8csrh" },
} as const;

export type ResourceType = keyof typeof resourcePrefixes;

export function newId(type: ResourceType, timestamp?: number): string {
  const { prefix, len } = resourcePrefixes[type];
  return createSortableId(prefix, len, "ascending", timestamp);
}

export function descendingId(type: ResourceType, timestamp?: number): string {
  const { prefix, len } = resourcePrefixes[type];
  return createSortableId(prefix, len, "descending", timestamp);
}

// No creation time in it: the id is a function of the seed, so the same thing (an error fingerprint, a
// replayed write) always lands on the same row.
export async function deterministicId(type: ResourceType, seed: string): Promise<string> {
  const { prefix, len } = resourcePrefixes[type];
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${type}:${seed}`));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  return `${prefix}_${hex.slice(0, len)}`;
}

// A workspace id anywhere in a path.
export const WORKSPACE_ID_IN_PATH = /ws_[0-9a-z]{32}/;

export function extractWorkspaceId(path: string): string | undefined {
  return path.match(WORKSPACE_ID_IN_PATH)?.[0];
}

export function resourceIdRegex(type: ResourceType): RegExp {
  const { prefix, len } = resourcePrefixes[type];
  return new RegExp(`^${prefix}_[0-9a-z]{${len}}$`);
}

export function exampleId(type: ResourceType): string {
  const { prefix, example } = resourcePrefixes[type];
  return `${prefix}_${example}`;
}
