import { CONDITION_COMBINATIONS } from "@loglane/core/endpoint-conditions";
import { sql } from "drizzle-orm";
import { index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { lenientJson } from "./json";

export const ALERT_SEVERITIES = ["warning", "critical"] as const;
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number];
export const ALERT_COMPARATORS = ["gt", "gte", "lt", "lte", "eq", "neq"] as const;
export type AlertComparator = (typeof ALERT_COMPARATORS)[number];
export const NO_DATA_MODES = ["skip", "zero", "alert"] as const;
export type NoDataMode = (typeof NO_DATA_MODES)[number];
export const DESTINATION_TYPES = ["webhook", "slack", "discord", "email"] as const;
export type DestinationType = (typeof DESTINATION_TYPES)[number];
export const INCIDENT_SOURCES = ["rule", "heartbeat", "endpoint"] as const;
export type IncidentSource = (typeof INCIDENT_SOURCES)[number];
export const INCIDENT_STATUSES = ["open", "resolved"] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];
export const INCIDENT_EVENT_KINDS = ["opened", "notified", "acknowledged", "resolved", "renotified"] as const;
export type IncidentEventKind = (typeof INCIDENT_EVENT_KINDS)[number];
export const HEARTBEAT_STATUSES = ["pending", "up", "down"] as const;
export type HeartbeatStatus = (typeof HEARTBEAT_STATUSES)[number];

// The definition of a threshold rule over one explorer calculation query (ExplorerQuery, calculations view). The query's own
// range is ignored: each evaluation runs it over the last `window_minutes`. `destination_ids` is string[].
// What changes on every evaluation (its series' counters, when it last ran, its last error) lives in the
// rule's own DurableAlert (packages/durable-alerts), which also owns its schedule.
export const alertRules = sqliteTable(
  "alert_rules",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    // When it was disabled; null while it is enabled.
    disabledAt: integer("disabled_at"),
    severity: text("severity", { enum: ALERT_SEVERITIES }).notNull().default("warning"),
    query: lenientJson("query").notNull(),
    comparator: text("comparator", { enum: ALERT_COMPARATORS }).notNull(),
    threshold: real("threshold").notNull(),
    windowMinutes: integer("window_minutes").notNull(),
    evaluationIntervalMinutes: integer("evaluation_interval_minutes").notNull().default(1),
    consecutiveBreaches: integer("consecutive_breaches").notNull().default(2),
    consecutiveHealthy: integer("consecutive_healthy").notNull().default(2),
    noData: text("no_data", { enum: NO_DATA_MODES }).notNull().default("skip"),
    renotifyMinutes: integer("renotify_minutes").notNull().default(60),
    destinationIds: lenientJson("destination_ids").notNull(),
    // User ids: who created the row and who changed it last (the creator until someone edits it).
    createdBy: text("created_by"),
    lastEditedBy: text("last_edited_by"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    version: integer("version").notNull().default(1),
    // Deletes are soft: the row stays, set here, and every read leaves it out.
    deletedAt: integer("deleted_at"),
    deletedBy: text("deleted_by"),
  },
  (table) => [index("alert_rules_updated_idx").on(table.updatedAt)],
);

// A notification target. Secrets (the webhook URL and a webhook's signing secret) are sealed together in
// `secret` as JSON; `config` holds the parts that are safe to show (email recipients, a URL's host).
export const alertDestinations = sqliteTable("alert_destinations", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  type: text("type", { enum: DESTINATION_TYPES }).notNull(),
  // When it was disabled; null while it is enabled.
  disabledAt: integer("disabled_at"),
  config: lenientJson("config").notNull(),
  secret: lenientJson("secret"),
  lastDeliveryAt: integer("last_delivery_at"),
  lastDeliveryError: text("last_delivery_error"),
  // User ids: who created the row and who changed it last (the creator until someone edits it).
  createdBy: text("created_by"),
  lastEditedBy: text("last_edited_by"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
  version: integer("version").notNull().default(1),
  // Deletes are soft: the row stays, set here, and every read leaves it out.
  deletedAt: integer("deleted_at"),
  deletedBy: text("deleted_by"),
});

// A cron job or any periodic task pings its token; missing a ping for interval + grace marks it down.
// Its status and pings live in the heartbeat's own DurableAlert, which takes the pings and owns the deadline.
export const heartbeatMonitors = sqliteTable(
  "heartbeat_monitors",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    token: text("token").notNull(),
    // When it was disabled; null while it is enabled.
    disabledAt: integer("disabled_at"),
    intervalSeconds: integer("interval_seconds").notNull(),
    graceSeconds: integer("grace_seconds").notNull().default(0),
    destinationIds: lenientJson("destination_ids").notNull(),
    // User ids: who created the row and who changed it last (the creator until someone edits it).
    createdBy: text("created_by"),
    lastEditedBy: text("last_edited_by"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    version: integer("version").notNull().default(1),
    // Deletes are soft: the row stays, set here, and every read leaves it out.
    deletedAt: integer("deleted_at"),
    deletedBy: text("deleted_by"),
  },
  (table) => [uniqueIndex("heartbeat_monitors_token_unq").on(table.token)],
);

// An HTTP endpoint checked on a schedule (the Status page). Its results, uptime and up/down live in the
// endpoint's own DurableAlert, which owns its schedule. `conditions` is string[], in the syntax of
// @loglane/core/endpoint-conditions.
export const ENDPOINT_METHODS = ["GET", "HEAD", "POST"] as const;
export type EndpointMethod = (typeof ENDPOINT_METHODS)[number];
export const endpointMonitors = sqliteTable("endpoint_monitors", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  // The heading it sits under on the Status page; "" for none.
  group: text("group_name").notNull().default(""),
  url: text("url").notNull(),
  method: text("method", { enum: ENDPOINT_METHODS }).notNull().default("GET"),
  conditions: lenientJson("conditions").notNull(),
  // Whether every condition must hold or one is enough.
  conditionCombination: text("condition_combination", { enum: CONDITION_COMBINATIONS }).notNull().default("and"),
  intervalSeconds: integer("interval_seconds").notNull().default(60),
  timeoutSeconds: integer("timeout_seconds").notNull().default(10),
  // Failed checks in a row that open an incident, and passed ones that resolve it.
  failureThreshold: integer("failure_threshold").notNull().default(3),
  successThreshold: integer("success_threshold").notNull().default(2),
  renotifyMinutes: integer("renotify_minutes").notNull().default(60),
  destinationIds: lenientJson("destination_ids").notNull(),
  // When it was disabled; null while it is enabled.
  disabledAt: integer("disabled_at"),
  // User ids: who created the row and who changed it last (the creator until someone edits it).
  createdBy: text("created_by"),
  lastEditedBy: text("last_edited_by"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
  version: integer("version").notNull().default(1),
  // Deletes are soft: the row stays, set here, and every read leaves it out.
  deletedAt: integer("deleted_at"),
  deletedBy: text("deleted_by"),
});

// One incident per breach of a rule's series, or a heartbeat or endpoint being down. `source_id` is the rule,
// heartbeat or endpoint id, so a partial unique index can allow only one open incident per (source, group).
// Deleting (soft) a rule or heartbeat keeps its incidents as history.
export const alertIncidents = sqliteTable(
  "alert_incidents",
  {
    id: text("id").primaryKey(),
    sourceKind: text("source_kind", { enum: INCIDENT_SOURCES }).notNull(),
    sourceId: text("source_id").notNull(),
    ruleId: text("rule_id"),
    heartbeatId: text("heartbeat_id"),
    // The rule or heartbeat's name when the incident opened, for when it is gone.
    title: text("title").notNull(),
    groupKey: text("group_key").notNull().default(""),
    groupLabel: text("group_label"),
    status: text("status", { enum: INCIDENT_STATUSES }).notNull().default("open"),
    severity: text("severity", { enum: ALERT_SEVERITIES }).notNull(),
    openedAt: integer("opened_at").notNull(),
    resolvedAt: integer("resolved_at"),
    resolvedBy: text("resolved_by"),
    lastNotifiedAt: integer("last_notified_at"),
    acknowledgedAt: integer("acknowledged_at"),
    acknowledgedBy: text("acknowledged_by"),
    lastValue: real("last_value"),
    threshold: real("threshold"),
  },
  (table) => [
    uniqueIndex("alert_incidents_open_unq").on(table.sourceId, table.groupKey).where(sql`${table.status} = 'open'`),
    index("alert_incidents_status_idx").on(table.status, table.openedAt),
    index("alert_incidents_source_idx").on(table.sourceId, table.openedAt),
  ],
);

// The append-only timeline of an incident. `destination_id` and `ok` are set on deliveries.
export const alertIncidentEvents = sqliteTable(
  "alert_incident_events",
  {
    id: text("id").primaryKey(),
    incidentId: text("incident_id")
      .notNull()
      .references(() => alertIncidents.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: INCIDENT_EVENT_KINDS }).notNull(),
    at: integer("at").notNull(),
    actor: text("actor"),
    destinationId: text("destination_id"),
    ok: integer("ok", { mode: "boolean" }),
    detail: text("detail"),
  },
  (table) => [index("alert_incident_events_incident_idx").on(table.incidentId, table.at)],
);
