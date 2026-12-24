import { type ConditionParts, partsProblem, readCondition, writeCondition } from "@loglane/core/endpoint-condition-builder";
import { conditionProblem, MAX_CONDITIONS } from "@loglane/core/endpoint-conditions";
import type { Endpoint, EndpointDraft, EndpointTarget } from "./alerts-types";

// The endpoint form's draft, in the steps of its modal, and what each step still needs.

// One line of the condition builder. `text` is the condition as it was saved, kept until the line is edited so
// that saving an endpoint never rewrites it; without `parts` the builder cannot show it, and it is edited as text.
export interface ConditionRow {
  key: number;
  parts: ConditionParts | null;
  text: string | null;
}

let lastKey = 0;
export const newRow = (parts: ConditionParts): ConditionRow => ({ key: ++lastKey, parts, text: null });
export const toRows = (conditions: string[]): ConditionRow[] => conditions.map((text) => ({ key: ++lastKey, parts: readCondition(text), text }));
export const rowText = (row: ConditionRow): string => row.text ?? (row.parts ? writeCondition(row.parts) : "");
const rowProblem = (row: ConditionRow) => (row.text === null && row.parts ? partsProblem(row.parts) : conditionProblem(rowText(row)));

export function conditionsProblem(rows: ConditionRow[]): string | null {
  if (!rows.length) return "Add a condition.";
  if (rows.length > MAX_CONDITIONS) return `At most ${MAX_CONDITIONS} conditions.`;
  for (const row of rows) {
    const problem = rowProblem(row);
    if (problem) return problem;
  }
  return null;
}

export type EndpointForm = Omit<EndpointDraft, "conditions"> & { conditions: ConditionRow[] };

export function toForm(endpoint: Endpoint | null): EndpointForm {
  return {
    name: endpoint?.name ?? "",
    group: endpoint?.group ?? "",
    url: endpoint?.url ?? "",
    method: endpoint?.method ?? "GET",
    timeoutSeconds: endpoint?.timeoutSeconds ?? 10,
    conditions: toRows(endpoint?.conditions ?? ["[STATUS] == 200"]),
    conditionCombination: endpoint?.conditionCombination ?? "and",
    intervalSeconds: endpoint?.intervalSeconds ?? 60,
    failureThreshold: endpoint?.failureThreshold ?? 3,
    successThreshold: endpoint?.successThreshold ?? 2,
    renotifyMinutes: endpoint?.renotifyMinutes ?? 60,
    destinationIds: [...(endpoint?.destinationIds ?? [])],
    enabled: endpoint?.enabled ?? true,
  };
}

export const toTarget = (form: EndpointForm): EndpointTarget => ({
  url: form.url.trim(),
  method: form.method,
  conditions: form.conditions.map(rowText),
  conditionCombination: form.conditionCombination,
  timeoutSeconds: form.timeoutSeconds,
});
export const toDraft = (form: EndpointForm): EndpointDraft => ({ ...form, ...toTarget(form), name: form.name.trim(), group: form.group.trim() });

const within = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max;

export function requestProblem(form: EndpointForm): string | null {
  if (!/^https?:\/\/[^\s/]+/i.test(form.url.trim())) return "Enter an http or https URL.";
  if (!within(form.timeoutSeconds, 1, 30)) return "The timeout must be 1 to 30 seconds.";
  return null;
}

export function detailsProblem(form: EndpointForm): string | null {
  if (!form.name.trim()) return "Give it a name.";
  if (!within(form.intervalSeconds, 30, 86_400)) return "Checks must be 30 to 86400 seconds apart.";
  if (!within(form.failureThreshold, 1, 60) || !within(form.successThreshold, 1, 60)) return "Checks in a row must be 1 to 60.";
  if (!within(form.renotifyMinutes, 0, 10_080)) return "Reminders must be 0 to 10080 minutes apart.";
  return null;
}
