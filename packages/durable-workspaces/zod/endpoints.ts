import { z } from "@hono/zod-openapi";
import { CONDITION_COMBINATIONS } from "@loglane/core/endpoint-conditions";
import { ENDPOINT_METHODS, HEARTBEAT_STATUSES } from "../schemas/alerts";

const fields = {
  name: z.string().trim().min(1).max(120),
  group: z.string().trim().max(60).optional().openapi({ description: "The heading it sits under on the Status page." }),
  url: z.string().trim().min(1).max(2048),
  method: z.enum(ENDPOINT_METHODS).optional(),
  conditions: z
    .array(z.string().max(300))
    .max(20)
    .optional()
    .openapi({
      description: "What the answer must meet for the endpoint to be up, in Gatus's syntax: `[STATUS] == 200`, `[RESPONSE_TIME] < 500`, `[BODY].status == UP`.",
      example: ["[STATUS] == 200"],
    }),
  conditionCombination: z.enum(CONDITION_COMBINATIONS).optional().openapi({ description: "`and`: every condition must hold (the default). `or`: one is enough." }),
  intervalSeconds: z.number().int().min(30).max(86_400).optional(),
  timeoutSeconds: z.number().int().min(1).max(30).optional(),
  failureThreshold: z.number().int().min(1).max(60).optional().openapi({ description: "Failed checks in a row that open an incident." }),
  successThreshold: z.number().int().min(1).max(60).optional().openapi({ description: "Passed checks in a row that resolve it." }),
  renotifyMinutes: z.number().int().min(0).max(10_080).optional().openapi({ description: "0 disables reminders." }),
  destinationIds: z.array(z.string().min(1).max(128)).max(20).optional(),
  enabled: z.boolean().optional(),
};

export const zCreateEndpoint = z.object(fields).openapi("CreateEndpoint");
export const zEditEndpoint = z.object({ ...fields, name: fields.name.optional(), url: fields.url.optional(), version: z.number().int().min(1) }).openapi("EditEndpoint");
export const zTestEndpoint = z
  .object({ url: fields.url, method: fields.method, conditions: fields.conditions, conditionCombination: fields.conditionCombination, timeoutSeconds: fields.timeoutSeconds })
  .openapi("TestEndpoint");

export const zEndpointResult = z
  .object({
    at: z.number(),
    ok: z.boolean(),
    status: z.number().openapi({ description: "The HTTP status; 0 when no response came." }),
    responseTimeMs: z.number(),
    error: z.string().nullable(),
    conditions: z.array(z.object({ condition: z.string(), ok: z.boolean(), actual: z.string().nullable() })),
  })
  .openapi("EndpointResult");

const uptime = z.number().nullable().openapi({ description: "The share of checks that passed, 0 to 1; null without checks." });

export const zEndpoint = z
  .object({
    id: z.string(),
    name: z.string(),
    group: z.string(),
    url: z.string(),
    method: z.enum(ENDPOINT_METHODS),
    conditions: z.array(z.string()),
    conditionCombination: z.enum(CONDITION_COMBINATIONS),
    intervalSeconds: z.number(),
    timeoutSeconds: z.number(),
    failureThreshold: z.number(),
    successThreshold: z.number(),
    renotifyMinutes: z.number(),
    destinationIds: z.array(z.string()),
    enabled: z.boolean(),
    disabledAt: z.number().nullable(),
    status: z.enum(HEARTBEAT_STATUSES).openapi({ description: "How the last check went; pending before the first." }),
    lastCheckedAt: z.number().nullable(),
    results: z.array(zEndpointResult).openapi({ description: "The latest checks, oldest first." }),
    uptime: z.object({ day: uptime, week: uptime, month: uptime }),
    createdBy: z.string().nullable(),
    lastEditedBy: z.string().nullable(),
    createdAt: z.number(),
    updatedAt: z.number(),
    version: z.number(),
  })
  .openapi("Endpoint");

export const zEndpointDetail = z
  .object({
    endpoint: zEndpoint,
    hours: z
      .array(z.object({ hour: z.number(), checks: z.number(), passed: z.number(), avgResponseTimeMs: z.number().nullable(), maxResponseTimeMs: z.number() }))
      .openapi({ description: "Checks per hour over the last 30 days, oldest first; hours without checks are left out." }),
  })
  .openapi("EndpointDetail");
