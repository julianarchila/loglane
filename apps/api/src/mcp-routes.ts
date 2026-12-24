// The MCP server's view of the REST API: the OpenAPI document with every $ref resolved inline, and one tool
// per operation (its name from the operationId, its input from the path and query parameters and the body).
// Every call an agent makes goes through the REST API with the agent's own credential, so the API's own
// checks apply; MCP only refuses what the document does not list and, for a read-only API key, writes.

export type JsonSchema = Record<string, unknown>;
export type OpenApiDocument = { paths?: Record<string, Record<string, Record<string, unknown>>>; components?: Record<string, unknown>; [key: string]: unknown };

export type RouteTool = {
  name: string;
  operationId: string;
  method: string;
  path: string;
  tag: string;
  summary: string;
  description?: string;
  readOnly: boolean;
  pathParams: string[];
  queryParams: string[];
  hasBody: boolean;
  inputSchema: JsonSchema;
};

const METHODS = ["get", "post", "put", "patch", "delete"];
// Operations an agent has no use for: the CLI's device login is a browser hand-off for people.
const HIDDEN_TAGS = new Set(["CLI login"]);
// POST operations that only read: queries, previews and dry runs.
const READ_ONLY_POSTS = new Set([
  "telemetry.query",
  "telemetry.sql",
  "telemetry.outliers",
  "telemetry.patterns.tokens",
  "telemetry.keys",
  "telemetry.values",
  "metrics.series",
  "alerts.rules.preview",
  "alerts.rules.evaluate",
  "datasets.test",
]);

export function resolveRefs(value: unknown, root: OpenApiDocument, seen: Set<string> = new Set()): unknown {
  if (Array.isArray(value)) return value.map((item) => resolveRefs(item, root, seen));
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  if (typeof record.$ref === "string") {
    const ref = record.$ref;
    if (seen.has(ref) || !ref.startsWith("#/")) return { description: `See ${ref}` };
    let target: unknown = root;
    for (const part of ref.slice(2).split("/")) target = (target as Record<string, unknown> | undefined)?.[part.replaceAll("~1", "/").replaceAll("~0", "~")];
    const next = new Set(seen).add(ref);
    const { $ref: _ref, ...rest } = record;
    return { ...(resolveRefs(target, root, next) as object), ...(resolveRefs(rest, root, next) as object) };
  }
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(record)) out[key] = resolveRefs(child, root, seen);
  return out;
}

// The document without its components: everything they held is inline after resolving.
export function resolveDocument(doc: OpenApiDocument): OpenApiDocument {
  const resolved = resolveRefs(doc, doc) as OpenApiDocument;
  const securitySchemes = (doc.components as { securitySchemes?: unknown } | undefined)?.securitySchemes;
  return { ...resolved, components: securitySchemes ? { securitySchemes } : {} };
}

// telemetry.query → telemetryQuery: a plain identifier, so code can call tools.telemetryQuery().
export const toolNameOf = (operationId: string) =>
  operationId
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part, index) => (index === 0 ? part : part[0]?.toUpperCase() + part.slice(1)))
    .join("");

const WORKSPACE_ID_DESCRIPTION = "The workspace's id (ws_…) or slug. Leave it out to use the MCP session's workspace (an API key's own, or the one named with /mcp?workspace=).";

type Parameter = { name: string; in: string; required?: boolean; description?: string; schema?: JsonSchema };

export function routeTools(resolved: OpenApiDocument): RouteTool[] {
  const tools: RouteTool[] = [];
  for (const [path, item] of Object.entries(resolved.paths ?? {})) {
    if (!path.startsWith("/api/v1/")) continue;
    for (const method of METHODS) {
      const op = item[method];
      if (!op) continue;
      const tag = ((op.tags as string[] | undefined) ?? [])[0] ?? "Other";
      const operationId = typeof op.operationId === "string" ? op.operationId : `${method}.${path}`;
      if (HIDDEN_TAGS.has(tag)) continue;
      const parameters = ((op.parameters as Parameter[] | undefined) ?? []).filter((p) => p.in === "path" || p.in === "query");
      const properties: Record<string, JsonSchema> = {};
      const required: string[] = [];
      for (const p of parameters) {
        if (p.in === "path" && p.name === "workspaceId") {
          // Optional for agents: the MCP session's workspace fills it in, and a slug works as well as the id.
          properties[p.name] = { type: "string", description: WORKSPACE_ID_DESCRIPTION };
          continue;
        }
        properties[p.name] = { ...(p.schema ?? { type: "string" }), ...(p.description ? { description: p.description } : {}) };
        if (p.in === "path" || p.required) required.push(p.name);
      }
      const content = (op.requestBody as { content?: Record<string, { schema?: JsonSchema }>; required?: boolean } | undefined)?.content;
      const bodySchema = content?.["application/json"]?.schema;
      if (bodySchema) {
        properties.body = { ...bodySchema, description: (bodySchema.description as string | undefined) ?? "The JSON request body." };
        if ((op.requestBody as { required?: boolean }).required !== false) required.push("body");
      }
      tools.push({
        name: toolNameOf(operationId),
        operationId,
        method: method.toUpperCase(),
        path,
        tag,
        summary: (op.summary as string | undefined) ?? `${method.toUpperCase()} ${path}`,
        description: op.description as string | undefined,
        readOnly: method === "get" || READ_ONLY_POSTS.has(operationId),
        pathParams: parameters.filter((p) => p.in === "path").map((p) => p.name),
        queryParams: parameters.filter((p) => p.in === "query").map((p) => p.name),
        hasBody: Boolean(bodySchema),
        inputSchema: { type: "object", properties, ...(required.length ? { required } : {}), additionalProperties: false },
      });
    }
  }
  return tools;
}

const templateRegex = (template: string) => new RegExp(`^${template.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\{[^}]+\\\}/g, "[^/]+")}$`);

// The path as the request will carry it, so the route that is checked is the route that is called. Null for a
// path that URL parsing would turn into another one: a fragment, a backslash, a control character, another
// host or a dot segment.
export function requestPath(path: string): string | null {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this refuses.
  if (!path.startsWith("/") || /[#\\\u0000-\u001f\u007f]/.test(path)) return null;
  const bare = path.split("?")[0] ?? "";
  if (bare.startsWith("//") || bare.split("/").some((segment) => /^(?:\.|%2e){1,2}$/i.test(segment))) return null;
  const url = new URL(path, "https://loglane.invalid");
  return `${url.pathname}${url.search}`;
}

// The tool for a method and a concrete path, if the document lists it.
export function findRoute(tools: RouteTool[], method: string, path: string): RouteTool | null {
  const upper = method.toUpperCase();
  const bare = path.split("?")[0] ?? path;
  return tools.find((tool) => tool.method === upper && templateRegex(tool.path).test(bare)) ?? null;
}

// The closest operations to a path that matched none, by shared literal segments, for the refusal message.
export function suggestRoutes(tools: RouteTool[], method: string, path: string, limit = 3): RouteTool[] {
  const literals = (path.split("?")[0] ?? "").split("/").filter((s) => s && s !== "api" && s !== "v1");
  return tools
    .map((tool) => {
      const segments = tool.path.split("/").filter((s) => s && s !== "api" && s !== "v1" && !s.startsWith("{"));
      const shared = segments.filter((s) => literals.some((l) => s === l || s.startsWith(l) || l.startsWith(s))).length;
      return { tool, score: shared * 2 - (segments.length - shared) + (tool.method === method.toUpperCase() ? 1 : 0), shared };
    })
    .filter((entry) => entry.shared > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => entry.tool);
}

// Keyword search over names, summaries, descriptions and tags: every word must appear somewhere, and a
// match in the name or the summary ranks above one in the description.
export function searchRouteTools(tools: RouteTool[], query: string | undefined, limit: number): RouteTool[] {
  const words = (query ?? "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (!words.length) return tools.slice(0, limit);
  const scored: Array<{ tool: RouteTool; score: number }> = [];
  for (const tool of tools) {
    const head = `${tool.name} ${tool.operationId} ${tool.tag} ${tool.summary} ${tool.path}`.toLowerCase();
    const body = (tool.description ?? "").toLowerCase();
    let score = 0;
    let all = true;
    for (const word of words) {
      if (head.includes(word)) score += 3;
      else if (body.includes(word)) score += 1;
      else all = false;
    }
    if (all) scored.push({ tool, score });
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => entry.tool);
}

export type ApiRequest = { method: string; path: string; query?: Record<string, unknown>; body?: unknown };

// A tool's arguments as the REST request they stand for.
export function requestForTool(tool: RouteTool, args: Record<string, unknown>): ApiRequest {
  let path = tool.path;
  for (const name of tool.pathParams) {
    const value = args[name];
    if (value === undefined || value === null || value === "") throw new Error(`${tool.name} needs \`${name}\`.`);
    path = path.replace(`{${name}}`, encodeURIComponent(String(value)));
  }
  const query: Record<string, unknown> = {};
  for (const name of tool.queryParams) if (args[name] !== undefined) query[name] = args[name];
  const known = new Set([...tool.pathParams, ...tool.queryParams, "body"]);
  const unknown = Object.keys(args).filter((key) => !known.has(key));
  if (unknown.length) throw new Error(`${tool.name} does not take ${unknown.map((key) => `\`${key}\``).join(", ")}. Put the request body under \`body\`.`);
  return { method: tool.method, path, query, ...(tool.hasBody ? { body: args.body ?? {} } : {}) };
}
