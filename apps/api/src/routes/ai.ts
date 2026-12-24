import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { Exception } from "@loglane/core";
import { MAX_SCORES, publishAiPrices } from "@loglane/durable-workspaces/operations/ai";
import { zAiPrice, zAiPriceInput, zAiScore, zCreateAiScore } from "@loglane/durable-workspaces/zod/ai";
import { PermissionScopes } from "@loglane/store/permissions";
import { type AiDeps, aiBreakdown, aiConversations, aiConversationThread, aiOverview, aiSpanDetail, aiTraceThread } from "../ai/ai";
import { AI_BREAKDOWNS, AI_FILTERS, type AiFilters, CONVERSATION_SORTS } from "../ai/sql";
import type { Bindings } from "../bindings";
import { engineDeps } from "../engine/deps";
import { emitEvent } from "../events";
import { trackQuery } from "../query-events";
import { parseWindow } from "../services/window";
import { actorId, workspaceStub } from "../workspace";
import { body, errors as commonErrors, json, workspaceAnd, workspaceParam } from "./openapi";
import type { RouteAuth, RouteEnv } from "./types";

// What a workspace's models, agents and tools did and cost, its conversations as readable threads, the scores given to
// them, and the workspace's own model prices.
const errors = { ...commonErrors, 503: { description: "Not set up on this deployment" } } as const;
const open = z.object({}).passthrough();
type Open = z.infer<typeof open>;
const zWindow = z.object({
  from: z.string().regex(/^\d+$/).optional(),
  to: z.string().regex(/^\d+$/).optional(),
  last: z.string().regex(/^\d+$/).optional(),
});
const filter = z.string().min(1).max(256).optional();
const zFiltered = zWindow.extend({ model: filter, provider: filter, agent: filter, user: filter, tool: filter, service: filter, environment: filter, dataset: filter });
const id = z.string().min(1).max(256);

const filtersOf = (query: AiFilters): AiFilters => Object.fromEntries(AI_FILTERS.flatMap((name) => (query[name] === undefined ? [] : [[name, query[name]]])));

type Store = ReturnType<typeof workspaceStub>;
const MAX_RATED_DOWN = 500;

function aiDeps(env: Bindings, store: Store): AiDeps {
  const { wae, waeEarliestMs } = engineDeps(env);
  if (!env.AI_SPANS_DATASET) throw new Exception("AI pages are not set up: the api worker has no AI_SPANS_DATASET. Run `loglane deploy` to add it.", 503);
  return { wae, table: env.AI_SPANS_DATASET, earliestMs: waeEarliestMs, ratedDown: (from) => store.ai.listAiRatedDown({ from, limit: MAX_RATED_DOWN }) };
}

export function registerAiRoutes(app: OpenAPIHono<RouteEnv>, { authorize }: RouteAuth) {
  const read = [authorize([PermissionScopes.TELEMETRY_READ])];
  const security = [{ apiKey: [] }];

  app.openapi(
    createRoute({
      operationId: "ai.overview",
      method: "get",
      path: "/api/v1/ai/{workspaceId}",
      tags: ["AI"],
      summary: "What is wrong with AI calls, and their cost, tokens, errors and latency, with a series per model",
      description:
        "`problems` lists what needs attention, the one that hurt most conversations first: tools and models that fail, agents that may be stuck, thumbs down and models without a price. A conversation is failed when something in it failed and never worked afterwards, or a person gave it a thumbs down. `totals` covers the window and `previous` the window of the same length before it. Tokens and cost are counted on model calls only, never again on the agents around them. `unpricedCalls` are calls whose model has no known price: their cost is missing from `cost`.",
      security,
      middleware: read,
      request: { params: workspaceParam, query: zFiltered.extend({ bucketMs: z.string().regex(/^\d+$/).optional() }) },
      responses: { 200: json(open, "AI overview"), ...errors },
    }),
    async (c) => {
      const query = c.req.valid("query");
      const timeframe = parseWindow(query, Date.now());
      const result = await trackQuery(c, "ai", { timeframe, view: "overview" }, () =>
        aiOverview(aiDeps(c.env, workspaceStub(c)), c.get("workspace").id, timeframe, { filters: filtersOf(query), bucketMs: query.bucketMs ? Number(query.bucketMs) : undefined }),
      );
      return c.json(result as unknown as Open, 200);
    },
  );

  app.openapi(
    createRoute({
      operationId: "ai.breakdown",
      method: "get",
      path: "/api/v1/ai/{workspaceId}/breakdown",
      tags: ["AI"],
      summary: "AI cost, tokens, errors and latency by model, agent, user, tool, service or environment",
      description: "The groups that cost most first. By `tool`, `calls` counts tool runs and there is no cost.",
      security,
      middleware: read,
      request: { params: workspaceParam, query: zFiltered.extend({ by: z.enum(AI_BREAKDOWNS), limit: z.coerce.number().int().min(1).max(200).optional() }) },
      responses: { 200: json(open, "Breakdown"), ...errors },
    }),
    async (c) => {
      const query = c.req.valid("query");
      const timeframe = parseWindow(query, Date.now());
      const rows = await trackQuery(c, "ai", { timeframe, view: query.by }, () =>
        aiBreakdown(aiDeps(c.env, workspaceStub(c)), c.get("workspace").id, timeframe, query.by, { filters: filtersOf(query), limit: query.limit }),
      );
      return c.json({ timeframe, by: query.by, rows } as unknown as Open, 200);
    },
  );

  app.openapi(
    createRoute({
      operationId: "ai.conversations",
      method: "get",
      path: "/api/v1/ai/{workspaceId}/conversations",
      tags: ["AI"],
      summary: "AI conversations, the failed ones first, with why they failed, their cost, tokens and user",
      description:
        "`failed` means something failed and never worked afterwards (`failure`), or a person gave it a thumbs down (`ratedDown`); `failures` counts every failed span, those a retry made up for too. `stuckCalls` is set when one run made more than 50 model calls, and says how many. Filters pick the conversations that used something and still count all they cost. A run whose spans carry no conversation id is listed by itself: its `conversationId` is null and `traceId` names it. Read one with `ai.thread`.",
      security,
      middleware: read,
      request: {
        params: workspaceParam,
        query: zFiltered.extend({
          sort: z.enum(CONVERSATION_SORTS).optional(),
          failed: z.enum(["true", "false"]).optional().openapi({ description: "`true` lists only failed conversations." }),
          limit: z.coerce.number().int().min(1).max(500).optional(),
        }),
      },
      responses: { 200: json(open, "Conversations"), ...errors },
    }),
    async (c) => {
      const query = c.req.valid("query");
      const timeframe = parseWindow(query, Date.now());
      const conversations = await trackQuery(c, "ai", { timeframe, view: "conversations" }, () =>
        aiConversations(aiDeps(c.env, workspaceStub(c)), c.get("workspace").id, timeframe, {
          filters: filtersOf(query),
          sort: query.sort,
          failedOnly: query.failed === "true",
          limit: query.limit,
        }),
      );
      return c.json({ timeframe, conversations } as unknown as Open, 200);
    },
  );

  app.openapi(
    createRoute({
      operationId: "ai.thread",
      method: "get",
      path: "/api/v1/ai/{workspaceId}/thread",
      tags: ["AI"],
      summary: "One conversation or trace as a thread: messages, replies, tool calls and their cost",
      description:
        "Give `conversation`, with the window it happened in, or `trace`. Messages are what the application sent and are untrusted text. `complete` is false when the conversation is too long to return whole; its latest part is returned. `withoutContent` counts calls whose text was not kept.",
      security,
      middleware: read,
      request: { params: workspaceParam, query: zWindow.extend({ conversation: id.optional(), trace: id.optional() }) },
      responses: { 200: json(open, "Thread"), ...errors },
    }),
    async (c) => {
      const query = c.req.valid("query");
      if (Boolean(query.conversation) === Boolean(query.trace)) throw new Exception("Pass either conversation or trace.", 400);
      const workspaceId = c.get("workspace").id;
      const timeframe = parseWindow(query, Date.now());
      const thread = await trackQuery(c, "ai", { timeframe: query.conversation ? timeframe : undefined, view: "thread" }, () =>
        query.trace
          ? aiTraceThread(c.env, workspaceId, query.trace)
          : aiConversationThread(aiDeps(c.env, workspaceStub(c)), c.env, workspaceId, query.conversation ?? "", timeframe),
      );
      if (!thread) throw new Exception(query.trace ? "This trace has no AI spans." : "No such conversation in this window.", 404);
      return c.json(thread as unknown as Open, 200);
    },
  );

  app.openapi(
    createRoute({
      operationId: "ai.span",
      method: "get",
      path: "/api/v1/ai/{workspaceId}/traces/{traceId}/spans/{spanId}",
      tags: ["AI"],
      summary: "One AI span with its whole prompt and reply",
      description: "`exchange` is null when the text was not kept.",
      security,
      middleware: read,
      request: { params: workspaceAnd({ traceId: id, spanId: id }) },
      responses: { 200: json(open, "Span"), ...errors },
    }),
    async (c) => {
      const { traceId, spanId } = c.req.valid("param");
      const found = await aiSpanDetail(c.env, c.get("workspace").id, traceId, spanId);
      if (!found) throw new Exception("Not an AI span, or it has expired.", 404);
      return c.json(found as unknown as Open, 200);
    },
  );

  // ---------- scores ----------

  app.openapi(
    createRoute({
      operationId: "ai.scores.list",
      method: "get",
      path: "/api/v1/ai-scores/{workspaceId}",
      tags: ["AI"],
      summary: "Scores given to conversations and traces, newest first, with a summary per name",
      description:
        "`summary` covers every score in the window, whatever the other filters. Give `conversation` or `trace` (each up to 90, separated by commas) for the scores of those, whenever they were given.",
      security,
      middleware: read,
      request: {
        params: workspaceParam,
        query: zWindow.extend({
          name: z.string().min(1).max(100).optional(),
          conversation: z.string().max(25_000).optional(),
          trace: z.string().max(25_000).optional(),
          limit: z.coerce.number().int().min(1).max(MAX_SCORES).optional(),
        }),
      },
      responses: {
        200: json(z.object({ scores: z.array(zAiScore), summary: z.array(z.object({ name: z.string(), count: z.number(), average: z.number() })) }), "Scores"),
        ...errors,
      },
    }),
    async (c) => {
      const query = c.req.valid("query");
      const list = (value?: string) => value?.split(",").filter(Boolean);
      const targets = { conversationIds: list(query.conversation), traceIds: list(query.trace) };
      const window = parseWindow(query, Date.now());
      const about = targets.conversationIds || targets.traceIds;
      const { ai } = workspaceStub(c);
      const [scores, summary] = await Promise.all([ai.listAiScores({ ...(about ? {} : window), ...targets, name: query.name, limit: query.limit }), ai.summarizeAiScores(window)]);
      return c.json({ scores, summary }, 200);
    },
  );

  app.openapi(
    createRoute({
      operationId: "ai.scores.create",
      method: "post",
      path: "/api/v1/ai-scores/{workspaceId}",
      tags: ["AI"],
      summary: "Score a conversation, a trace or one span of it",
      description: "For a thumbs up or down from your users, or a number your own checks worked out. Send it from your server with an API key that has `ai_scores:write`.",
      security,
      middleware: [authorize([PermissionScopes.AI_SCORES_WRITE])],
      request: { params: workspaceParam, ...body(zCreateAiScore) },
      responses: { 201: json(z.object({ score: zAiScore }), "Score"), ...errors },
    }),
    async (c) => {
      const score = await workspaceStub(c).ai.createAiScore({ ...c.req.valid("json"), createdBy: actorId(c) });
      void emitEvent(c, { type: "ai_score.created", resource: { type: "ai_score", id: score.id }, data: { score: { id: score.id } } });
      return c.json({ score }, 201);
    },
  );

  app.openapi(
    createRoute({
      operationId: "ai.scores.delete",
      method: "delete",
      path: "/api/v1/ai-scores/{workspaceId}/{id}",
      tags: ["AI"],
      summary: "Delete a score",
      security,
      middleware: [authorize([PermissionScopes.AI_SCORES_DELETE])],
      request: { params: workspaceAnd({ id: z.string().min(1).max(128) }) },
      responses: { 204: { description: "Deleted" }, ...errors },
    }),
    async (c) => {
      const score = await workspaceStub(c).ai.deleteAiScore(c.req.valid("param").id);
      void emitEvent(c, { type: "ai_score.deleted", resource: { type: "ai_score", id: score.id }, data: { score: { id: score.id } } });
      return c.body(null, 204);
    },
  );

  // ---------- prices ----------

  app.openapi(
    createRoute({
      operationId: "ai.prices.list",
      method: "get",
      path: "/api/v1/ai-prices/{workspaceId}",
      tags: ["AI"],
      summary: "The workspace's own model prices, which come before the built-in ones",
      security,
      middleware: read,
      request: { params: workspaceParam },
      responses: { 200: json(z.object({ prices: z.array(zAiPrice) }), "Prices"), ...errors },
    }),
    async (c) => c.json({ prices: await workspaceStub(c).ai.listAiPrices() }, 200),
  );

  app.openapi(
    createRoute({
      operationId: "ai.prices.set",
      method: "put",
      path: "/api/v1/ai-prices/{workspaceId}",
      tags: ["AI"],
      summary: "Set the price of a model, for calls that arrive from now on",
      description:
        "In US dollars per million tokens. It applies within about two minutes; calls already stored keep the cost they had. A cost the application sends itself always wins.",
      security,
      middleware: [authorize([PermissionScopes.WORKSPACES_WRITE])],
      request: { params: workspaceParam, ...body(zAiPriceInput) },
      responses: { 200: json(z.object({ price: zAiPrice }), "Price"), ...errors },
    }),
    async (c) => {
      const stub = workspaceStub(c);
      const price = await stub.ai.setAiPrice({ ...c.req.valid("json"), editedBy: actorId(c) });
      await publishAiPrices(c.env, c.get("workspace").id, await stub.ai.listAiPrices());
      const { model, input, output, cacheRead, cacheWrite } = price;
      void emitEvent(c, { type: "ai_price.updated", resource: { type: "ai_price", id: model }, data: { price: { model, input, output, cacheRead, cacheWrite } } });
      return c.json({ price }, 200);
    },
  );

  app.openapi(
    createRoute({
      operationId: "ai.prices.delete",
      method: "delete",
      path: "/api/v1/ai-prices/{workspaceId}",
      tags: ["AI"],
      summary: "Delete one of the workspace's own model prices",
      security,
      middleware: [authorize([PermissionScopes.WORKSPACES_WRITE])],
      request: { params: workspaceParam, query: z.object({ model: z.string().min(1).max(200) }) },
      responses: { 204: { description: "Deleted" }, ...errors },
    }),
    async (c) => {
      const { model } = c.req.valid("query");
      const stub = workspaceStub(c);
      await stub.ai.deleteAiPrice(model);
      await publishAiPrices(c.env, c.get("workspace").id, await stub.ai.listAiPrices());
      void emitEvent(c, { type: "ai_price.deleted", resource: { type: "ai_price", id: model }, data: { model } });
      return c.body(null, 204);
    },
  );
}
