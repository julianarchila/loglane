import { alertScheduleProblem } from "@loglane/core/alert-schedule";
import type { ConditionCombination } from "@loglane/core/endpoint-conditions";
import type { ExplorerQuery } from "~/utils/telemetry/query";
import type { StatusMeta } from "~/utils/status-text";
import { STATUS_TONE } from "~/utils/status-text";
import { formatTimestamp } from "~/utils/telemetry/results";

// The shapes of the alerts API (apps/api/src/routes/alerts.ts), as the web app reads them, and the small
// pure helpers the alerts pages share.

export const ALERT_SEVERITIES = ["warning", "critical"] as const;
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number];
export const ALERT_COMPARATORS = ["gt", "gte", "lt", "lte", "eq", "neq"] as const;
export type AlertComparator = (typeof ALERT_COMPARATORS)[number];
export const NO_DATA_MODES = ["skip", "zero", "alert"] as const;
export type NoDataMode = (typeof NO_DATA_MODES)[number];
export const DESTINATION_TYPES = ["webhook", "slack", "discord", "email"] as const;
export type DestinationType = (typeof DESTINATION_TYPES)[number];
export type RuleStatus = "ok" | "firing" | "no_data" | "pending" | "disabled" | "error";
export type EvaluationStatus = "breached" | "healthy" | "skipped";
export type HeartbeatStatus = "pending" | "up" | "down";
export type IncidentStatus = "open" | "resolved";
export type IncidentSource = "rule" | "heartbeat" | "endpoint";

export interface RuleGroupState {
  groupKey: string;
  groupLabel: string | null;
  lastStatus: EvaluationStatus | null;
  lastValue: number | null;
  consecutiveBreaches: number;
  consecutiveHealthy: number;
  lastEvaluatedAt: number | null;
}

export interface AlertRule {
  id: string;
  name: string;
  enabled: boolean;
  /** When it was disabled (epoch ms); null while it is enabled. */
  disabledAt: number | null;
  severity: AlertSeverity;
  query: ExplorerQuery;
  comparator: AlertComparator;
  threshold: number;
  windowMinutes: number;
  evaluationIntervalMinutes: number;
  consecutiveBreaches: number;
  consecutiveHealthy: number;
  noData: NoDataMode;
  renotifyMinutes: number;
  destinationIds: string[];
  lastEvaluatedAt: number | null;
  lastError: string | null;
  createdBy: string | null;
  lastEditedBy?: string | null;
  createdAt: number;
  updatedAt: number;
  version: number;
  status: RuleStatus;
  openIncidents: number;
  groups: RuleGroupState[];
}

export type RuleDraft = Pick<
  AlertRule,
  | "name"
  | "enabled"
  | "severity"
  | "query"
  | "comparator"
  | "threshold"
  | "windowMinutes"
  | "evaluationIntervalMinutes"
  | "consecutiveBreaches"
  | "consecutiveHealthy"
  | "noData"
  | "renotifyMinutes"
  | "destinationIds"
>;

export interface AlertPreview {
  from: number;
  to: number;
  calculation: string;
  truncated: boolean;
  groups: Array<{ groupKey: string; groupLabel: string | null; value: number | null; status: EvaluationStatus; reason: string }>;
}

export interface Incident {
  id: string;
  sourceKind: IncidentSource;
  sourceId: string;
  ruleId: string | null;
  heartbeatId: string | null;
  title: string;
  groupKey: string;
  groupLabel: string | null;
  status: IncidentStatus;
  severity: AlertSeverity;
  openedAt: number;
  resolvedAt: number | null;
  resolvedBy: string | null;
  lastNotifiedAt: number | null;
  acknowledgedAt: number | null;
  acknowledgedBy: string | null;
  lastValue: number | null;
  threshold: number | null;
}

export interface IncidentEvent {
  id: string;
  incidentId: string;
  kind: "opened" | "notified" | "acknowledged" | "resolved" | "renotified";
  at: number;
  actor: string | null;
  destinationId: string | null;
  ok: boolean | null;
  detail: string | null;
}

export interface Destination {
  id: string;
  name: string;
  type: DestinationType;
  enabled: boolean;
  /** When it was disabled (epoch ms); null while it is enabled. */
  disabledAt: number | null;
  config: { to?: string[]; urlHost?: string };
  lastDeliveryAt: number | null;
  lastDeliveryError: string | null;
  createdBy: string | null;
  lastEditedBy?: string | null;
  createdAt: number;
  updatedAt: number;
  version: number;
}

export interface EmailCapability {
  available: boolean;
  from: string | null;
  reason: string | null;
}

export type DestinationInput =
  | { type: "webhook" | "slack" | "discord"; name: string; enabled?: boolean; url: string }
  | { type: "email"; name: string; enabled?: boolean; to: string[] };
export type DestinationEdit = { version: number; name?: string; enabled?: boolean; url?: string; to?: string[] };
export interface DestinationTestResult {
  ok: boolean;
  status: number | null;
  error: string | null;
  attempts: number;
}

export interface Heartbeat {
  id: string;
  name: string;
  token: string;
  enabled: boolean;
  /** When it was disabled (epoch ms); null while it is enabled. */
  disabledAt: number | null;
  intervalSeconds: number;
  graceSeconds: number;
  status: HeartbeatStatus;
  lastPingAt: number | null;
  lastFailAt: number | null;
  destinationIds: string[];
  createdBy: string | null;
  lastEditedBy?: string | null;
  createdAt: number;
  updatedAt: number;
  version: number;
  pingUrl: string;
}

export type HeartbeatDraft = Pick<Heartbeat, "name" | "enabled" | "intervalSeconds" | "graceSeconds" | "destinationIds">;

// ---------- endpoints (the Status page) ----------

export interface EndpointCondition {
  condition: string;
  ok: boolean;
  /** What the condition saw, when it failed. */
  actual: string | null;
}

export interface EndpointResult {
  at: number;
  ok: boolean;
  /** 0 when no response came. */
  status: number;
  responseTimeMs: number;
  error: string | null;
  conditions: EndpointCondition[];
}

export interface Endpoint {
  id: string;
  name: string;
  group: string;
  url: string;
  method: "GET" | "HEAD" | "POST";
  conditions: string[];
  /** Whether every condition must hold or one is enough. */
  conditionCombination: ConditionCombination;
  intervalSeconds: number;
  timeoutSeconds: number;
  failureThreshold: number;
  successThreshold: number;
  renotifyMinutes: number;
  destinationIds: string[];
  enabled: boolean;
  disabledAt: number | null;
  status: HeartbeatStatus;
  lastCheckedAt: number | null;
  /** The latest checks, oldest first. */
  results: EndpointResult[];
  /** The share of checks that passed, 0 to 1. */
  uptime: { day: number | null; week: number | null; month: number | null };
  createdAt: number;
  updatedAt: number;
  version: number;
}

export interface EndpointHour {
  hour: number;
  checks: number;
  passed: number;
  avgResponseTimeMs: number | null;
  maxResponseTimeMs: number;
}

export type EndpointTarget = Pick<Endpoint, "url" | "method" | "conditions" | "conditionCombination" | "timeoutSeconds">;
export type EndpointDraft = EndpointTarget &
  Pick<Endpoint, "name" | "group" | "intervalSeconds" | "failureThreshold" | "successThreshold" | "renotifyMinutes" | "destinationIds" | "enabled">;

// ---------- labels ----------

export const COMPARATOR_LABELS: Record<AlertComparator, string> = {
  gt: "is above",
  gte: "is at or above",
  lt: "is below",
  lte: "is at or below",
  eq: "equals",
  neq: "does not equal",
};
export const COMPARATOR_SYMBOLS: Record<AlertComparator, string> = { gt: ">", gte: "≥", lt: "<", lte: "≤", eq: "=", neq: "≠" };

export const NO_DATA_LABELS: Record<NoDataMode, string> = {
  skip: "Skip the check",
  zero: "Treat as 0",
  alert: "Treat as breaching",
};

export const DESTINATION_TYPE_LABELS: Record<DestinationType, string> = { webhook: "Webhook", slack: "Slack", discord: "Discord", email: "Email" };
export const DESTINATION_TYPE_ICONS: Record<DestinationType, string> = {
  webhook: "i-lucide-webhook",
  slack: "i-lucide-slack",
  discord: "i-lucide-message-circle",
  email: "i-lucide-mail",
};

export const SEVERITY_META: Record<AlertSeverity, StatusMeta> = {
  warning: { label: "Warning", hint: "", icon: "i-lucide-triangle-alert", class: STATUS_TONE.warning },
  critical: { label: "Critical", hint: "", icon: "i-lucide-octagon-alert", class: STATUS_TONE.error },
};

export const RULE_STATUS_META: Record<RuleStatus, StatusMeta> = {
  ok: { label: "OK", hint: "Every series is within its threshold.", icon: "i-lucide-circle-check", class: STATUS_TONE.success },
  firing: { label: "Firing", hint: "At least one incident is open for this rule.", icon: "i-lucide-bell-ring", class: STATUS_TONE.error },
  no_data: { label: "No data", hint: "The last check found no data in the window.", icon: "i-lucide-circle-dashed", class: STATUS_TONE.muted },
  pending: { label: "Pending", hint: "Not checked yet. Checks run every minute.", icon: "i-lucide-clock", class: STATUS_TONE.dimmed },
  disabled: { label: "Disabled", hint: "This rule is disabled.", icon: "i-lucide-circle-pause", class: STATUS_TONE.dimmed },
  error: { label: "Error", hint: "The last check failed. See the error below.", icon: "i-lucide-circle-x", class: STATUS_TONE.error },
};

export const HEARTBEAT_STATUS_META: Record<HeartbeatStatus, StatusMeta> = {
  pending: { label: "Waiting", hint: "No ping received yet.", icon: "i-lucide-clock", class: STATUS_TONE.dimmed },
  up: { label: "Up", hint: "Pinging on time.", icon: "i-lucide-circle-check", class: STATUS_TONE.success },
  down: { label: "Down", hint: "A ping was missed, or the job reported a failure.", icon: "i-lucide-circle-x", class: STATUS_TONE.error },
};

export const ENDPOINT_STATUS_META: Record<HeartbeatStatus | "disabled", StatusMeta> = {
  pending: { label: "Pending", hint: "Not checked yet.", icon: "i-lucide-clock", class: STATUS_TONE.dimmed },
  up: { label: "Healthy", hint: "The last check passed.", icon: "i-lucide-circle-check", class: STATUS_TONE.success },
  down: { label: "Unhealthy", hint: "The last check failed.", icon: "i-lucide-circle-x", class: STATUS_TONE.error },
  disabled: { label: "Disabled", hint: "This endpoint is not checked.", icon: "i-lucide-circle-pause", class: STATUS_TONE.dimmed },
};
export const endpointState = (endpoint: Pick<Endpoint, "enabled" | "status">) => (endpoint.enabled ? endpoint.status : "disabled");

// What opened an incident: its name, the link's label and where it goes in the workspace.
export const INCIDENT_SOURCE_META: Record<IncidentSource, { label: string; open: string; icon: string; path: (id: string) => string }> = {
  rule: { label: "Alert rule", open: "Open the rule", icon: "i-lucide-bell", path: (id) => `/settings/alert-rules/${id}` },
  heartbeat: { label: "Heartbeat", open: "Open heartbeats", icon: "i-lucide-heart-pulse", path: () => "/settings/heartbeats" },
  endpoint: { label: "Endpoint", open: "Open the endpoint", icon: "i-lucide-radar", path: (id) => `/status?endpoint=${encodeURIComponent(id)}` },
};

export function incidentStatusMeta(incident: Pick<Incident, "status" | "acknowledgedAt">): StatusMeta {
  if (incident.status === "resolved") return { label: "Resolved", hint: "", icon: "i-lucide-circle-check", class: STATUS_TONE.success };
  if (incident.acknowledgedAt) return { label: "Acknowledged", hint: "Someone is on it; reminders are disabled.", icon: "i-lucide-eye", class: STATUS_TONE.warning };
  return { label: "Open", hint: "", icon: "i-lucide-bell-ring", class: STATUS_TONE.error };
}

// ---------- formatting ----------

export function formatValue(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "no data";
  if (Number.isInteger(value)) return value.toLocaleString("en-US");
  return Number(value.toPrecision(4)).toLocaleString("en-US", { maximumFractionDigits: 4 });
}

// "1 h", "90 s", "2 d": a compact duration from seconds.
export function formatSeconds(seconds: number): string {
  if (seconds % 86_400 === 0 && seconds >= 86_400) return `${seconds / 86_400} d`;
  if (seconds % 3_600 === 0 && seconds >= 3_600) return `${seconds / 3_600} h`;
  if (seconds % 60 === 0 && seconds >= 60) return `${seconds / 60} min`;
  return `${seconds} s`;
}

// "99.95%", never rounding a failure up to 100%; a dash without checks.
export function formatUptime(share: number | null): string {
  if (share === null) return "-";
  const percent = Math.floor(share * 10_000) / 100;
  return `${percent}%`;
}

// How an incident is named in the breadcrumb: its title (the rule or heartbeat name) and when it opened, to
// the minute in UTC like the app's other timestamps ("Checkout errors · Dec 7, 13:36"), so two incidents of one
// rule read apart.
export function incidentLabel(incident: Pick<Incident, "title" | "openedAt">): string {
  return `${incident.title} · ${formatTimestamp(incident.openedAt).slice(0, -3)}`;
}

export function ruleSummary(rule: Pick<AlertRule, "comparator" | "threshold" | "windowMinutes">): string {
  return `${COMPARATOR_LABELS[rule.comparator]} ${formatValue(rule.threshold)} over ${rule.windowMinutes} min`;
}

// The curl lines shown next to a heartbeat: a success ping, a failure ping, and a cron line.
export function heartbeatExamples(pingUrl: string): { label: string; code: string }[] {
  return [
    { label: "When the job succeeds", code: `curl -fsS -m 10 --retry 3 ${pingUrl}` },
    { label: "When it fails", code: `curl -fsS -m 10 --retry 3 ${pingUrl}/fail` },
    { label: "In a crontab", code: `0 3 * * * /usr/local/bin/backup.sh && curl -fsS -m 10 ${pingUrl} || curl -fsS -m 10 ${pingUrl}/fail` },
  ];
}

export function defaultRuleDraft(query: ExplorerQuery): RuleDraft {
  return {
    name: "",
    enabled: true,
    severity: "warning",
    query,
    comparator: "gt",
    threshold: 0,
    windowMinutes: 5,
    evaluationIntervalMinutes: 1,
    consecutiveBreaches: 2,
    consecutiveHealthy: 2,
    noData: "skip",
    renotifyMinutes: 60,
    destinationIds: [],
  };
}

// What stops a rule from saving, said plainly; null when it can be saved.
export function ruleProblem(draft: RuleDraft, queryComplete: boolean): string | null {
  if (!draft.name.trim()) return "Give the rule a name.";
  if (!queryComplete) return "The query needs a calculation with every field filled in.";
  if (!Number.isFinite(draft.threshold)) return "Enter a threshold.";
  return alertScheduleProblem(draft);
}
