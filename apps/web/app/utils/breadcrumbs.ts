import { ActivityIcon, BookmarkIcon, BugIcon, ChartLineIcon, PinIcon, RadarIcon, BotIcon, SirenIcon, LayoutDashboardIcon, NetworkIcon, ServerIcon, SettingsIcon } from "./icons";

// The trail the app's breadcrumb bar shows, worked out from the route path:
// every ancestor is a link, the page itself is plain text. A page names a record (a rule, a dashboard, a
// service) once it has loaded it, through useBreadcrumbLabel; until then the crumb reads as a fallback.

export type Crumb = { label: string; to?: string; icon?: string };

type Section = { label: string; icon?: string; to: string };

// The sections of the sidebar, keyed by their first path segment. Traces belong to Explorer.
const SECTIONS: Record<string, Section> = {
  explore: { label: "Explorer", icon: ChartLineIcon, to: "/explore" },
  traces: { label: "Explorer", icon: ChartLineIcon, to: "/explore" },
  services: { label: "Services", icon: ServerIcon, to: "/services" },
  "service-map": { label: "Service map", icon: NetworkIcon, to: "/service-map" },
  metrics: { label: "Metrics", icon: ActivityIcon, to: "/metrics" },
  agents: { label: "Agents", icon: BotIcon, to: "/agents" },
  issues: { label: "Issues", icon: BugIcon, to: "/issues" },
  alerts: { label: "Incidents", icon: SirenIcon, to: "/alerts" },
  status: { label: "Status", icon: RadarIcon, to: "/status" },
  dashboards: { label: "Dashboards", icon: LayoutDashboardIcon, to: "/dashboards" },
  markers: { label: "Markers", icon: PinIcon, to: "/markers" },
  queries: { label: "Queries", icon: BookmarkIcon, to: "/queries" },
  "mcp-server": { label: "MCP", icon: "i-lucide-plug", to: "/mcp-server" },
  settings: { label: "Settings", icon: SettingsIcon, to: "/settings" },
  chart: { label: "Chart", icon: ChartLineIcon, to: "/chart" },
};

// Path segments that have no page of their own and add no crumb: an incident's list is the Incidents section.
const SKIPPED = new Set(["/alerts/incidents"]);

// Pages that show one item without an id in the path (a shared chart, decoded from its link): the section
// crumb is plain text with no list behind it, and the item's name follows it, with this fallback until the
// page names it.
const NAMED_PAGES: Record<string, string> = { "/chart": "Shared chart" };

// Fixed sub-pages, keyed by their path. Anything else under a section is a record.
const PAGES: Record<string, string> = {
  "/agents/conversations": "Conversations",
  "/agents/agents": "Agents",
  "/agents/models": "Models",
  "/agents/tools": "Tools",
  "/agents/users": "Users",
  "/agents/scores": "Scores",
  "/settings/workspace": "Workspace",
  "/settings/members": "Members",
  "/settings/datasets": "Datasets",
  "/settings/tokens": "Ingest tokens",
  "/settings/api-keys": "API keys",
  "/settings/health": "Health",
  "/settings/alert-rules": "Alert rules",
  "/settings/heartbeats": "Heartbeats",
  "/settings/destinations": "Destinations",
  "/settings/snapshots": "Snapshots",
  "/settings/model-prices": "Model prices",
};

// What a record's crumb reads before its page names it.
const RECORD_FALLBACKS: Record<string, string> = {
  "/traces": "Trace",
  "/agents/conversations": "Conversation",
  "/issues": "Issue",
  "/settings/alert-rules": "Rule",
  "/alerts/incidents": "Incident",
  "/dashboards": "Dashboard",
  "/markers": "Marker",
  "/settings/datasets": "Dataset",
};

const titleCase = (segment: string) =>
  segment
    .split("-")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

// A record id that is not readable as a name (a trace id, a ulid) is shortened, as the app shows ids elsewhere.
function recordFallback(parent: string, segment: string): string {
  const decoded = safeDecode(segment);
  if (parent === "/traces") return `Trace ${decoded.slice(0, 8)}`;
  if (parent === "/services") return decoded;
  if (parent === "/settings/datasets") return decoded;
  if (segment === "new") return `New ${(RECORD_FALLBACKS[parent] ?? "item").toLowerCase()}`;
  return RECORD_FALLBACKS[parent] ?? titleCase(decoded);
}

// `labels` holds what pages named themselves, keyed by their path; the last one wins over the fallback.
export function breadcrumbTrail(path: string, labels: Readonly<Record<string, string | undefined>> = {}): Crumb[] {
  const clean = path.split(/[?#]/)[0]?.replace(/\/+$/, "") ?? "";
  const segments = clean.split("/").filter(Boolean);
  const first = segments[0];
  if (!first) return [];
  const section = SECTIONS[first];
  const crumbs: Crumb[] = [section ? { label: section.label, icon: section.icon, to: section.to } : { label: titleCase(first), to: `/${first}` }];
  // Traces have no list of their own, so the section crumb (Explorer) is the parent and the id comes next.
  let parent = first === "traces" ? "/traces" : `/${first}`;
  for (let index = 1; index < segments.length; index++) {
    const segment = segments[index] ?? "";
    const here = `/${segments.slice(0, index + 1).join("/")}`;
    if (SKIPPED.has(here)) {
      parent = here;
      continue;
    }
    const page = PAGES[here];
    if (page) crumbs.push({ label: page, to: here });
    else crumbs.push({ label: labels[here] || recordFallback(parent, segment), to: here });
    parent = here;
  }
  const named = NAMED_PAGES[clean];
  if (named && segments.length === 1) {
    const sectionCrumb = crumbs[0];
    if (sectionCrumb) sectionCrumb.to = undefined;
    return [...crumbs, { label: labels[clean] || named }];
  }
  const own = labels[clean];
  const last = crumbs[crumbs.length - 1];
  if (last) {
    // The page itself is never a link, and a page that names itself (the section root included) says so.
    if (own) last.label = own;
    last.to = undefined;
  }
  return crumbs;
}

// Where the first crumb leads when it is the page itself: the section's root, so clicking it starts the section
// over (Explorer clears its query, Metrics closes the open metric). A page with no list behind it (a shared
// chart) has no root to go back to.
export function sectionRoot(path: string): string | undefined {
  const clean = path.split(/[?#]/)[0]?.replace(/\/+$/, "") ?? "";
  if (NAMED_PAGES[clean]) return undefined;
  const first = clean.split("/").filter(Boolean)[0];
  return first ? (SECTIONS[first]?.to ?? `/${first}`) : undefined;
}
