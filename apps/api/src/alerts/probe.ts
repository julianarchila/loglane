import { readBoundedBody } from "@loglane/core/bounded-body";
import { type CheckObservation, conditionsHold, evaluateCondition, needsBody } from "@loglane/core/endpoint-conditions";
import type { EndpointResult } from "@loglane/durable-alerts/operations/alert";
import type { EndpointDefinition } from "@loglane/durable-workspaces/operations/alerts";

// One check of an endpoint: call it, and compare the answer with its conditions. It never throws: no
// answer is a failed check.

export type ProbeTarget = Pick<EndpointDefinition, "url" | "method" | "conditions" | "conditionCombination" | "timeoutSeconds">;

const MAX_BODY_BYTES = 256 * 1024;

export async function probe(target: ProbeTarget, at: number, fetcher: typeof fetch = fetch): Promise<EndpointResult> {
  const seen: CheckObservation = { status: 0, connected: false, responseTimeMs: 0, body: "" };
  let error: string | null = null;
  const started = Date.now();
  try {
    const response = await fetcher(target.url, {
      method: target.method,
      headers: { "user-agent": "loglane-status" },
      // A cached answer says nothing about the endpoint now.
      cache: "no-store",
      signal: AbortSignal.timeout(target.timeoutSeconds * 1000),
    });
    seen.responseTimeMs = Date.now() - started;
    seen.status = response.status;
    seen.connected = true;
    if (needsBody(target.conditions)) {
      const body = await readBoundedBody(response, MAX_BODY_BYTES);
      if (body) seen.body = new TextDecoder().decode(body);
      else error = `The body is larger than ${MAX_BODY_BYTES / 1024} KB.`;
    } else await response.body?.cancel().catch(() => {});
  } catch (cause) {
    if (!seen.connected) seen.responseTimeMs = Date.now() - started;
    const name = (cause as Error)?.name;
    error = name === "TimeoutError" || name === "AbortError" ? `No answer within ${target.timeoutSeconds} s.` : String((cause as Error)?.message ?? cause).slice(0, 300);
  }
  const conditions = target.conditions.map((condition) => evaluateCondition(condition, seen));
  return { at, ok: error === null && conditionsHold(conditions, target.conditionCombination), status: seen.status, responseTimeMs: seen.responseTimeMs, error, conditions };
}

// Why a check failed, in one line for the incident's timeline and notifications.
export function failureReason(result: EndpointResult): string {
  if (result.error) return result.error;
  return result.conditions
    .filter((condition) => !condition.ok)
    .map(({ condition, actual }) => `${condition} (was ${actual === "" ? "empty" : actual})`)
    .join("; ")
    .slice(0, 500);
}
