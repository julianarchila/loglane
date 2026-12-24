import { Exception, newId } from "@loglane/core";
import { type ConditionCombination, conditionProblem, MAX_CONDITIONS } from "@loglane/core/endpoint-conditions";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { EndpointDefinition, EndpointMonitorRow } from "../models/alerts";
import { type EndpointMethod, endpointMonitors } from "../schemas/alerts";
import { getDrizzleClient, type StoreEnv } from "../store";
import { assertDestinationsExist, bounded, resolveSourceIncidents, stringList } from "./alerts";
import { disabledAtOnCreate, disabledAtOnUpdate, notFound, versionConflict, withoutSoftDelete } from "./versioned";

// The endpoints on the Status page: what to call, how often and what it must answer. Deleted softly, like
// rules and heartbeats; the caller keeps the endpoint's DurableAlert in step.

export const DEFAULT_CONDITIONS = ["[STATUS] < 400"];
export const MIN_INTERVAL_SECONDS = 30;
// Each endpoint is an object that wakes on its own schedule, and the list asks every one of them.
export const MAX_ENDPOINTS = 100;

export interface EndpointInput {
  name: string;
  group?: string;
  url: string;
  method?: EndpointMethod;
  conditions?: string[];
  conditionCombination?: ConditionCombination;
  intervalSeconds?: number;
  timeoutSeconds?: number;
  failureThreshold?: number;
  successThreshold?: number;
  renotifyMinutes?: number;
  destinationIds?: string[];
  enabled?: boolean;
}

const live = isNull(endpointMonitors.deletedAt);

const toEndpoint = (row: EndpointMonitorRow): EndpointDefinition => ({
  ...withoutSoftDelete(row),
  enabled: row.disabledAt === null,
  conditions: stringList(row.conditions),
  destinationIds: stringList(row.destinationIds),
});

export function checkEndpointUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Exception("Enter a full URL, starting with https:// or http://.", 400);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Exception("Only http:// and https:// endpoints can be checked.", 400);
  // The URL is shown to everyone who can see the Status page.
  if (url.username || url.password) throw new Exception("Leave the username and password out of the URL.", 400);
  return url.toString();
}

export function checkConditions(conditions: string[]): string[] {
  const list = conditions.map((condition) => condition.trim()).filter(Boolean);
  if (list.length === 0) throw new Exception("Add at least one condition.", 400);
  if (list.length > MAX_CONDITIONS) throw new Exception(`An endpoint has at most ${MAX_CONDITIONS} conditions.`, 400);
  for (const condition of list) {
    const problem = conditionProblem(condition);
    if (problem) throw new Exception(`${condition}: ${problem}`, 400, { code: "invalid_condition" });
  }
  return list;
}

function checkNumbers(input: Partial<EndpointInput>) {
  if (input.intervalSeconds !== undefined) bounded("intervalSeconds", input.intervalSeconds, MIN_INTERVAL_SECONDS, 86_400);
  if (input.timeoutSeconds !== undefined) bounded("timeoutSeconds", input.timeoutSeconds, 1, 30);
  if (input.failureThreshold !== undefined) bounded("failureThreshold", input.failureThreshold, 1, 60);
  if (input.successThreshold !== undefined) bounded("successThreshold", input.successThreshold, 1, 60);
  if (input.renotifyMinutes !== undefined) bounded("renotifyMinutes", input.renotifyMinutes, 0, 10_080);
}

export async function listEndpoints(env: StoreEnv): Promise<EndpointDefinition[]> {
  const rows = await getDrizzleClient(env).select().from(endpointMonitors).where(live).orderBy(asc(endpointMonitors.group), asc(endpointMonitors.name));
  return rows.map(toEndpoint);
}

export async function getEndpoint(env: StoreEnv, id: string): Promise<EndpointDefinition | null> {
  const [row] = await getDrizzleClient(env)
    .select()
    .from(endpointMonitors)
    .where(and(eq(endpointMonitors.id, id), live))
    .limit(1);
  return row ? toEndpoint(row) : null;
}

export async function createEndpoint(env: StoreEnv, input: EndpointInput & { createdBy?: string | null }): Promise<EndpointDefinition> {
  checkNumbers(input);
  const url = checkEndpointUrl(input.url);
  const conditions = checkConditions(input.conditions ?? DEFAULT_CONDITIONS);
  const destinationIds = await assertDestinationsExist(env, input.destinationIds ?? []);
  if ((await listEndpoints(env)).length >= MAX_ENDPOINTS) throw new Exception(`A workspace has at most ${MAX_ENDPOINTS} endpoints.`, 400);
  const now = Date.now();
  const [row] = await getDrizzleClient(env)
    .insert(endpointMonitors)
    .values({
      id: newId("endpoint"),
      name: input.name,
      group: input.group ?? "",
      url,
      method: input.method ?? "GET",
      conditions,
      conditionCombination: input.conditionCombination ?? "and",
      intervalSeconds: input.intervalSeconds ?? 60,
      timeoutSeconds: input.timeoutSeconds ?? 10,
      failureThreshold: input.failureThreshold ?? 3,
      successThreshold: input.successThreshold ?? 2,
      renotifyMinutes: input.renotifyMinutes ?? 60,
      destinationIds,
      disabledAt: disabledAtOnCreate(input.enabled, now),
      createdBy: input.createdBy ?? null,
      lastEditedBy: input.createdBy ?? null,
      createdAt: now,
      updatedAt: now,
      version: 1,
    })
    .returning();
  return toEndpoint(row as EndpointMonitorRow);
}

export async function updateEndpoint(env: StoreEnv, id: string, input: Partial<EndpointInput> & { version: number; editedBy?: string | null }): Promise<EndpointDefinition> {
  checkNumbers(input);
  const { version, url, conditions, destinationIds, enabled, editedBy, ...rest } = input;
  const now = Date.now();
  const set: Partial<typeof endpointMonitors.$inferInsert> = { ...rest, updatedAt: now };
  if (url !== undefined) set.url = checkEndpointUrl(url);
  if (conditions !== undefined) set.conditions = checkConditions(conditions);
  if (destinationIds !== undefined) set.destinationIds = await assertDestinationsExist(env, destinationIds);
  if (editedBy !== undefined) set.lastEditedBy = editedBy;
  const disabledAt = disabledAtOnUpdate(enabled, endpointMonitors.disabledAt, now);
  const [row] = await getDrizzleClient(env)
    .update(endpointMonitors)
    .set({ ...set, ...(disabledAt === undefined ? {} : { disabledAt }), version: sql`${endpointMonitors.version} + 1` })
    .where(and(eq(endpointMonitors.id, id), eq(endpointMonitors.version, version), live))
    .returning();
  if (!row) {
    const current = await getEndpoint(env, id);
    if (!current) throw notFound("endpoint", id);
    throw versionConflict("endpoint", id, current.version);
  }
  // A disabled endpoint is not checked, so its open incident could never resolve on its own.
  if (enabled === false) await resolveSourceIncidents(env, id, "endpoint disabled", "The endpoint was disabled.");
  return toEndpoint(row);
}

export async function deleteEndpoint(env: StoreEnv, id: string, deletedBy?: string | null): Promise<void> {
  const rows = await getDrizzleClient(env)
    .update(endpointMonitors)
    .set({ deletedAt: Date.now(), deletedBy: deletedBy ?? null, ...(deletedBy !== undefined && { lastEditedBy: deletedBy }) })
    .where(and(eq(endpointMonitors.id, id), live))
    .returning({ id: endpointMonitors.id });
  if (rows.length === 0) throw notFound("endpoint", id);
  await resolveSourceIncidents(env, id, "endpoint deleted", "The endpoint was deleted.");
}
