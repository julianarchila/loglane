import type {
  AlertRule,
  AlertRuleDefinition,
  EndpointDefinition,
  EndpointMonitor,
  HeartbeatDefinition,
  HeartbeatMonitor,
  HeartbeatState,
} from "@loglane/durable-workspaces/operations/alerts";
import { and, asc, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import * as schema from "../schemas";

// The alert's own SQLite database: drizzle over the Durable Object's storage in production, and over
// bun:sqlite in tests. Both are synchronous drivers, so a transaction's callback must not await.
// biome-ignore lint/suspicious/noExplicitAny: the run result differs between the two drivers.
export type AlertDB = BaseSQLiteDatabase<"sync", any, typeof schema>;

export type AlertRuleState = typeof schema.alertRuleStates.$inferSelect;

// A manual resolve holds off a reopen until the series is healthy once, or this long at most.
export const QUIET_AFTER_RESOLVE_MS = 24 * 60 * 60_000;
// A group that stops coming back in a rule's result is forgotten after this long without an incident.
export const STALE_GROUP_MS = 24 * 60 * 60_000;

// What the api hands the object after every create and update.
export type AlertDefinition =
  | { kind: "rule"; workspaceId: string; rule: AlertRuleDefinition }
  | { kind: "heartbeat"; workspaceId: string; heartbeat: HeartbeatDefinition }
  | { kind: "endpoint"; workspaceId: string; endpoint: EndpointDefinition };

// What the object hands back: the definition with how its evaluations or pings went.
export type AlertState =
  | { kind: "rule"; workspaceId: string; rule: AlertRule; states: AlertRuleState[]; openIncidents: Record<string, string> }
  | { kind: "heartbeat"; workspaceId: string; heartbeat: HeartbeatMonitor }
  // An endpoint has one series, so at most one state, under the group key "".
  | { kind: "endpoint"; workspaceId: string; endpoint: EndpointMonitor; states: AlertRuleState[]; openIncidents: Record<string, string> };

// When the object should next queue an evaluation: every N seconds (a rule), once at a time (a heartbeat's
// deadline), or never (disabled, or nothing to wait for). `now` asks for one evaluation straight away too.
export type AlertTiming = { every: number; now: boolean } | { at: number; now: boolean } | { now: boolean };

type Row = typeof schema.alert.$inferSelect;
// A heartbeat's definition is kept with when it was last turned back on.
type StoredHeartbeat = HeartbeatDefinition & Pick<HeartbeatState, "enabledAt">;

function toState(row: Row, states: AlertRuleState[]): AlertState {
  if (row.kind === "rule") {
    const rule = row.definition as AlertRuleDefinition;
    return {
      kind: "rule",
      workspaceId: row.workspaceId,
      rule: { ...rule, lastEvaluatedAt: row.lastEvaluatedAt, lastError: row.lastError },
      states,
      openIncidents: row.openIncidents ?? {},
    };
  }
  if (row.kind === "endpoint") {
    const endpoint = row.definition as EndpointDefinition;
    return {
      kind: "endpoint",
      workspaceId: row.workspaceId,
      endpoint: { ...endpoint, status: row.status, lastCheckedAt: row.lastEvaluatedAt },
      states,
      openIncidents: row.openIncidents ?? {},
    };
  }
  const heartbeat = row.definition as StoredHeartbeat;
  const state: HeartbeatState = { status: row.status, lastPingAt: row.lastPingAt, lastFailAt: row.lastFailAt, quietSince: row.quietSince, enabledAt: heartbeat.enabledAt ?? null };
  return { kind: "heartbeat", workspaceId: row.workspaceId, heartbeat: { ...heartbeat, ...state } };
}

async function row(db: AlertDB): Promise<Row | null> {
  const [found] = await db.select().from(schema.alert).limit(1);
  return found ?? null;
}

// Null until the api configured it (or after it was removed).
export async function getState(db: AlertDB): Promise<AlertState | null> {
  const found = await row(db);
  if (!found) return null;
  const states = found.kind !== "heartbeat" ? await db.select().from(schema.alertRuleStates).where(eq(schema.alertRuleStates.ruleId, found.id)) : [];
  return toState(found, states);
}

const definitionOf = (definition: AlertDefinition) => (definition.kind === "rule" ? definition.rule : definition.kind === "heartbeat" ? definition.heartbeat : definition.endpoint);
export const alertIdOf = (definition: AlertDefinition) => definitionOf(definition).id;
// Whether two versions of an endpoint ask the same thing, so earlier passes and failures still count.
const sameCheck = (a: EndpointDefinition, b: EndpointDefinition) =>
  a.url === b.url && a.method === b.method && JSON.stringify(a.conditions) === JSON.stringify(b.conditions) && a.conditionCombination === b.conditionCombination;
const sameQuery = (a: AlertRuleDefinition, b: AlertRuleDefinition) => JSON.stringify(a.query) === JSON.stringify(b.query);

// Stores the definition. A rule whose query changed (or a different group-by) starts its series' counters
// over: old series are meaningless; open incidents stay and resolve on the new counters. A rule turned off
// forgets its series and incidents, which the workspace's object has just resolved. A heartbeat turned back on
// waits for a ping from then on, whatever it was before. Returns the timing to apply.
export async function configure(db: AlertDB, definition: AlertDefinition, now: number): Promise<{ state: AlertState; timing: AlertTiming }> {
  const id = alertIdOf(definition);
  const previous = await row(db);
  if (previous && previous.id !== id) throw new Error(`This object belongs to ${previous.id}, not ${id}`);
  const wasEnabled = previous ? (previous.definition as { enabled: boolean }).enabled : false;
  let stored: AlertRuleDefinition | StoredHeartbeat | EndpointDefinition = definitionOf(definition);
  const reset: Partial<Row> = {};
  let resetStates = false;
  if (previous) {
    if (definition.kind === "rule") {
      resetStates = !sameQuery(previous.definition as AlertRuleDefinition, definition.rule) || !definition.rule.enabled;
      if (!definition.rule.enabled) reset.openIncidents = {};
    } else if (definition.kind === "endpoint") {
      resetStates = !sameCheck(previous.definition as EndpointDefinition, definition.endpoint) || !definition.endpoint.enabled;
      if (resetStates) reset.status = "pending";
      if (!definition.endpoint.enabled) reset.openIncidents = {};
    } else {
      const turnedOn = definition.heartbeat.enabled && !wasEnabled;
      stored = { ...definition.heartbeat, enabledAt: turnedOn ? now : (previous.definition as StoredHeartbeat).enabledAt };
      if (turnedOn) Object.assign(reset, { status: "pending", lastFailAt: null, quietSince: null } satisfies Partial<Row>);
    }
    await db
      .update(schema.alert)
      .set({ ...reset, definition: stored, configuredAt: now })
      .where(eq(schema.alert.id, id));
  } else {
    await db.insert(schema.alert).values({ id, workspaceId: definition.workspaceId, kind: definition.kind, definition: stored, configuredAt: now });
  }
  if (resetStates) await db.delete(schema.alertRuleStates).where(eq(schema.alertRuleStates.ruleId, id));
  const state = (await getState(db)) as AlertState;
  return { state, timing: timingFor(state, { configured: true, resetStates, wasEnabled }) };
}

// The schedule an alert wants. A rule runs every evaluation interval while enabled, and once straight away
// when it has never run or its query changed. A heartbeat waits for its deadline while up or pending; while
// down it waits only for a manual resolve's quiet period to end. Turning a heartbeat off runs it once, so an
// open incident resolves.
export function timingFor(state: AlertState, change: { configured?: boolean; resetStates?: boolean; wasEnabled?: boolean } = {}): AlertTiming {
  if (state.kind === "rule") {
    const { rule } = state;
    if (!rule.enabled) return { now: false };
    const first = change.configured === true && (rule.lastEvaluatedAt === null || change.resetStates === true || change.wasEnabled === false);
    return { every: rule.evaluationIntervalMinutes * 60, now: first };
  }
  if (state.kind === "endpoint") {
    const { endpoint } = state;
    if (!endpoint.enabled) return { now: false };
    const first = change.configured === true && (endpoint.lastCheckedAt === null || change.resetStates === true || change.wasEnabled === false);
    return { every: endpoint.intervalSeconds, now: first };
  }
  const { heartbeat } = state;
  if (!heartbeat.enabled) return { now: change.configured === true && change.wasEnabled === true };
  if (heartbeat.status === "down") return heartbeat.quietSince === null ? { now: false } : { at: heartbeat.quietSince + QUIET_AFTER_RESOLVE_MS + 1000, now: false };
  // A second past the deadline, since the check is `now > deadline`.
  return { at: heartbeatDeadline(heartbeat) + 1000, now: false };
}

// When the next ping was due at the latest: the last ping (or creation, if it never pinged; or when it was
// turned back on, if that is later) plus the interval and the grace.
export const heartbeatDeadline = (monitor: Pick<HeartbeatMonitor, "lastPingAt" | "createdAt" | "intervalSeconds" | "graceSeconds" | "enabledAt">) =>
  Math.max(monitor.lastPingAt ?? monitor.createdAt, monitor.enabledAt ?? 0) + (monitor.intervalSeconds + monitor.graceSeconds) * 1000;

// A heartbeat's check is queued once, when it is due. If nothing reports it done (the message was lost, or
// every retry failed), it is queued again after this long.
export const HEARTBEAT_RECHECK_MS = 10 * 60_000;

// Recorded without touching the definition: evaluation is not an edit.
export async function recordEvaluation(db: AlertDB, result: { at: number; error: string | null }): Promise<void> {
  await db.update(schema.alert).set({ lastEvaluatedAt: result.at, lastError: result.error });
}

// One evaluation's counters, and the series that can no longer come back.
export async function saveRuleStates(db: AlertDB, states: AlertRuleState[], staleKeys: string[]): Promise<void> {
  const found = await row(db);
  if (!found || found.kind !== "rule") return;
  db.transaction((tx) => {
    for (const state of states) {
      const { ruleId: _ruleId, groupKey: _groupKey, ...rest } = state;
      tx.insert(schema.alertRuleStates)
        .values({ ...state, ruleId: found.id })
        .onConflictDoUpdate({ target: [schema.alertRuleStates.ruleId, schema.alertRuleStates.groupKey], set: rest })
        .run();
    }
    if (staleKeys.length)
      tx.delete(schema.alertRuleStates)
        .where(and(eq(schema.alertRuleStates.ruleId, found.id), inArray(schema.alertRuleStates.groupKey, staleKeys)))
        .run();
  });
}

// A ping from the monitored job. A success ping brings the monitor up, a fail ping marks it down at once.
// Null when this is not an enabled heartbeat. `evaluate` says whether up/down changed in a way that opens
// or resolves an incident, so the caller queues an evaluation straight away.
export async function ping(db: AlertDB, params: { fail: boolean; at: number; token?: string }): Promise<{ heartbeat: HeartbeatMonitor; evaluate: boolean } | null> {
  const found = await row(db);
  if (!found || found.kind !== "heartbeat") return null;
  const definition = found.definition as HeartbeatDefinition;
  if (!definition.enabled || (params.token !== undefined && params.token !== definition.token)) return null;
  const set: Partial<Row> = params.fail ? { status: "down", lastPingAt: params.at, lastFailAt: params.at } : { status: "up", lastPingAt: params.at, quietSince: null };
  await db.update(schema.alert).set(set);
  const state = (await getState(db)) as Extract<AlertState, { kind: "heartbeat" }>;
  return { heartbeat: state.heartbeat, evaluate: params.fail || found.status === "down" };
}

export async function setHeartbeatState(db: AlertDB, patch: { status?: HeartbeatState["status"]; quietSince?: number | null; lastFailAt?: number | null }): Promise<void> {
  await db.update(schema.alert).set(patch);
}

// After someone resolves an incident by hand: a series (or heartbeat) that still breaches is held quiet so
// the next evaluation does not reopen it straight away.
export async function setQuiet(db: AlertDB, groupKey: string, at: number): Promise<void> {
  const found = await row(db);
  if (!found) return;
  if (found.kind !== "heartbeat") {
    await db
      .update(schema.alertRuleStates)
      .set({ quietSince: at, consecutiveBreaches: 0 })
      .where(and(eq(schema.alertRuleStates.ruleId, found.id), eq(schema.alertRuleStates.groupKey, groupKey), eq(schema.alertRuleStates.lastStatus, "breached")));
  } else if (found.status === "down") {
    await db.update(schema.alert).set({ quietSince: at });
  }
}

// The api tells the object when it opens or resolves one of the rule's incidents (null), or hands it the
// whole set it just read from the workspace's object.
export async function setOpenIncident(db: AlertDB, groupKey: string, incidentId: string | null): Promise<void> {
  const found = await row(db);
  if (!found) return;
  const next = { ...(found.openIncidents ?? {}) };
  if (incidentId) next[groupKey] = incidentId;
  else delete next[groupKey];
  await db.update(schema.alert).set({ openIncidents: next });
}

export async function syncOpenIncidents(db: AlertDB, openIncidents: Record<string, string>): Promise<void> {
  await db.update(schema.alert).set({ openIncidents });
}

// Groups of a rule that have not come back for a day and have no open incident.
export function isStaleGroup(state: AlertRuleState, now: number): boolean {
  return state.lastSeenAt !== null && state.lastSeenAt < now - STALE_GROUP_MS;
}

// ---------- endpoints ----------

export type EndpointResult = typeof schema.endpointResults.$inferSelect;
export type EndpointHour = typeof schema.endpointHours.$inferSelect;

// Two screens of bars.
export const MAX_RESULTS = 100;
const HOUR_MS = 60 * 60_000;
export const KEEP_HOURS_MS = 30 * 24 * HOUR_MS;

// One check: its result, its hour's totals and the counters that open and resolve incidents, together.
// False when it was recorded before (the queue may deliver a tick twice) or the endpoint is gone or off.
export async function recordCheck(
  db: AlertDB,
  result: EndpointResult,
  counters: Pick<AlertRuleState, "consecutiveBreaches" | "consecutiveHealthy" | "quietSince">,
): Promise<boolean> {
  const found = await row(db);
  if (found?.kind !== "endpoint" || !(found.definition as EndpointDefinition).enabled) return false;
  if (found.lastEvaluatedAt !== null && result.at <= found.lastEvaluatedAt) return false;
  const answered = result.status > 0;
  const hour = Math.floor(result.at / HOUR_MS) * HOUR_MS;
  const totals = {
    checks: 1,
    passed: result.ok ? 1 : 0,
    responses: answered ? 1 : 0,
    responseTimeSum: answered ? result.responseTimeMs : 0,
    responseTimeMax: answered ? result.responseTimeMs : 0,
  };
  const { endpointResults: results, endpointHours: hours, alertRuleStates: counts } = schema;
  const state = { ...counters, lastStatus: result.ok ? ("healthy" as const) : ("breached" as const), lastEvaluatedAt: result.at, lastSeenAt: result.at };
  db.transaction((tx) => {
    tx.insert(results).values(result).run();
    tx.delete(results)
      .where(inArray(results.at, tx.select({ at: results.at }).from(results).orderBy(desc(results.at)).limit(MAX_RESULTS).offset(MAX_RESULTS)))
      .run();
    tx.insert(hours)
      .values({ hour, ...totals })
      .onConflictDoUpdate({
        target: hours.hour,
        set: {
          checks: sql`${hours.checks} + 1`,
          passed: sql`${hours.passed} + ${totals.passed}`,
          responses: sql`${hours.responses} + ${totals.responses}`,
          responseTimeSum: sql`${hours.responseTimeSum} + ${totals.responseTimeSum}`,
          responseTimeMax: sql`max(${hours.responseTimeMax}, ${totals.responseTimeMax})`,
        },
      })
      .run();
    tx.delete(hours)
      .where(lt(hours.hour, result.at - KEEP_HOURS_MS))
      .run();
    tx.insert(counts)
      .values({ ruleId: found.id, groupKey: "", ...state })
      .onConflictDoUpdate({ target: [counts.ruleId, counts.groupKey], set: state })
      .run();
    tx.update(schema.alert)
      .set({ status: result.ok ? "up" : "down", lastEvaluatedAt: result.at })
      .run();
  });
  return true;
}

export interface EndpointView {
  endpoint: EndpointMonitor;
  // The latest checks, oldest first.
  results: EndpointResult[];
  // The share of checks that passed (0 to 1), null without checks.
  uptime: { day: number | null; week: number | null; month: number | null };
  hours: EndpointHour[];
}

// What the Status page shows of an endpoint. `hours` is filled only when asked for (the detail panel).
export async function endpointView(db: AlertDB, options: { results: number; hours: boolean; now: number }): Promise<EndpointView | null> {
  const state = await getState(db);
  if (state?.kind !== "endpoint") return null;
  const latest = await db.select().from(schema.endpointResults).orderBy(desc(schema.endpointResults.at)).limit(options.results);
  const hours = await db
    .select()
    .from(schema.endpointHours)
    .where(gte(schema.endpointHours.hour, options.now - KEEP_HOURS_MS))
    .orderBy(asc(schema.endpointHours.hour));
  const over = (days: number) => {
    const window = hours.filter((entry) => entry.hour > options.now - days * 24 * HOUR_MS - HOUR_MS);
    const checks = window.reduce((sum, entry) => sum + entry.checks, 0);
    return checks ? window.reduce((sum, entry) => sum + entry.passed, 0) / checks : null;
  };
  return { endpoint: state.endpoint, results: latest.reverse(), uptime: { day: over(1), week: over(7), month: over(30) }, hours: options.hours ? hours : [] };
}
