import * as logger from "@loglane/core/logger";
import type { AlertKind, AlertTickMessage } from "@loglane/durable-alerts";
import { type AlertRuleState, type AlertState, isStaleGroup } from "@loglane/durable-alerts/operations/alert";
import { getAlertStub } from "@loglane/durable-alerts/stub";
import {
  type AlertComparator,
  type AlertDestination,
  type AlertIncident,
  type AlertRule,
  checkRuleQuery,
  type EndpointMonitor,
  type HeartbeatMonitor,
  MAX_ALERT_GROUPS,
  type NoDataMode,
} from "@loglane/durable-workspaces/operations/alerts";
import { getWorkspaceStub } from "@loglane/durable-workspaces/stub";
import { getWorkspace } from "@loglane/store/workspaces";
import { buildQueryRequest, calculationLabel, type ExplorerQuery } from "@loglane/telemetry/explorer";
import type { QueryRequest, QueryResult } from "@loglane/telemetry/query";
import type { Bindings } from "../bindings";
import { engineDeps } from "../engine/deps";
import { emitSystemEvents, type SystemEventInput } from "../events";
import { runQuery } from "../engine/run-query";
import { type AlertEventType, type AlertMessage, type AlertSource, appBaseUrl, type DeliveryResult, deliver } from "./delivery";
import { failureReason, probe } from "./probe";
import { type EvaluationStatus, evaluateObservation, planHeartbeat, planLifecycle } from "./lifecycle";

// One alert's evaluation. Each rule and heartbeat has its own DurableAlert, which owns its schedule: a
// rule's alarm fires every evaluation interval, a heartbeat's at its deadline (or straight away when a ping
// changes up/down), and each queues `{ workspaceId, alertId, kind, at }` on loglane-alerts. The api worker's
// queue consumer runs this: it reads the alert's definition and state from its object, runs the query (or
// the heartbeat's plan), writes the counters back there, and opens, updates and resolves incidents through
// the workspace's object only when something is open or breaching. A rule's error is recorded on it rather
// than thrown.

export const RULE_TIMEOUT_MS = 25_000;

export type WorkspaceStub = ReturnType<typeof getWorkspaceStub>;

// The workspace a tick runs for: its object, and its slug for links into the app.
export interface AlertWorkspace {
  id: string;
  slug: string;
  stub: WorkspaceStub;
  // The internal events the run produced, sent together when it ends (see runAlert).
  events?: SystemEventInput[];
}

const ALERTS_ORIGIN = "system:alerts" as const;

// Queues an internal event on the run, about this workspace, from the alert evaluator.
function record(ws: AlertWorkspace, input: Omit<SystemEventInput, "workspaceId">): void {
  ws.events?.push({ origin: ALERTS_ORIGIN, ...input, workspaceId: ws.id } as SystemEventInput);
}

// What one evaluation found, for its alert_rule.evaluated event.
export interface RuleEvaluationSummary {
  groups: number;
  breaching: number;
  opened: number;
  resolved: number;
}

// Null when the workspace is gone (deleted, or never existed): its tick does nothing.
export async function alertWorkspace(env: Bindings, workspaceId: string): Promise<AlertWorkspace | null> {
  const workspace = await getWorkspace(env, workspaceId);
  if (!workspace || workspace.deletedAt) return null;
  return { id: workspace.id, slug: workspace.slug, stub: getWorkspaceStub(env, workspace.id) };
}

export type AlertStub = ReturnType<typeof getAlertStub>;

export interface AlertDeps {
  query: (request: QueryRequest) => Promise<QueryResult>;
  deliver: typeof deliver;
  // What endpoint checks call with; the global fetch unless a test swaps it.
  fetch?: typeof fetch;
}

// The engine, scoped to one workspace's telemetry.
export const defaultDeps = (env: Bindings, workspaceId: string): AlertDeps => ({
  query: (request) => runQuery(engineDeps(env), { ...request, workspaceId }),
  deliver,
});

export interface SeriesValue {
  groupKey: string;
  groupLabel: string | null;
  value: number | null;
}

// Runs a rule's query over its window: one value per group of the first calculation.
export async function runRuleQuery(
  deps: Pick<AlertDeps, "query">,
  query: ExplorerQuery,
  windowMinutes: number,
  now: number,
): Promise<{ from: number; to: number; calculation: string; series: SeriesValue[]; truncated: boolean; grouped: boolean }> {
  const grouped = query.groupBys.length > 0;
  // One past the cap tells us when there were more groups than an alert follows.
  const request = buildQueryRequest({ ...query, range: { kind: "relative", ms: windowMinutes * 60_000 }, limit: MAX_ALERT_GROUPS + 1 }, { now });
  const result = await deps.query(request);
  const first = result.calculations?.[0];
  const calculation = first?.alias ?? (query.calculations[0] ? calculationLabel(query.calculations[0]) : "value");
  const aggregates = first?.aggregates ?? [];
  const series = aggregates.slice(0, MAX_ALERT_GROUPS).map((aggregate) => ({
    groupKey: grouped ? JSON.stringify(aggregate.groups.map((group) => group.value)) : "",
    groupLabel: grouped ? aggregate.groups.map((group) => String(group.value)).join(", ") : null,
    value: Number.isFinite(aggregate.value) ? aggregate.value : null,
  }));
  return { from: request.timeframe.from, to: request.timeframe.to, calculation, series, truncated: aggregates.length > MAX_ALERT_GROUPS, grouped };
}

export async function previewRule(
  deps: Pick<AlertDeps, "query">,
  input: { query: unknown; comparator: AlertComparator; threshold: number; windowMinutes: number; noData?: NoDataMode },
  now: number,
) {
  const query = checkRuleQuery(input.query);
  const result = await runRuleQuery(deps, query, input.windowMinutes, now);
  const policy = { comparator: input.comparator, threshold: input.threshold, noData: input.noData ?? "skip" };
  const series = !result.grouped && result.series.length === 0 ? [{ groupKey: "", groupLabel: null, value: null }] : result.series;
  return {
    from: result.from,
    to: result.to,
    calculation: result.calculation,
    truncated: result.truncated,
    groups: series.map((entry) => {
      const evaluation = evaluateObservation(policy, entry.value);
      return { groupKey: entry.groupKey, groupLabel: entry.groupLabel, value: evaluation.value, status: evaluation.status, reason: evaluation.reason };
    }),
  };
}

// ---------- notifying ----------

const ruleSource = (rule: AlertRule): AlertSource => ({
  kind: "rule",
  id: rule.id,
  name: rule.name,
  calculation: rule.query.calculations[0] ? calculationLabel(rule.query.calculations[0]) : "value",
  comparator: rule.comparator,
  threshold: rule.threshold,
  windowMinutes: rule.windowMinutes,
});

const heartbeatSource = (monitor: HeartbeatMonitor): AlertSource => ({
  kind: "heartbeat",
  id: monitor.id,
  name: monitor.name,
  intervalSeconds: monitor.intervalSeconds,
  graceSeconds: monitor.graceSeconds,
  lastPingAt: monitor.lastPingAt,
});

const endpointSource = (endpoint: EndpointMonitor, reason: string | null): AlertSource => ({ kind: "endpoint", id: endpoint.id, name: endpoint.name, url: endpoint.url, reason });

// Where each kind of source is shown in the app.
const SOURCE_PATHS: Record<AlertSource["kind"], (id: string) => string> = {
  rule: (id) => `/alerts/rules/${id}`,
  heartbeat: () => "/alerts/heartbeats",
  endpoint: (id) => `/status?endpoint=${id}`,
};

// Links into the app, under the workspace's slug: /<slug>/alerts/…
export function linksFor(env: Pick<Bindings, "APP_URL" | "LOGLANE_DOMAIN">, workspaceSlug: string, incident: AlertIncident | null, source: AlertSource | null) {
  const base = `${appBaseUrl(env)}/${workspaceSlug}`;
  return {
    incident: incident ? `${base}/alerts/incidents/${incident.id}` : null,
    source: source ? `${base}${SOURCE_PATHS[source.kind](source.id)}` : null,
  };
}

const EVENT_TYPES = { opened: "incident.opened", renotified: "incident.renotified", resolved: "incident.resolved" } as const;

async function notify(
  env: Bindings,
  ws: AlertWorkspace,
  deps: AlertDeps,
  incident: AlertIncident,
  kind: keyof typeof EVENT_TYPES,
  source: AlertSource,
  destinationIds: string[],
  now: number,
): Promise<void> {
  if (kind !== "resolved") await ws.stub.alerts.updateIncident(incident.id, { lastNotifiedAt: now });
  await sendNotifications(env, ws, deps, incident, kind, source, destinationIds, now);
}

async function sendNotifications(
  env: Bindings,
  ws: AlertWorkspace,
  deps: AlertDeps,
  incident: AlertIncident,
  kind: keyof typeof EVENT_TYPES,
  source: AlertSource,
  destinationIds: string[],
  now: number,
): Promise<void> {
  const event: AlertEventType = EVENT_TYPES[kind];
  const alerts = ws.stub.alerts;
  const destinations = (await Promise.all(destinationIds.map((id) => alerts.getDestination(id)))).filter((d): d is AlertDestination => d?.enabled === true);
  if (destinations.length === 0) return;
  if (kind === "renotified") await alerts.addIncidentEvent({ incidentId: incident.id, kind: "renotified", at: now });
  const message = (destinationId: string): AlertMessage => ({
    event,
    deliveryId: `${incident.id}:${destinationId}:${event}:${now}`,
    sentAt: now,
    incident,
    source,
    links: linksFor(env, ws.slug, incident, source),
  });
  await Promise.all(
    destinations.map(async (destination) => {
      let result: DeliveryResult;
      try {
        result = await deps.deliver(env, ws.id, destination, message(destination.id));
      } catch (error) {
        result = { ok: false, status: null, error: String((error as Error)?.message ?? error), attempts: 0 };
      }
      await alerts.recordDelivery(destination.id, { at: now, error: result.error });
      record(ws, {
        type: result.ok ? "alert_notification.sent" : "alert_notification.failed",
        resource: { type: "destination", id: destination.id },
        data: {
          incidentId: incident.id,
          destinationId: destination.id,
          destinationKind: destination.type,
          kind: event,
          attempts: result.attempts,
          status: result.status,
          error: result.error,
        },
      });
      await alerts.addIncidentEvent({
        incidentId: incident.id,
        kind: "notified",
        at: now,
        destinationId: destination.id,
        ok: result.ok,
        detail: result.ok ? `${destination.name}: sent${result.status ? ` (HTTP ${result.status})` : ""}` : `${destination.name}: ${result.error ?? "failed"}`,
      });
    }),
  );
}

// ---------- rules ----------

type Delivery = () => Promise<void>;

// Evaluates one rule and saves its counters and incidents. What there is to send goes in `deliveries`, for
// the caller to send afterwards: a slow destination can neither time out an evaluation nor lose its counters.
export async function evaluateRule(
  env: Bindings,
  ws: AlertWorkspace,
  deps: AlertDeps,
  object: AlertStub,
  current: Extract<AlertState, { kind: "rule" }>,
  now: number,
  deliveries: Delivery[],
): Promise<RuleEvaluationSummary> {
  const alerts = ws.stub.alerts;
  const { rule, states } = current;
  const summary: RuleEvaluationSummary = { groups: 0, breaching: 0, opened: 0, resolved: 0 };
  const result = await withTimeout(runRuleQuery(deps, rule.query, rule.windowMinutes, now), RULE_TIMEOUT_MS, `Evaluation took longer than ${RULE_TIMEOUT_MS / 1000} s.`);
  const policy = { comparator: rule.comparator, threshold: rule.threshold, noData: rule.noData };
  const stateByKey = new Map(states.map((state) => [state.groupKey, state]));
  const seen = new Map(result.series.map((entry) => [entry.groupKey, entry]));

  // The series to evaluate: what came back, plus groups seen recently or with an open incident (they now
  // have no data). An ungrouped rule always has its one series.
  const keys = new Set<string>(seen.keys());
  if (!result.grouped) keys.add("");
  const mirroredKeys = new Set(Object.keys(current.openIncidents));
  for (const state of states) if (!isStaleGroup(state, now) || mirroredKeys.has(state.groupKey)) keys.add(state.groupKey);

  // The workspace's object is asked for the open incidents only when the mirror has one, or a series
  // breaches now (it may be about to open one, and this re-syncs a mirror that missed one). A rule that is
  // healthy and has nothing open never wakes it.
  const breaching = [...keys].some((key) => evaluateObservation(policy, seen.get(key)?.value ?? null).status === "breached");
  const openIncidents = mirroredKeys.size > 0 || breaching ? await alerts.listOpenIncidentsFor(rule.id) : [];
  const mirrored = Object.fromEntries(openIncidents.map((incident) => [incident.groupKey, incident.id]));
  if (JSON.stringify(mirrored) !== JSON.stringify(current.openIncidents)) await object.syncOpenIncidents(mirrored);
  const incidentByKey = new Map(openIncidents.map((incident) => [incident.groupKey, incident]));
  for (const key of incidentByKey.keys()) keys.add(key);
  // A changed group-by leaves series of the old shape behind; they cannot come back.
  const stale = states.filter((state) => !keys.has(state.groupKey)).map((state) => state.groupKey);

  const source = ruleSource(rule);
  const queueNotification = async (incident: AlertIncident, kind: keyof typeof EVENT_TYPES) => {
    if (kind !== "resolved") await alerts.updateIncident(incident.id, { lastNotifiedAt: now });
    deliveries.push(() => sendNotifications(env, ws, deps, incident, kind, source, rule.destinationIds, now));
  };
  const next: AlertRuleState[] = [];
  for (const key of keys) {
    const entry = seen.get(key);
    const previous = stateByKey.get(key);
    const incident = incidentByKey.get(key) ?? null;
    const groupLabel = entry?.groupLabel ?? previous?.groupLabel ?? incident?.groupLabel ?? null;
    const evaluation = evaluateObservation(policy, entry ? entry.value : null);
    summary.groups++;
    if (evaluation.status === "breached") summary.breaching++;
    const plan = planLifecycle({
      policy: rule,
      evaluation,
      state: previous ?? null,
      openIncident: incident && { openedAt: incident.openedAt, lastNotifiedAt: incident.lastNotifiedAt, acknowledged: incident.acknowledgedAt !== null },
      now,
    });
    next.push({
      ruleId: rule.id,
      groupKey: key,
      groupLabel,
      consecutiveBreaches: plan.state.consecutiveBreaches,
      consecutiveHealthy: plan.state.consecutiveHealthy,
      quietSince: plan.state.quietSince,
      lastStatus: evaluation.status as EvaluationStatus,
      lastValue: evaluation.value,
      lastEvaluatedAt: now,
      lastSeenAt: entry ? now : (previous?.lastSeenAt ?? now),
    });

    if (plan.transition === "opened") {
      const opened = await alerts.openIncident({
        sourceKind: "rule",
        sourceId: rule.id,
        title: rule.name,
        groupKey: key,
        groupLabel,
        severity: rule.severity,
        at: now,
        value: evaluation.value,
        threshold: rule.threshold,
        detail: evaluation.reason,
      });
      await object.setOpenIncident(key, opened.incident.id);
      if (opened.created) {
        summary.opened++;
        record(ws, { type: "incident.opened", resource: { type: "incident", id: opened.incident.id }, data: { incident: opened.incident } });
        await queueNotification(opened.incident, "opened");
      }
    } else if (incident && plan.transition === "continued") {
      await alerts.updateIncident(incident.id, { lastValue: evaluation.value, threshold: rule.threshold });
      if (plan.notify === "renotified") await queueNotification({ ...incident, lastValue: evaluation.value }, "renotified");
    } else if (incident && plan.transition === "resolved") {
      await alerts.updateIncident(incident.id, { lastValue: evaluation.value });
      const resolved = await alerts.resolveIncident(incident.id, { at: now, manual: false, detail: evaluation.reason });
      await object.setOpenIncident(key, null);
      if (resolved) {
        summary.resolved++;
        record(ws, { type: "incident.resolved", resource: { type: "incident", id: resolved.id }, data: { incident: resolved, how: "automatic" } });
        await queueNotification({ ...resolved, lastValue: evaluation.value }, "resolved");
      }
    } else if (incident && evaluation.value !== null) {
      await alerts.updateIncident(incident.id, { lastValue: evaluation.value });
    }
  }
  await object.saveRuleStates(next, stale);
  return summary;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export async function eachWithConcurrency<T>(items: T[], limit: number, run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++] as T;
      await run(item);
    }
  });
  await Promise.all(workers);
}

const errorText = (error: unknown) => String((error as Error)?.message ?? error).slice(0, 500);

// ---------- heartbeats ----------

export async function checkHeartbeat(env: Bindings, ws: AlertWorkspace, deps: AlertDeps, object: AlertStub, monitor: HeartbeatMonitor, now: number): Promise<void> {
  const alerts = ws.stub.alerts;
  const [open] = await alerts.listOpenIncidentsFor(monitor.id);
  const plan = planHeartbeat(monitor, Boolean(open), now);
  if (plan.markDown || plan.clearQuiet) {
    await object.setHeartbeatState({ ...(plan.markDown ? { status: "down" as const } : {}), ...(plan.clearQuiet ? { quietSince: null } : {}) });
  }
  const source = heartbeatSource(monitor);
  let openedIncident = false;
  let resolvedIncident = false;
  if (plan.transition === "opened") {
    const reason = plan.markDown
      ? monitor.lastPingAt
        ? `No ping since ${new Date(monitor.lastPingAt).toISOString()}.`
        : "No ping received since the monitor was created."
      : "The job reported a failure.";
    const opened = await alerts.openIncident({ sourceKind: "heartbeat", sourceId: monitor.id, title: monitor.name, groupKey: "", severity: "critical", at: now, detail: reason });
    if (opened.created) {
      openedIncident = true;
      record(ws, { type: "incident.opened", resource: { type: "incident", id: opened.incident.id }, data: { incident: opened.incident } });
      await notify(env, ws, deps, opened.incident, "opened", source, monitor.destinationIds, now);
    }
  } else if (open && plan.transition === "resolved") {
    const resolved = await alerts.resolveIncident(open.id, { at: now, manual: false, detail: monitor.enabled ? "Pings resumed." : "The monitor was disabled." });
    if (resolved) {
      resolvedIncident = true;
      record(ws, { type: "incident.resolved", resource: { type: "incident", id: resolved.id }, data: { incident: resolved, how: "automatic" } });
      if (monitor.enabled) await notify(env, ws, deps, resolved, "resolved", source, monitor.destinationIds, now);
    }
  }
  record(ws, {
    type: "heartbeat.checked",
    resource: { type: "heartbeat", id: monitor.id },
    data: { heartbeatName: monitor.name, status: plan.markDown ? "down" : monitor.status, lastPingAt: monitor.lastPingAt, opened: openedIncident, resolved: resolvedIncident },
  });
}

// ---------- endpoints ----------

// Checks an endpoint once, records it on its object and moves its incident: enough failures in a row open
// one, enough passes resolve it, with the same lifecycle as a rule's series.
export async function checkEndpoint(
  env: Bindings,
  ws: AlertWorkspace,
  deps: AlertDeps,
  object: AlertStub,
  current: Extract<AlertState, { kind: "endpoint" }>,
  now: number,
): Promise<void> {
  const { endpoint } = current;
  const alerts = ws.stub.alerts;
  const result = await probe(endpoint, now, deps.fetch);
  // As with rules, a healthy endpoint with nothing open never wakes the workspace's object.
  const [open] = Object.keys(current.openIncidents).length > 0 || !result.ok ? await alerts.listOpenIncidentsFor(endpoint.id) : [];
  const reason = result.ok ? "Every condition holds." : failureReason(result);
  const plan = planLifecycle({
    policy: { consecutiveBreaches: endpoint.failureThreshold, consecutiveHealthy: endpoint.successThreshold, renotifyMinutes: endpoint.renotifyMinutes },
    evaluation: { status: result.ok ? "healthy" : "breached", value: null, reason, fromNoData: false },
    state: current.states[0] ?? null,
    openIncident: open ? { openedAt: open.openedAt, lastNotifiedAt: open.lastNotifiedAt, acknowledged: open.acknowledgedAt !== null } : null,
    now,
  });
  // Recorded twice, or turned off or deleted while it was being called: nothing to open.
  if (!(await object.recordCheck(result, plan.state))) return;

  const source = endpointSource(endpoint, result.ok ? null : reason);
  if (plan.transition === "opened") {
    const opened = await alerts.openIncident({ sourceKind: "endpoint", sourceId: endpoint.id, title: endpoint.name, groupKey: "", severity: "critical", at: now, detail: reason });
    await object.setOpenIncident("", opened.incident.id);
    if (opened.created) {
      record(ws, { type: "incident.opened", resource: { type: "incident", id: opened.incident.id }, data: { incident: opened.incident } });
      await notify(env, ws, deps, opened.incident, "opened", source, endpoint.destinationIds, now);
    }
  } else if (open && plan.notify === "renotified") {
    await notify(env, ws, deps, open, "renotified", source, endpoint.destinationIds, now);
  } else if (open && plan.transition === "resolved") {
    const resolved = await alerts.resolveIncident(open.id, { at: now, manual: false, detail: reason });
    await object.setOpenIncident("", null);
    if (resolved) {
      record(ws, { type: "incident.resolved", resource: { type: "incident", id: resolved.id }, data: { incident: resolved, how: "automatic" } });
      await notify(env, ws, deps, resolved, "resolved", source, endpoint.destinationIds, now);
    }
  } else if (!open && Object.keys(current.openIncidents).length > 0) await object.setOpenIncident("", null);
}

// ---------- one alert ----------

export interface AlertRun {
  workspaceId: string;
  alertId: string;
  kind: AlertKind;
  at: number;
}

export type AlertOutcome = "evaluated" | "failed" | "skipped" | "removed";

// Runs one alert. A workspace that is gone removes the alert's object (its schedule stops); an alert that
// is not configured or of another kind does nothing; a rule's failure is recorded on it.
export async function runAlert(env: Bindings, run: AlertRun, deps?: AlertDeps): Promise<AlertOutcome> {
  const object = getAlertStub(env, run.workspaceId, run.alertId);
  const ws = await alertWorkspace(env, run.workspaceId);
  if (!ws) {
    await object.remove();
    return "removed";
  }
  const state = await object.getState();
  if (!state || state.kind !== run.kind || state.workspaceId !== ws.id) return "skipped";
  const using = deps ?? defaultDeps(env, ws.id);
  // Everything the run did is sent as one batch of internal events at the end, whatever happened.
  ws.events = [];
  try {
    if (state.kind === "heartbeat") {
      await checkHeartbeat(env, ws, using, object, state.heartbeat, run.at);
      await object.recordEvaluation({ at: run.at, error: null });
      return "evaluated";
    }
    if (state.kind === "endpoint") {
      if (!state.endpoint.enabled) return "skipped";
      await checkEndpoint(env, ws, using, object, state, run.at);
      return "evaluated";
    }
    if (!state.rule.enabled) return "skipped";
    const { rule } = state;
    const started = Date.now();
    const evaluated = (ok: boolean, summary: RuleEvaluationSummary | null, error: string | null) =>
      record(ws, {
        type: "alert_rule.evaluated",
        resource: { type: "alert_rule", id: rule.id },
        data: {
          ruleName: rule.name,
          manual: false,
          ok,
          groups: summary?.groups ?? 0,
          breaching: summary?.breaching ?? 0,
          opened: summary?.opened ?? 0,
          resolved: summary?.resolved ?? 0,
          durationMs: Date.now() - started,
          error,
        },
      });
    const deliveries: Delivery[] = [];
    try {
      const summary = await evaluateRule(env, ws, using, object, state, run.at, deliveries);
      await object.recordEvaluation({ at: run.at, error: null });
      evaluated(true, summary, null);
      return "evaluated";
    } catch (error) {
      logger.warn("Alert rule evaluation failed", { workspaceId: ws.id, ruleId: rule.id, error: errorText(error) });
      await object.recordEvaluation({ at: run.at, error: errorText(error) }).catch(() => {});
      evaluated(false, null, errorText(error));
      return "failed";
    } finally {
      // Also after a failure: an incident opened before it is not opened, or notified, a second time.
      await eachWithConcurrency(deliveries, DELIVERY_CONCURRENCY, (send) =>
        send().catch((error) => logger.warn("Alert notification failed", { workspaceId: ws.id, ruleId: rule.id, error: errorText(error) })),
      );
    }
  } finally {
    if (ws.events.length) await emitSystemEvents(env, ws.events);
  }
}

export type { AlertTickMessage };

// A rule's or endpoint's tick older than this is dropped: its next tick runs soon enough. A heartbeat's is not, since it is
// queued once, when a ping is missed or comes in.
export const STALE_TICK_MS = 5 * 60_000;
export const TICK_CONCURRENCY = 8;
const DELIVERY_CONCURRENCY = 10;

const isTick = (body: unknown): body is AlertTickMessage => {
  const tick = body as AlertTickMessage;
  return (
    typeof body === "object" &&
    body !== null &&
    typeof tick.workspaceId === "string" &&
    typeof tick.alertId === "string" &&
    (tick.kind === "rule" || tick.kind === "heartbeat" || tick.kind === "endpoint") &&
    typeof tick.at === "number"
  );
};

// The consumer of the loglane-alerts queue. Messages for the same alert in one batch run once, at the
// latest `at`; a malformed or stale message is acked; an alert whose run fails as a whole (an object or
// D1 unreachable) is retried. A rule's own error is recorded on it and acked.
export async function consumeAlertTicks(
  env: Bindings,
  messages: readonly Pick<Message<unknown>, "body" | "ack" | "retry">[],
  options: { now?: number; deps?: (workspaceId: string) => AlertDeps } = {},
): Promise<void> {
  const now = options.now ?? Date.now();
  const byAlert = new Map<string, { run: AlertRun; messages: Pick<Message<unknown>, "ack" | "retry">[] }>();
  for (const message of messages) {
    if (!isTick(message.body)) {
      logger.warn("Malformed alert tick", { body: message.body });
      message.ack();
      continue;
    }
    const { workspaceId, alertId, kind, at } = message.body;
    const key = `${workspaceId}:${alertId}`;
    const entry = byAlert.get(key) ?? { run: { workspaceId, alertId, kind, at: 0 }, messages: [] };
    entry.run.at = Math.max(entry.run.at, at);
    entry.messages.push(message);
    byAlert.set(key, entry);
  }
  await eachWithConcurrency([...byAlert.values()], TICK_CONCURRENCY, async ({ run, messages: group }) => {
    if (now - run.at > STALE_TICK_MS) {
      if (run.kind !== "heartbeat") {
        for (const message of group) message.ack();
        return;
      }
      run.at = now;
    }
    try {
      await runAlert(env, run, options.deps?.(run.workspaceId));
      for (const message of group) message.ack();
    } catch (error) {
      logger.warn("Alert tick failed", { workspaceId: run.workspaceId, alertId: run.alertId, error: errorText(error) });
      for (const message of group) message.retry();
    }
  });
}
