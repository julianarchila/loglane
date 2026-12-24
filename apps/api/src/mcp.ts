import type { McpCaller } from "@loglane/durable-workspaces/operations/mcp-clients";
import { type DurableWorkspaceEnv, getWorkspaceStub } from "@loglane/durable-workspaces/stub";
import { version } from "../package.json";
import type { Principal } from "./bindings";
import { type ApiRequest, findRoute, requestPath, type OpenApiDocument, type RouteTool, requestForTool, routeTools, searchRouteTools, suggestRoutes } from "./mcp-routes";

// A stateless MCP server over Streamable HTTP: each POST carries one JSON-RPC message and gets one JSON answer.
// It is the REST API, whole, for agents:
// - every operation of the OpenAPI document is a tool, found with `searchTools` and run with `runTool`, or
//   chained in code with `runCode`, where each one is `tools.<name>(args)`;
// - code mode on top: `search` runs code over the document, `execute` runs code that calls the API.
// Code runs in a Dynamic Worker (the LOADER binding) with no network; its only way out is the API, called with
// the agent's own credential. What it may change follows that credential: an API key's scopes, or what the
// signed-in person can do. A key with only read scopes gets a read-only session, refused before the API is called.
// The only state is a record of who connected: `initialize` records the client (its clientInfo, against the
// caller) in the session's workspace and answers with an Mcp-Session-Id naming that record, so later calls in
// the session count towards it.
//
// Workspaces: every workspace operation takes a `workspaceId` (path parameter). An API key belongs to one
// workspace, and it is the session's workspace. A browser session picks one with `/mcp?workspace=<id or slug>`;
// without it, each call names its workspace (id or slug) and the agent can list them with workspacesList.
// When the session has a workspace, tools fill `workspaceId` in when it is left out.

export const MCP_PROTOCOL_VERSION = "2025-06-18";
const SUPPORTED_VERSIONS = new Set(["2024-11-05", "2025-03-26", "2025-06-18"]);

// The sandbox's side of code mode: runs a parameterless async arrow with each provider's functions under its
// name (`codemode.spec()`, `tools.telemetryQuery()`), and never throws.
export type CodeExecutor = {
  execute(
    code: string,
    providers: Array<{ name: string; fns: Record<string, (...args: unknown[]) => Promise<unknown>> }>,
  ): Promise<{ result: unknown; error?: string; logs?: string[] }>;
};

export type McpContext = {
  /** The OpenAPI document with every $ref resolved inline. */
  spec: () => Promise<OpenApiDocument>;
  /** Calls the REST API with the agent's credential. */
  call: (request: ApiRequest) => Promise<{ status: number; body: unknown }>;
  /** Null when the deployment has no LOADER binding: the code tools then say so. */
  executor: CodeExecutor | null;
  /** False for an API key with no write or delete scope. True leaves each write to the API's own scope check. */
  allowWrites: boolean;
  /** TypeScript declarations for tools, for `tools.__describe`; falls back to JSON Schema. */
  describe?: (tools: RouteTool[]) => Promise<string>;
  /** The session's workspace: the API key's, or the one `?workspace=` names (checked against membership).
   * Rejects with McpWorkspaceError when `?workspace=` names one the caller cannot reach. */
  workspace?: () => Promise<McpWorkspace | null>;
  /** A workspace id or slug to its id, when the caller is a member (and an API key, only its own). */
  resolveWorkspace?: (ref: string) => Promise<string>;
  /** Emits an internal event about the session (its workspace, the caller and origin `mcp` filled in). */
  emit?: (event: McpEvent) => void;
};

// The events the MCP server emits itself. The API calls its tools make emit their own, from origin `mcp`.
export type McpEvent =
  | {
      type: "mcp_session.created";
      resource: { type: "mcp_session"; id: string };
      data: { clientName: string | null; clientVersion: string | null; protocolVersion: string | null };
    }
  | { type: "mcp_tool.executed"; resource: { type: "mcp_tool"; id: string }; data: { tool: string; ok: boolean; durationMs: number; error: string | null; calls: number } }
  | { type: "mcp_tool.denied"; resource: { type: "mcp_tool"; id: string }; data: { tool: string; reason: "forbidden" | "read_only_session"; detail?: string } };

// `tool` is a tool's name or a route's pattern (`GET /api/v1/datasets/{workspaceId}/{slug}`), never the path a call
// filled in; the API's own refusal goes in `detail`, which only the workspace's audit trail keeps.
function emitDenied(ctx: McpContext, tool: string, reason: "forbidden" | "read_only_session", detail?: string): void {
  ctx.emit?.({ type: "mcp_tool.denied", resource: { type: "mcp_tool", id: tool }, data: { tool, reason, ...(detail ? { detail } : {}) } });
}

export type McpWorkspace = { id: string; slug: string; name: string };

// `?workspace=` named a workspace the caller cannot reach; answered 403 with the API's message.
export class McpWorkspaceError extends Error {}

const KEYS_NOTE =
  "Telemetry keys are `$metadata.<name>` for the fields every event carries (`$metadata.service`, `$metadata.level`, `$metadata.message`, `$metadata.error`, `$metadata.traceId`, `$metadata.spanName`, `$metadata.statusCode`, `$metadata.duration`, `$metadata.path`, `$metadata.method`), `dataset` for the dataset label, and attribute names as the sender sent them (`http.route`, `user.id`). List them with telemetryKeys and their values with telemetryValues before querying with telemetryQuery. For a join, a funnel, retention or anything else telemetryQuery cannot express, write SQL with telemetrySql.";

const WORKSPACE_NOTE =
  "Every workspace operation takes `workspaceId`, the workspace's id (ws_…) or its slug. When this session has a workspace (an API key's own, or the one the MCP URL names with `?workspace=<id or slug>`), leave it out and the session's workspace is used; in `execute` paths write `{workspaceId}` and it is filled in. List the workspaces you can reach with workspacesList.";

const WRITES_NOTE =
  "What you can change follows the API key's scopes: `alerts:write` creates and edits alerts, `dashboards:delete` deletes dashboards, and a key with only read scopes changes nothing. `searchTools` answers `writesAllowed: false` for a read-only key. A refusal names what is missing: tell the user, and do not work around it. Change or delete only what the user asked for.";

export const SERVER_INSTRUCTIONS = `Loglane holds this deployment's logs, traces and metrics, and what the team built on them: saved queries, dashboards, alerts and incidents, error issues, services and the service map, datasets and ingest rules, markers (deploys and incidents) and snapshots.

Every REST operation is a tool. Call \`searchTools\` to find one and its input schema, then \`runTool\`, or \`runCode\` to chain several in one call. Call \`search\` to read the OpenAPI document and \`execute\` to call any operation from code. ${KEYS_NOTE}

${WORKSPACE_NOTE}

${WRITES_NOTE}`;

const SEARCH_DESCRIPTION = `Search the Loglane OpenAPI document and return what your code returns: operations with their parameters, request bodies and response schemas, every $ref resolved inline. Use it to find the exact operation and schema before calling it with \`execute\`. It is read-only: it calls no operation.

Your code must be a parameterless async arrow that returns the result. \`codemode\` is a sandbox global; do not declare it as a parameter.

Examples:

async () => {
  const spec = await codemode.spec();
  return Object.keys(spec.paths);
}

async () => {
  const spec = await codemode.spec();
  const out = [];
  for (const [path, methods] of Object.entries(spec.paths)) {
    for (const [method, op] of Object.entries(methods)) {
      if (op.tags?.includes("Alerts")) out.push({ method: method.toUpperCase(), path, summary: op.summary });
    }
  }
  return out;
}`;

const EXECUTE_DESCRIPTION = `Call the Loglane REST API from code and return what your code returns. Use it to query telemetry, read and change saved queries, dashboards, alerts, issues, datasets, markers and snapshots, chaining as many calls as the task needs. Use \`search\` first to find the operation and its schema.

Every request must be an operation of the OpenAPI document (/api/openapi.json); anything else is refused. ${WRITES_NOTE}

${WORKSPACE_NOTE}

Your code must be a parameterless async arrow that returns the result. \`codemode\` is a sandbox global; do not declare it as a parameter. A request answers with the JSON body, or \`{ error: { status, ... } }\` when the API refuses it.

Request fields: method, path, query?, body?.

Example:
async () => {
  const now = Date.now();
  return await codemode.request({ method: "POST", path: "/api/v1/telemetry/{workspaceId}/query", body: { view: "calculations", timeframe: { from: now - 3600000, to: now }, parameters: { calculations: [{ operator: "count" }], groupBys: [{ type: "string", value: "$metadata.service" }] } } });
}`;

const SEARCH_TOOLS_DESCRIPTION = `List the tools this Loglane deployment offers, one per REST operation, with each one's name, summary, description, whether it only reads, and its input schema. Use it first, then call \`runTool\` with the exact name and arguments, or \`runCode\` to chain several.

It is read-only: it runs no tool.

Input: { query? (keywords, e.g. "alert rules" or "trace"), limit? (1-25, default 10) }.`;

const RUN_TOOL_DESCRIPTION = `Run one Loglane tool by name and return its result. Pass the exact name from \`searchTools\` in \`toolName\` and its arguments as one \`params\` object: path and query parameters by name, and the request body under \`body\`.

${WORKSPACE_NOTE}

${WRITES_NOTE}

Input: { toolName, params (object) }.`;

const RUN_CODE_DESCRIPTION = `Run a function in a sandbox where every tool \`searchTools\` lists is callable as \`await tools.<toolName>(params)\`, with the same params as \`runTool\`, and return the function's result. Use it when a task needs several calls chained: find the services with the most errors and then their slowest endpoints, compare an issue's occurrences with the deploy markers around them, or update several alert rules. \`await tools.__describe(["toolName"])\` returns those tools' descriptions and input types. Your code must be a parameterless async arrow that returns a result.

${WORKSPACE_NOTE}

${WRITES_NOTE}

Example:
async () => {
  const now = Date.now();
  const timeframe = { from: now - 3600000, to: now };
  const errors = await tools.telemetryQuery({ body: { view: "calculations", timeframe, parameters: { calculations: [{ operator: "count" }], filters: [{ key: "$metadata.level", operation: "eq", type: "string", value: "error" }], groupBys: [{ type: "string", value: "$metadata.service" }] } } });
  const issues = await tools.issuesList({ status: "open" });
  return { errors, issues };
}`;

const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

export const TOOLS = [
  {
    name: "search",
    title: "Search the Loglane API document",
    description: SEARCH_DESCRIPTION,
    inputSchema: { type: "object", properties: { code: { type: "string", description: "Parameterless async arrow function returning the search result" } }, required: ["code"] },
    annotations: READ,
  },
  {
    name: "execute",
    title: "Call the Loglane REST API",
    description: EXECUTE_DESCRIPTION,
    inputSchema: { type: "object", properties: { code: { type: "string", description: "Parameterless async arrow function returning the API result" } }, required: ["code"] },
    annotations: WRITE,
  },
  {
    name: "searchTools",
    title: "List Loglane tools",
    description: SEARCH_TOOLS_DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keywords to search tool names, summaries and descriptions" },
        limit: { type: "number", minimum: 1, maximum: 25, description: "Maximum number of tools to return (1-25, default 10)" },
      },
    },
    annotations: READ,
  },
  {
    name: "runTool",
    title: "Run a Loglane tool",
    description: RUN_TOOL_DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: {
        toolName: { type: "string", description: "The exact tool name from searchTools" },
        params: { type: "object", description: "The tool's arguments as one object, per its schema from searchTools" },
      },
      required: ["toolName"],
    },
    annotations: WRITE,
  },
  {
    name: "runCode",
    title: "Run code against Loglane tools",
    description: RUN_CODE_DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: { code: { type: "string", description: "Parameterless async arrow function that calls tools.<name>(params) and returns a result" } },
      required: ["code"],
    },
    annotations: WRITE,
  },
] as const;

// Results past this size are cut, with a note, so one call cannot fill the agent's context.
const RESULT_BUDGET = 100_000;
export function budgeted(value: unknown): string {
  const text = typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? "undefined");
  if (text.length <= RESULT_BUDGET) return text;
  return `${text.slice(0, RESULT_BUDGET)}\n… cut at ${RESULT_BUDGET} of ${text.length} characters. Ask for less: a narrower timeframe, a lower limit, or return only the fields you need from code.`;
}

class ToolError extends Error {}
// A write refused because the session is read-only: a denied tool call, as well as an error for the agent.
class WriteRefused extends ToolError {}

type Input = Record<string, unknown>;

async function toolsOf(ctx: McpContext): Promise<RouteTool[]> {
  return routeTools(await ctx.spec());
}

function writeRefusal(what: string): string {
  return `${what} changes data, and this session's API key is read-only: it holds no write or delete scope. Ask the user whether to allow it; if so, they create a key with the scope it needs (such as \`alerts:write\`) in Settings → API keys and connect with that one.`;
}

const BAD_PATH = "A path cannot hold `#`, a backslash, a control character, or a `.` or `..` segment. Percent-encode a value that has one.";

async function callApi(ctx: McpContext, request: ApiRequest, tool: string): Promise<unknown> {
  const path = requestPath(request.path);
  if (!path) return { error: { status: 400, message: BAD_PATH } };
  const { status, body } = await ctx.call({ ...request, path });
  if (status >= 200 && status < 300) return body ?? { ok: true };
  // The API refused the caller (a scope the key lacks, a workspace it cannot reach).
  if (status === 403) {
    const message = body && typeof body === "object" && "message" in body ? String((body as { message: unknown }).message) : "forbidden";
    emitDenied(ctx, tool, "forbidden", message.slice(0, 300));
  }
  return { error: { status, ...(body && typeof body === "object" ? body : { message: String(body ?? "") }) } };
}

// codemode.request: any operation of the document, nothing else.
async function hostRequest(ctx: McpContext, tools: RouteTool[], raw: unknown): Promise<unknown> {
  const args = (raw ?? {}) as { method?: unknown; path?: unknown; query?: unknown; body?: unknown };
  const method = typeof args.method === "string" ? args.method.toUpperCase() : "";
  let path = typeof args.path === "string" ? args.path : "";
  if (path.includes("{workspaceId}")) {
    const workspace = await sessionWorkspace(ctx);
    if (!workspace) return { error: { status: 400, message: `This session has no workspace to put in {workspaceId}. ${NO_WORKSPACE}` } };
    path = path.replaceAll("{workspaceId}", encodeURIComponent(workspace.id));
  }
  if (!method || !path.startsWith("/"))
    return { error: { status: 400, message: "A request needs `method` and a `path` starting with /, e.g. { method: 'GET', path: '/api/v1/dashboards/{workspaceId}' }." } };
  const checked = requestPath(path);
  if (!checked) return { error: { status: 400, message: BAD_PATH } };
  path = checked;
  const route = findRoute(tools, method, path);
  if (!route) {
    const near = suggestRoutes(tools, method, path).map((tool) => `${tool.method} ${tool.path}`);
    return {
      error: { status: 404, message: `${method} ${path} is not an operation of the Loglane API.${near.length ? ` Closest: ${near.join(", ")}.` : ""} Use \`search\` to find one.` },
    };
  }
  if (!route.readOnly && !ctx.allowWrites) {
    emitDenied(ctx, `${method} ${route.path}`, "read_only_session");
    return { error: { status: 403, message: writeRefusal(`${method} ${route.path}`) } };
  }
  const query = args.query && typeof args.query === "object" ? (args.query as Record<string, unknown>) : undefined;
  return callApi(ctx, { method, path, query, body: args.body }, `${method} ${route.path}`);
}

async function runRouteTool(ctx: McpContext, tools: RouteTool[], name: string, params: Input): Promise<unknown> {
  const tool = tools.find((t) => t.name === name);
  if (!tool) {
    const near = searchRouteTools(tools, name.replace(/([a-z])([A-Z])/g, "$1 $2"), 3).map((t) => t.name);
    throw new ToolError(`Unknown tool ${name}.${near.length ? ` Did you mean ${near.join(", ")}?` : ""} Use searchTools to find one.`);
  }
  if (!tool.readOnly && !ctx.allowWrites) {
    emitDenied(ctx, tool.name, "read_only_session");
    throw new WriteRefused(writeRefusal(tool.name));
  }
  return callApi(ctx, requestForTool(tool, await withWorkspace(ctx, tool, params)), tool.name);
}

const NO_WORKSPACE = "Pass `workspaceId` (an id or a slug, from workspacesList), or connect with `/mcp?workspace=<id or slug>`.";

async function sessionWorkspace(ctx: McpContext): Promise<McpWorkspace | null> {
  return ctx.workspace ? ctx.workspace() : null;
}

// Fills the session's workspace into `workspaceId` when it is left out, and turns a slug into the id.
async function withWorkspace(ctx: McpContext, tool: RouteTool, params: Input): Promise<Input> {
  if (!tool.pathParams.includes("workspaceId")) return params;
  const given = params.workspaceId;
  if (given === undefined || given === null || given === "") {
    const workspace = await sessionWorkspace(ctx);
    if (!workspace) throw new ToolError(`${tool.name} needs a workspace. ${NO_WORKSPACE}`);
    return { ...params, workspaceId: workspace.id };
  }
  const ref = String(given);
  if (ref.startsWith("ws_") || !ctx.resolveWorkspace) return params;
  try {
    return { ...params, workspaceId: await ctx.resolveWorkspace(ref) };
  } catch (error) {
    throw new ToolError(error instanceof Error ? error.message : String(error));
  }
}

const describeEntry = (tool: RouteTool) => ({
  name: tool.name,
  summary: tool.summary,
  ...(tool.description ? { description: tool.description } : {}),
  operation: `${tool.method} ${tool.path}`,
  readOnly: tool.readOnly,
  inputSchema: tool.inputSchema,
});

async function runCode(ctx: McpContext, code: unknown, providers: (tools: RouteTool[]) => Array<{ name: string; fns: Record<string, (...args: unknown[]) => Promise<unknown>> }>) {
  if (typeof code !== "string" || !code.trim()) throw new ToolError("Pass `code`: a parameterless async arrow function.");
  if (!ctx.executor) throw new ToolError("Code mode is not set up on this deployment: the api worker needs the LOADER Worker Loader binding. Use searchTools and runTool instead.");
  const tools = await toolsOf(ctx);
  const outcome = await ctx.executor.execute(code, providers(tools));
  if (outcome.error) throw new ToolError(`Error: ${outcome.error}${outcome.logs?.length ? `\nLogs:\n${outcome.logs.join("\n")}` : ""}`);
  return outcome.logs?.length ? { result: outcome.result, logs: outcome.logs } : outcome.result;
}

async function callTool(ctx: McpContext, name: string, input: Input): Promise<unknown> {
  switch (name) {
    case "search": {
      const spec = await ctx.spec();
      return runCode(ctx, input.code, () => [{ name: "codemode", fns: { spec: async () => spec } }]);
    }
    case "execute":
      return runCode(ctx, input.code, (tools) => [{ name: "codemode", fns: { request: async (args) => hostRequest(ctx, tools, args) } }]);
    case "searchTools": {
      const limit = Math.min(25, Math.max(1, Math.trunc(Number(input.limit) || 10)));
      const tools = await toolsOf(ctx);
      const found = searchRouteTools(tools, typeof input.query === "string" ? input.query : undefined, limit);
      return { writesAllowed: ctx.allowWrites, total: tools.length, tools: found.map(describeEntry) };
    }
    case "runTool": {
      const toolName = typeof input.toolName === "string" ? input.toolName : "";
      if (!toolName) throw new ToolError("Pass `toolName`, from searchTools.");
      const params = input.params && typeof input.params === "object" ? (input.params as Input) : {};
      return runRouteTool(ctx, await toolsOf(ctx), toolName, params);
    }
    case "runCode":
      return runCode(ctx, input.code, (tools) => {
        const fns: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
        for (const tool of tools) fns[tool.name] = async (params) => runRouteTool(ctx, tools, tool.name, (params ?? {}) as Input);
        fns.__describe = async (names) => {
          const wanted = tools.filter((tool) => (Array.isArray(names) ? names : [names]).includes(tool.name));
          if (ctx.describe) {
            try {
              return { types: await ctx.describe(wanted), tools: wanted.map(({ name, summary, description, readOnly }) => ({ name, summary, description, readOnly })) };
            } catch {}
          }
          return wanted.map(describeEntry);
        };
        return [{ name: "tools", fns }];
      });
  }
  throw new RpcError(-32602, `Unknown tool: ${name}`);
}

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

type JsonRpcRequest = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Record<string, unknown> };

export async function handleMcpMessage(ctx: McpContext, message: JsonRpcRequest): Promise<unknown | null> {
  const id = message.id ?? null;
  const isNotification = message.id === undefined;
  try {
    let result: unknown;
    switch (message.method) {
      case "initialize": {
        const requested = String(message.params?.protocolVersion ?? "");
        const workspace = await sessionWorkspace(ctx).catch(() => null);
        result = {
          protocolVersion: SUPPORTED_VERSIONS.has(requested) ? requested : MCP_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "loglane", version },
          instructions: workspace ? `${SERVER_INSTRUCTIONS}\n\nThis session's workspace is ${workspace.name} (slug ${workspace.slug}, id ${workspace.id}).` : SERVER_INSTRUCTIONS,
        };
        break;
      }
      case "ping":
        result = {};
        break;
      case "tools/list":
        result = { tools: TOOLS };
        break;
      case "tools/call": {
        const name = String(message.params?.name ?? "");
        const args = (message.params?.arguments ?? {}) as Input;
        // Each API call the tool makes is counted, for its mcp_tool.executed event.
        let calls = 0;
        const counted: McpContext = {
          ...ctx,
          call: (request) => {
            calls++;
            return ctx.call(request);
          },
        };
        const started = Date.now();
        const executed = (ok: boolean, error: string | null) =>
          ctx.emit?.({ type: "mcp_tool.executed", resource: { type: "mcp_tool", id: name }, data: { tool: name, ok, durationMs: Date.now() - started, error, calls } });
        try {
          const output = await callTool(counted, name, args);
          result = { content: [{ type: "text", text: budgeted(output) }], isError: false };
          executed(true, null);
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error);
          executed(false, text.slice(0, 500));
          if (error instanceof RpcError) throw error;
          result = { content: [{ type: "text", text }], isError: true };
        }
        break;
      }
      default:
        if (message.method.startsWith("notifications/")) return null;
        throw new RpcError(-32601, `Method not found: ${message.method}`);
    }
    return isNotification ? null : { jsonrpc: "2.0", id, result };
  } catch (error) {
    if (isNotification) return null;
    const code = error instanceof RpcError ? error.code : -32603;
    return { jsonrpc: "2.0", id, error: { code, message: error instanceof Error ? error.message : String(error) } };
  }
}

export const MCP_SESSION_HEADER = "Mcp-Session-Id";

// Who is calling, as the client record knows them: the API key or the signed-in user (by id, never email).
export function mcpCallerOf(principal: Principal): McpCaller {
  if (principal.method === "api-key") return { caller: `key:${principal.apiKey.id}`, auth: "api-key", tokenId: principal.apiKey.id, email: null };
  return { caller: `user:${principal.user.id}`, auth: "session", tokenId: null, email: null };
}

export type McpTracking = { principal: Principal; waitUntil: (promise: Promise<unknown>) => void };

// The session id is the client record's id and a random part, so it is unique per session while still
// naming the record.
const sessionId = (clientId: string) => `${clientId}.${crypto.randomUUID().replaceAll("-", "")}`;
const clientIdOf = (session: string | null) => (session && /^mcpc_[a-z0-9]+\.[a-f0-9]{32}$/.test(session) ? session.split(".")[0] : null);

// Recorded in the session's workspace; a session without one is served but not recorded.
async function track(
  request: Request,
  messages: JsonRpcRequest[],
  workspace: McpWorkspace | null,
  env: DurableWorkspaceEnv | undefined,
  tracking: McpTracking | undefined,
): Promise<string | null> {
  if (!env || !tracking || !workspace) return null;
  const clients = getWorkspaceStub(env, workspace.id).mcpClients;
  const caller = mcpCallerOf(tracking.principal);
  const hello = messages.find((m) => m?.method === "initialize");
  if (hello) {
    const info = (hello.params?.clientInfo ?? {}) as { name?: unknown; version?: unknown };
    try {
      const id = await clients.recordMcpInitialize(caller, {
        name: typeof info.name === "string" ? info.name : "Unknown client",
        version: typeof info.version === "string" ? info.version : null,
        protocolVersion: typeof hello.params?.protocolVersion === "string" ? hello.params.protocolVersion : null,
        userAgent: request.headers.get("user-agent"),
      });
      return id ? sessionId(id) : null;
    } catch {
      return null; // Recording is best effort: the agent is served either way.
    }
  }
  const clientId = clientIdOf(request.headers.get(MCP_SESSION_HEADER));
  if (clientId) {
    const call = messages.find((m) => m?.method === "tools/call");
    const tool = call ? String(call.params?.name ?? "") || null : null;
    tracking.waitUntil(clients.recordMcpActivity(clientId, caller.caller, tool).catch(() => {}));
  }
  return null;
}

export async function handleMcp(request: Request, ctx: McpContext, env?: DurableWorkspaceEnv, tracking?: McpTracking): Promise<Response> {
  if (request.method === "GET") return new Response("This MCP server does not open a server-sent event stream.", { status: 405, headers: { Allow: "POST" } });
  if (request.method === "DELETE") return new Response(null, { status: 204 });
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
  }
  const messages = (Array.isArray(body) ? body : [body]) as JsonRpcRequest[];
  let workspace: McpWorkspace | null;
  try {
    workspace = await sessionWorkspace(ctx);
  } catch (error) {
    if (!(error instanceof McpWorkspaceError)) throw error;
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: error.message } }, { status: 403 });
  }
  const session = await track(request, messages, workspace, env, tracking);
  const hello = messages.find((m) => m?.method === "initialize");
  if (hello) {
    const info = (hello.params?.clientInfo ?? {}) as { name?: unknown; version?: unknown };
    ctx.emit?.({
      type: "mcp_session.created",
      // A session with no workspace is not recorded and has no id of its own.
      resource: { type: "mcp_session", id: session ?? "unrecorded" },
      data: {
        clientName: typeof info.name === "string" ? info.name : null,
        clientVersion: typeof info.version === "string" ? info.version : null,
        protocolVersion: typeof hello.params?.protocolVersion === "string" ? hello.params.protocolVersion : null,
      },
    });
  }
  const headers: Record<string, string> = session ? { [MCP_SESSION_HEADER]: session } : {};
  if (Array.isArray(body)) {
    const answers = (await Promise.all(messages.map((m) => handleMcpMessage(ctx, m)))).filter((a) => a !== null);
    return answers.length ? Response.json(answers, { headers }) : new Response(null, { status: 202, headers });
  }
  const answer = await handleMcpMessage(ctx, body as JsonRpcRequest);
  return answer === null ? new Response(null, { status: 202, headers }) : Response.json(answer, { headers });
}
