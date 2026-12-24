import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { Exception } from "@loglane/core";
import type { EndpointView } from "@loglane/durable-alerts/operations/alert";
import { checkConditions, checkEndpointUrl, DEFAULT_CONDITIONS } from "@loglane/durable-workspaces/operations/endpoints";
import { zCreateEndpoint, zEditEndpoint, zEndpoint, zEndpointDetail, zEndpointResult, zTestEndpoint } from "@loglane/durable-workspaces/zod/endpoints";
import { PermissionScopes } from "@loglane/store/permissions";
import type { Context } from "hono";
import { configureEndpoint, endpointWithState, removeAlert } from "../alerts/objects";
import { probe } from "../alerts/probe";
import { runAlert } from "../alerts/scheduler";
import { changedFields, emitEvent, emitEvents } from "../events";
import { actorId, workspaceStub } from "../workspace";
import { conflict, depsFor, removedIncidents } from "./alerts";
import { body, errors, json, ok, workspaceAnd, workspaceParam } from "./openapi";
import type { RouteAuth, RouteEnv } from "./types";

// The Status page: HTTP endpoints checked on a schedule, under /api/v1/alerts/{workspaceId}/endpoints and
// the alerts scopes. Their incidents and destinations are the ones rules and heartbeats use.

// The bars a card draws, and the checks the detail panel lists.
const LIST_RESULTS = 50;
const DETAIL_RESULTS = 100;

const toApi = ({ endpoint, results, uptime }: EndpointView): z.infer<typeof zEndpoint> => ({ ...endpoint, results, uptime });

const toHours = ({ hours }: EndpointView) =>
  hours.map((entry) => ({
    hour: entry.hour,
    checks: entry.checks,
    passed: entry.passed,
    avgResponseTimeMs: entry.responses ? Math.round(entry.responseTimeSum / entry.responses) : null,
    maxResponseTimeMs: entry.responseTimeMax,
  }));

export function registerEndpointRoutes(app: OpenAPIHono<RouteEnv>, { authorize }: Pick<RouteAuth, "authorize">) {
  const canRead = [authorize([PermissionScopes.ALERTS_READ])];
  const canWrite = [authorize([PermissionScopes.ALERTS_WRITE])];
  const canDelete = [authorize([PermissionScopes.ALERTS_DELETE])];
  const idParam = workspaceAnd({ id: z.string().min(1).max(128) });
  const security = [{ apiKey: [] }];
  const tags = ["Alerts"];
  const workspaceId = (c: Context<RouteEnv>) => c.get("workspace").id;

  const find = async (c: Context<RouteEnv>, id: string) => {
    const endpoint = await workspaceStub(c).endpoints.getEndpoint(id);
    if (!endpoint) throw new Exception(`No endpoint ${id}.`, 404);
    return endpoint;
  };

  app.openapi(
    createRoute({
      operationId: "alerts.endpoints.list",
      method: "get",
      path: "/api/v1/alerts/{workspaceId}/endpoints",
      middleware: canRead,
      tags,
      summary: "List the Status page's endpoints with their latest checks and uptime",
      security,
      request: { params: workspaceParam },
      responses: { 200: json(z.object({ endpoints: z.array(zEndpoint) }), "Endpoints"), ...errors },
    }),
    async (c) => {
      const definitions = await workspaceStub(c).endpoints.listEndpoints();
      // Each endpoint's checks are in its own object: asked in parallel, as the rules' states are.
      const views = await Promise.all(definitions.map((endpoint) => endpointWithState(c.env, workspaceId(c), endpoint, { results: LIST_RESULTS, hours: false })));
      return c.json({ endpoints: views.map(toApi) }, 200);
    },
  );

  app.openapi(
    createRoute({
      operationId: "alerts.endpoints.get",
      method: "get",
      path: "/api/v1/alerts/{workspaceId}/endpoints/{id}",
      middleware: canRead,
      tags,
      summary: "Get an endpoint, its latest checks and 30 days of hourly totals",
      security,
      request: { params: idParam },
      responses: { 200: json(zEndpointDetail, "Endpoint"), ...errors },
    }),
    async (c) => {
      const endpoint = await find(c, c.req.valid("param").id);
      const view = await endpointWithState(c.env, workspaceId(c), endpoint, { results: DETAIL_RESULTS, hours: true });
      return c.json({ endpoint: toApi(view), hours: toHours(view) }, 200);
    },
  );

  app.openapi(
    createRoute({
      operationId: "alerts.endpoints.create",
      method: "post",
      path: "/api/v1/alerts/{workspaceId}/endpoints",
      middleware: canWrite,
      tags,
      summary: "Add an endpoint to the Status page",
      description: "It is checked straight away, then every `intervalSeconds`. Without `conditions` it is up while its status is below 400.",
      security,
      request: { params: workspaceParam, ...body(zCreateEndpoint) },
      responses: { 201: json(zEndpoint, "Endpoint"), ...errors },
    }),
    async (c) => {
      const endpoint = await workspaceStub(c).endpoints.createEndpoint({ ...c.req.valid("json"), createdBy: actorId(c) });
      await configureEndpoint(c.env, workspaceId(c), endpoint);
      void emitEvent(c, { type: "endpoint.created", resource: { type: "endpoint", id: endpoint.id }, data: { endpoint } });
      return c.json(toApi(await endpointWithState(c.env, workspaceId(c), endpoint, { results: LIST_RESULTS, hours: false })), 201);
    },
  );

  app.openapi(
    createRoute({
      operationId: "alerts.endpoints.update",
      method: "patch",
      path: "/api/v1/alerts/{workspaceId}/endpoints/{id}",
      middleware: canWrite,
      tags,
      summary: "Change an endpoint",
      description: "`version` is the version the change is based on; a stale version gets a 409.",
      security,
      request: { params: idParam, ...body(zEditEndpoint) },
      responses: { 200: json(zEndpoint, "Endpoint"), ...errors, ...conflict },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      const input = c.req.valid("json");
      const before = await find(c, id);
      const open = input.enabled === false ? await workspaceStub(c).alerts.listOpenIncidentsFor(id) : [];
      const endpoint = await workspaceStub(c).endpoints.updateEndpoint(id, { ...input, editedBy: actorId(c) });
      await configureEndpoint(c.env, workspaceId(c), endpoint);
      void emitEvents(c, [
        { type: "endpoint.updated", resource: { type: "endpoint", id }, data: { endpoint, changes: changedFields(before, endpoint) } },
        ...removedIncidents(open),
      ]);
      return c.json(toApi(await endpointWithState(c.env, workspaceId(c), endpoint, { results: LIST_RESULTS, hours: false })), 200);
    },
  );

  app.openapi(
    createRoute({
      operationId: "alerts.endpoints.delete",
      method: "delete",
      path: "/api/v1/alerts/{workspaceId}/endpoints/{id}",
      middleware: canDelete,
      tags,
      summary: "Delete an endpoint and its check history",
      description: "Its open incident is resolved; past incidents are kept.",
      security,
      request: { params: idParam },
      responses: { 200: ok, ...errors },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      const endpoint = await find(c, id);
      const open = await workspaceStub(c).alerts.listOpenIncidentsFor(id);
      await workspaceStub(c).endpoints.deleteEndpoint(id, actorId(c));
      await removeAlert(c.env, workspaceId(c), id);
      void emitEvents(c, [{ type: "endpoint.deleted", resource: { type: "endpoint", id }, data: { endpoint } }, ...removedIncidents(open)]);
      return c.json({ ok: true as const }, 200);
    },
  );

  app.openapi(
    createRoute({
      operationId: "alerts.endpoints.check",
      method: "post",
      path: "/api/v1/alerts/{workspaceId}/endpoints/{id}/check",
      middleware: canWrite,
      tags,
      summary: "Check an endpoint now",
      description: "Counts like a scheduled check: it is recorded, and can open or resolve an incident.",
      security,
      request: { params: idParam },
      responses: { 200: json(zEndpoint, "Endpoint"), ...errors },
    }),
    async (c) => {
      const endpoint = await find(c, c.req.valid("param").id);
      if (!endpoint.enabled) throw new Exception("This endpoint is disabled. Enable it to check it.", 409, { code: "disabled" });
      // Its object may never have been configured; reading it does that.
      await endpointWithState(c.env, workspaceId(c), endpoint, { results: 1, hours: false });
      await runAlert(c.env, { workspaceId: workspaceId(c), alertId: endpoint.id, kind: "endpoint", at: Date.now() }, depsFor(c));
      return c.json(toApi(await endpointWithState(c.env, workspaceId(c), endpoint, { results: LIST_RESULTS, hours: false })), 200);
    },
  );

  app.openapi(
    createRoute({
      operationId: "alerts.endpoints.test",
      method: "post",
      path: "/api/v1/alerts/{workspaceId}/endpoints/test",
      middleware: canWrite,
      tags,
      summary: "Try an endpoint without saving it",
      security,
      request: { params: workspaceParam, ...body(zTestEndpoint) },
      responses: { 200: json(zEndpointResult, "Result"), ...errors },
    }),
    async (c) => {
      const input = c.req.valid("json");
      const target = {
        url: checkEndpointUrl(input.url),
        method: input.method ?? "GET",
        conditions: checkConditions(input.conditions ?? DEFAULT_CONDITIONS),
        conditionCombination: input.conditionCombination ?? "and",
        timeoutSeconds: input.timeoutSeconds ?? 10,
      };
      return c.json(await probe(target, Date.now(), depsFor(c).fetch), 200);
    },
  );
}
