import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { Scalar } from "@scalar/hono-api-reference";
import { HTTPException } from "hono/http-exception";
import { Exception } from "@loglane/core";
import * as logger from "@loglane/core/logger";
import { countTelemetryTokens } from "@loglane/store/telemetry-tokens";
import { listApiKeys } from "@loglane/store/api-keys";
import { PermissionScopes } from "@loglane/store/permissions";
import { except } from "hono/combine";
import { cors } from "hono/cors";
import { prettyJSON } from "hono/pretty-json";
import { authenticate, sessionOnly } from "./middleware/authenticate";
import { authorize } from "./middleware/authorize";
import { rateLimit } from "./middleware/rate-limit";
import { logRequest, requestContext, tagRoute } from "./middleware/request-context";
import { registerWorkspaceRoutes } from "./routes/workspaces";
import { workspaceParam } from "./routes/openapi";
import { workspaceStub } from "./workspace";
import { listRetentionRuns } from "@loglane/store/retention";
import { readTelemetryIngestedAt } from "@loglane/telemetry/ingestion-signal";
import { version } from "../package.json";
import type { Bindings, Variables } from "./bindings";
import { WaeSqlClient } from "./engine/clients";
import { assertQueryStoreConfigured, engineDeps } from "./engine/deps";
import { runKeys, runValues } from "./engine/run-keys";
import { runOutliers } from "./engine/outliers";
import { runPatternTokens } from "./engine/pattern-tokens";
import { runQuery } from "./engine/run-query";
import { runSql } from "./engine/run-sql";
import { SQL_COLUMNS } from "./engine/user-sql";
import { MAX_TIMEFRAME_DAYS } from "./engine/validate";
import { INGESTION_STATS_WINDOWS, type IngestionStatsRange, type IngestionStatsWindow, ingestionStats, MAX_CUSTOM_RANGE_MS } from "./ingestion-stats";
import { registerSetupRoute } from "./setup";
import { registerLibraryRoutes } from "./library-routes";
import { registerAiRoutes } from "./routes/ai";
import { registerAlertsRoutes } from "./routes/alerts";
import { authProviders, registerAuthRoutes } from "./routes/auth";
import { CLI_OPEN_PATHS, registerCliSessionRoutes } from "./routes/cli-sessions";
import { registerDatasetsRoutes } from "./routes/datasets";
import { registerIssuesRoutes } from "./routes/issues";
import { registerMarkersRoutes } from "./routes/markers";
import { registerEventRoutes } from "./routes/events";
import { registerServicesRoutes } from "./routes/services";
import { registerSharesRoutes } from "./routes/shares";
import { registerSnapshotsRoutes } from "./routes/snapshots";
import { registerSourceMapsRoutes } from "./routes/source-maps";
import type { RouteAuth } from "./routes/types";
import { handleMcp } from "./mcp";
import { trackQuery } from "./query-events";
import { mcpContext } from "./mcp-host";
import { retentionDays } from "./retention";
import {
  KeyItemSchema,
  KeysBodySchema,
  OutliersBodySchema,
  OutliersResultSchema,
  PatternTokensBodySchema,
  PatternTokensResultSchema,
  QueryBodySchema,
  QueryResultSchema,
  SqlBodySchema,
  SqlResultSchema,
  ValueItemSchema,
  ValuesBodySchema,
} from "./telemetry-schemas";

type Env = { Bindings: Bindings; Variables: Variables };

export const app = new OpenAPIHono<Env>({
  defaultHook: (result, c) => {
    if (!result.success) return c.json({ message: "Bad Request", issues: result.error.issues.slice(0, 20) }, 400);
  },
});

app.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ message: error.message }, error.status);
  if (error instanceof Exception) {
    if (error.statusCode >= 500) logger.error(error.detail, { metadata: error.metadata, cause: error.cause }, error);
    return c.json({ message: error.detail, data: error.statusCode >= 500 ? undefined : error.metadata }, error.statusCode);
  }
  logger.error("Unhandled API error", { path: c.req.path }, error);
  return c.json({ message: "Internal Error" }, 500);
});

// The global chain, in order: request context and ids, CORS for the app's own origin,
// pretty JSON on ?pretty, one log line per request, then the rate limit. Every /api/v1 route is
// authenticated; each route then names its scopes with authorize([...]), which resolves the workspace.
app.use("*", requestContext);
app.use("/api/*", (c, next) => cors({ origin: (c.env.APP_URL ?? `https://${c.env.LOGLANE_DOMAIN}`).replace(/\/+$/, ""), credentials: true })(c, next));
app.use("*", prettyJSON());
app.use("*", logRequest);
// The CLI's device-login endpoints carry no credential (the device code is theirs), so they skip authenticate.
app.use(
  "/api/v1/*",
  rateLimit,
  except((c) => CLI_OPEN_PATHS.has(c.req.path), authenticate),
  tagRoute,
);
app.use("/mcp", rateLimit, authenticate, tagRoute);

// ---------- public ----------

app.get("/api/health", (c) => c.json({ status: "ok" }));

registerSetupRoute(app);
registerAuthRoutes(app);

const auth: RouteAuth = { authorize, sessionOnly };

// ---------- telemetry (UI sessions and API keys) ----------

const errorResponses = {
  400: { description: "Bad request" },
  401: { description: "Unauthorized" },
  403: { description: "Forbidden" },
  500: { description: "Internal error" },
} as const;
const SQL_DESCRIPTION = `One SELECT over the \`events\` table, which holds the workspace's events in \`timeframe\`. Joins, subqueries, CTEs, set operators and window functions work, so it answers what telemetry.query cannot: funnels, retention, comparisons between events.

Columns: ${SQL_COLUMNS.join(", ")}. Read an attribute with attr('user.id'), or attr_num('http.status_code') for a number; e.attr('user.id') with an alias. SUM("sampleInterval") is the true count when an ingest rule samples events. Example: SELECT service, COUNT(*) AS n FROM events WHERE level = 'error' GROUP BY service ORDER BY n DESC LIMIT 20.

It reads the lake, so events show up a few minutes after they are sent, and a query has 30 seconds: start with a short timeframe.`;
const telemetryRead = [authorize([PermissionScopes.TELEMETRY_READ])];

app.openapi(
  createRoute({
    operationId: "telemetry.query",
    method: "post",
    path: "/api/v1/telemetry/{workspaceId}/query",
    middleware: telemetryRead,
    tags: ["Telemetry"],
    summary: "Query events, traces, calculations, invocations or patterns",
    security: [{ apiKey: [] }],
    request: { params: workspaceParam, body: { content: { "application/json": { schema: QueryBodySchema } } } },
    responses: { 200: { description: "Query result", content: { "application/json": { schema: QueryResultSchema } } }, ...errorResponses },
  }),
  async (c) => {
    const body = c.req.valid("json");
    const shape = { view: body.view, timeframe: body.timeframe, datasets: body.parameters?.datasets };
    const result = await trackQuery(c, "query", shape, () => runQuery(engineDeps(c.env), { ...body, workspaceId: c.get("workspace").id }));
    return c.json(result as z.infer<typeof QueryResultSchema>, 200);
  },
);

app.openapi(
  createRoute({
    operationId: "telemetry.outliers",
    method: "post",
    path: "/api/v1/telemetry/{workspaceId}/outliers",
    middleware: telemetryRead,
    tags: ["Telemetry"],
    summary: "Compare a selection's events with the rest of the query's, field by field",
    description:
      "Samples up to 1,000 events inside the selection and 1,000 outside it, and ranks every field by how differently its values are spread in the two (total variation distance).",
    security: [{ apiKey: [] }],
    request: { params: workspaceParam, body: { content: { "application/json": { schema: OutliersBodySchema } } } },
    responses: { 200: { description: "Outliers", content: { "application/json": { schema: OutliersResultSchema } } }, ...errorResponses },
  }),
  async (c) => {
    const body = c.req.valid("json");
    return c.json(await trackQuery(c, "outliers", body, () => runOutliers(engineDeps(c.env), { ...body, workspaceId: c.get("workspace").id })), 200);
  },
);

app.openapi(
  createRoute({
    operationId: "telemetry.patterns.tokens",
    method: "post",
    path: "/api/v1/telemetry/{workspaceId}/patterns/tokens",
    middleware: telemetryRead,
    tags: ["Telemetry"],
    summary: "Break a pattern down by the values of its placeholders",
    description:
      "Reads up to 2,000 of the pattern's newest events and, for each placeholder of the pattern (<n>, <uuid>, <*>…), lists the values it held with their counts, share and p90 duration, and a filter for each value's events.",
    security: [{ apiKey: [] }],
    request: { params: workspaceParam, body: { content: { "application/json": { schema: PatternTokensBodySchema } } } },
    responses: { 200: { description: "Tokens", content: { "application/json": { schema: PatternTokensResultSchema } } }, ...errorResponses },
  }),
  async (c) => {
    const body = c.req.valid("json");
    return c.json(await trackQuery(c, "pattern_tokens", body, () => runPatternTokens(engineDeps(c.env), { ...body, workspaceId: c.get("workspace").id })), 200);
  },
);

app.openapi(
  createRoute({
    operationId: "telemetry.keys",
    method: "post",
    path: "/api/v1/telemetry/{workspaceId}/keys",
    middleware: telemetryRead,
    tags: ["Telemetry"],
    summary: "List the keys seen in a time window",
    security: [{ apiKey: [] }],
    request: { params: workspaceParam, body: { content: { "application/json": { schema: KeysBodySchema } } } },
    responses: { 200: { description: "Keys", content: { "application/json": { schema: z.array(KeyItemSchema) } } }, ...errorResponses },
  }),
  async (c) => {
    const body = c.req.valid("json");
    return c.json(await trackQuery(c, "keys", body, () => runKeys(engineDeps(c.env), { ...body, workspaceId: c.get("workspace").id })), 200);
  },
);

app.openapi(
  createRoute({
    operationId: "telemetry.values",
    method: "post",
    path: "/api/v1/telemetry/{workspaceId}/values",
    middleware: telemetryRead,
    tags: ["Telemetry"],
    summary: "List the most frequent values of a key",
    security: [{ apiKey: [] }],
    request: { params: workspaceParam, body: { content: { "application/json": { schema: ValuesBodySchema } } } },
    responses: { 200: { description: "Values", content: { "application/json": { schema: z.array(ValueItemSchema) } } }, ...errorResponses },
  }),
  async (c) => {
    const body = c.req.valid("json");
    return c.json(await trackQuery(c, "values", body, () => runValues(engineDeps(c.env), { ...body, workspaceId: c.get("workspace").id })), 200);
  },
);

app.openapi(
  createRoute({
    operationId: "telemetry.sql",
    method: "post",
    path: "/api/v1/telemetry/{workspaceId}/sql",
    middleware: telemetryRead,
    tags: ["Telemetry"],
    summary: "Run a read-only SQL query over the workspace's events",
    description: SQL_DESCRIPTION,
    security: [{ apiKey: [] }],
    request: { params: workspaceParam, body: { content: { "application/json": { schema: SqlBodySchema } } } },
    responses: {
      200: { description: "Rows", content: { "application/json": { schema: SqlResultSchema } } },
      ...errorResponses,
      503: { description: "The query took too long, or the lake is busy or not set up" },
    },
  }),
  async (c) => {
    const body = c.req.valid("json");
    return c.json(await trackQuery(c, "sql", body, () => runSql(engineDeps(c.env), { ...body, workspaceId: c.get("workspace").id })), 200);
  },
);

app.openAPIRegistry.registerComponent("securitySchemes", "apiKey", {
  type: "http",
  scheme: "bearer",
  description:
    "An API key (llk_…), created under Settings, API keys or by `loglane login`. It belongs to one workspace and acts as the person who made it, within the scopes it was given. Send it as a bearer token or in x-api-key.",
});
// A relative server: the reference's "Try it" calls whichever deployment serves the document.
const OPENAPI_CONFIG = {
  openapi: "3.0.0",
  info: {
    title: "Loglane API",
    version,
    description:
      "Query telemetry and manage Loglane. Every workspace route names its workspace in the path (/api/v1/<resource>/{workspaceId}/…) and takes an API key as a bearer token.",
  },
  servers: [{ url: "/", description: "This deployment" }],
};
app.doc("/api/openapi.json", OPENAPI_CONFIG);
// The interactive reference for that document.
app.get("/api/reference", Scalar({ url: "/api/openapi.json", pageTitle: "Loglane API" }));

// ---------- MCP ----------

app.all("/mcp", (c) =>
  handleMcp(c.req.raw, mcpContext(c, app, OPENAPI_CONFIG), c.env, { principal: c.get("principal"), waitUntil: (promise) => c.executionCtx.waitUntil(promise) }),
);
// The agents that have connected to /mcp in this workspace, most recent first, with each API key's name.
app.get("/api/v1/mcp/clients/:workspaceId", authorize([PermissionScopes.MCP_CLIENTS_READ]), async (c) => {
  const workspaceId = c.get("workspace").id;
  const [clients, keys] = await Promise.all([workspaceStub(c).mcpClients.listMcpClients(), listApiKeys(c.env, { workspaceId })]);
  const names = new Map(keys.map((key) => [key.id, key.name]));
  return c.json({
    clients: clients.map((client) => ({
      ...client,
      tokenName: client.tokenId ? (names.get(client.tokenId) ?? null) : null,
      tokenRevoked: client.tokenId ? !names.has(client.tokenId) : false,
    })),
  });
});

// ---------- management (UI sessions and API keys) ----------

registerWorkspaceRoutes(app, auth);
registerLibraryRoutes(app, auth);
// Each feature registers its own routes and their auth.
for (const register of [
  registerDatasetsRoutes,
  registerAlertsRoutes,
  registerIssuesRoutes,
  registerServicesRoutes,
  registerAiRoutes,
  registerSharesRoutes,
  registerSnapshotsRoutes,
  registerSourceMapsRoutes,
  registerCliSessionRoutes,
  registerMarkersRoutes,
  registerEventRoutes,
]) {
  register(app, auth);
}
function ingestEndpoints(env: Bindings) {
  if (env.INGEST_URL) {
    const base = env.INGEST_URL.replace(/\/+$/, "");
    return { events: `${base}/events`, otlp: `${base}/otel`, otlpGrpc: null };
  }
  return { events: `https://events.${env.LOGLANE_DOMAIN}`, otlp: `https://otel.${env.LOGLANE_DOMAIN}`, otlpGrpc: `otel-grpc.${env.LOGLANE_DOMAIN}:443` };
}

app.get("/api/v1/settings/:workspaceId", authorize([PermissionScopes.WORKSPACES_READ]), async (c) => {
  const workspaceId = c.get("workspace").id;
  const [lastIngestedAt, ingestTokens, apiKeys, runs] = await Promise.all([
    readTelemetryIngestedAt(c.env.KV, workspaceId),
    countTelemetryTokens(c.env, workspaceId),
    listApiKeys(c.env, { workspaceId, ownerId: c.get("user").id }).then((keys) => keys.length),
    listRetentionRuns(c.env, 10),
  ]);
  const principal = c.get("principal");
  return c.json({
    domain: c.env.LOGLANE_DOMAIN,
    endpoints: ingestEndpoints(c.env),
    auth: { providers: authProviders(c.env), method: principal.method, user: principal.user },
    member: { position: c.get("member").position, scopes: c.get("scopes") },
    retention: { days: retentionDays(c.env), configured: Boolean(c.env.LAKE_CATALOG_TOKEN), runs },
    maxQueryDays: MAX_TIMEFRAME_DAYS,
    lastIngestedAt,
    counts: { ingestTokens, apiKeys },
  });
});

// `window` picks a preset; `from` and `to` (Unix ms) a custom range, such as one dragged on a chart.
app.get("/api/v1/ingestion/:workspaceId", authorize([PermissionScopes.TELEMETRY_READ]), async (c) => {
  const from = c.req.query("from");
  const to = c.req.query("to");
  let range: IngestionStatsRange;
  if (from !== undefined || to !== undefined) {
    const start = Number(from);
    const end = Number(to);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end - start < 60_000 || end - start > MAX_CUSTOM_RANGE_MS)
      return c.json({ message: "from and to must be Unix milliseconds, at least a minute and at most 90 days apart" }, 400);
    range = { from: start, to: end };
  } else {
    const window = (c.req.query("window") ?? "1d") as IngestionStatsWindow;
    if (!INGESTION_STATS_WINDOWS.includes(window)) return c.json({ message: `window must be one of ${INGESTION_STATS_WINDOWS.join(", ")}` }, 400);
    range = window;
  }
  const timeframe = typeof range === "string" ? null : range;
  const stats = await trackQuery(c, "ingestion", { timeframe, view: typeof range === "string" ? range : null }, async () => {
    assertQueryStoreConfigured(c.env, ["CLOUDFLARE_ACCOUNT_ID", "ANALYTICS_ENGINE_API_TOKEN"]);
    return ingestionStats(new WaeSqlClient(c.env), c.env.RECEPTOR_METRICS_DATASET, range, c.get("workspace").id);
  });
  return c.json(stats);
});

app.notFound((c) => c.json({ message: "Not Found" }, 404));
