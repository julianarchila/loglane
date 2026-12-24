import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { Exception } from "@loglane/core";
import * as logger from "@loglane/core/logger";
import { previewDatasetRules } from "@loglane/receptors/processor/preview";
import { publishDatasetConfig, unpublishDatasetConfig } from "@loglane/durable-workspaces/operations/dataset-config";
import { type Dataset, toDatasetConfig } from "@loglane/durable-workspaces/operations/datasets";
import { zCreateDataset, zDataset, zEditDataset, zTestDataset } from "@loglane/durable-workspaces/zod/datasets";
import { PermissionScopes } from "@loglane/store/permissions";
import { AUDIT_DATASET, MAX_AUTO_DATASETS, ruleProblems, sanitizeRules } from "@loglane/telemetry/datasets";
import type { Bindings } from "../bindings";
import { actorId, workspaceStub } from "../workspace";
import { changedFields, emitEvent } from "../events";
import { body, errors, json, ok, workspaceAnd, workspaceParam } from "./openapi";
import type { RouteAuth, RouteEnv } from "./types";

// A workspace's datasets and their ingest rules. The workspace's Durable Object holds them; every change
// is also written to KV under the workspace id, which the ingest worker reads (behind its memory and the
// edge cache), so a change applies within about two minutes.

const conflict = { 409: { description: "Changed since it was read (`code: version_conflict`), or the name is taken (`code: name_taken`)" } } as const;
const slugParam = workspaceAnd({ slug: z.string().min(1).max(64) });

const zPreview = z
  .object({
    kept: z.boolean(),
    stored: z
      .object({
        service: z.string().optional(),
        level: z.string().optional(),
        message: z.string().optional(),
        error: z.string().optional(),
        sampleInterval: z.number(),
        attributes: z.record(z.string(), z.union([z.string(), z.number()])),
      })
      .nullable(),
  })
  .openapi("DatasetRulesPreview");

// The change is saved in the workspace either way; if KV cannot be written, ingest keeps the old settings until the
// next change or until it falls through to D1, so it is logged rather than failing the request.
async function publish(env: Bindings, workspaceId: string, dataset: Dataset) {
  try {
    await publishDatasetConfig(env, workspaceId, toDatasetConfig(dataset));
  } catch (error) {
    logger.error("Could not publish a dataset's settings to KV", { workspaceId, slug: dataset.slug }, error);
  }
}

export function registerDatasetsRoutes(app: OpenAPIHono<RouteEnv>, { authorize }: RouteAuth) {
  app.openapi(
    createRoute({
      operationId: "datasets.list",
      method: "get",
      path: "/api/v1/datasets/{workspaceId}",
      middleware: [authorize([PermissionScopes.DATASETS_READ])],
      tags: ["Datasets"],
      summary: "List the workspace's datasets and their ingest rules",
      description: "The audit trail (loglane-audit) is not listed: it is Loglane's record of the workspace, not telemetry it was sent.",
      security: [{ apiKey: [] }],
      request: { params: workspaceParam },
      responses: { 200: json(z.object({ datasets: z.array(zDataset), autoCreateLimit: z.number() }), "Datasets"), ...errors },
    }),
    async (c) => {
      const datasets = (await workspaceStub(c).datasets.listDatasets()).filter((dataset) => dataset.slug !== AUDIT_DATASET);
      return c.json({ datasets, autoCreateLimit: MAX_AUTO_DATASETS }, 200);
    },
  );

  app.openapi(
    createRoute({
      operationId: "datasets.get",
      method: "get",
      path: "/api/v1/datasets/{workspaceId}/{slug}",
      middleware: [authorize([PermissionScopes.DATASETS_READ])],
      tags: ["Datasets"],
      summary: "Get a dataset",
      security: [{ apiKey: [] }],
      request: { params: slugParam },
      responses: { 200: json(zDataset, "Dataset"), ...errors },
    }),
    async (c) => {
      const { slug } = c.req.valid("param");
      const dataset = await workspaceStub(c).datasets.getDataset(slug);
      if (!dataset) throw new Exception(`No dataset ${slug}.`, 404);
      return c.json(dataset, 200);
    },
  );

  app.openapi(
    createRoute({
      operationId: "datasets.create",
      method: "post",
      path: "/api/v1/datasets/{workspaceId}",
      middleware: [authorize([PermissionScopes.DATASETS_WRITE])],
      tags: ["Datasets"],
      summary: "Create a dataset",
      description: "Datasets are also created the first time an event names one. Creating one here sets its rules before any event arrives.",
      security: [{ apiKey: [] }],
      request: { params: workspaceParam, ...body(zCreateDataset) },
      responses: { 201: json(zDataset, "Dataset"), ...errors, ...conflict },
    }),
    async (c) => {
      const dataset = await workspaceStub(c).datasets.createDataset({ ...c.req.valid("json"), createdBy: actorId(c) });
      await publish(c.env, c.get("workspace").id, dataset);
      void emitEvent(c, { type: "dataset.created", resource: { type: "dataset", id: dataset.id }, data: { dataset, automatic: false } });
      return c.json(dataset, 201);
    },
  );

  app.openapi(
    createRoute({
      operationId: "datasets.update",
      method: "patch",
      path: "/api/v1/datasets/{workspaceId}/{slug}",
      middleware: [authorize([PermissionScopes.DATASETS_WRITE])],
      tags: ["Datasets"],
      summary: "Change a dataset's settings and ingest rules",
      description: "`version` is the version the change is based on; a stale version gets a 409. Ingest picks the change up within about two minutes.",
      security: [{ apiKey: [] }],
      request: { params: slugParam, ...body(zEditDataset) },
      responses: { 200: json(zDataset, "Dataset"), ...errors, ...conflict },
    }),
    async (c) => {
      const { slug } = c.req.valid("param");
      const stub = workspaceStub(c);
      const before = await stub.datasets.getDataset(slug);
      const dataset = await stub.datasets.updateDataset(slug, { ...c.req.valid("json"), editedBy: actorId(c) });
      await publish(c.env, c.get("workspace").id, dataset);
      const changes = before ? changedFields(before, dataset) : Object.keys(c.req.valid("json")).filter((key) => key !== "version");
      void emitEvent(c, { type: "dataset.updated", resource: { type: "dataset", id: dataset.id }, data: { dataset, changes } });
      return c.json(dataset, 200);
    },
  );

  app.openapi(
    createRoute({
      operationId: "datasets.delete",
      method: "delete",
      path: "/api/v1/datasets/{workspaceId}/{slug}",
      middleware: [authorize([PermissionScopes.DATASETS_DELETE])],
      tags: ["Datasets"],
      summary: "Forget a dataset's settings",
      description: "Stored events are kept. The next event that names the dataset creates it again with the defaults.",
      security: [{ apiKey: [] }],
      request: { params: slugParam },
      responses: { 200: ok, ...errors },
    }),
    async (c) => {
      const { slug } = c.req.valid("param");
      const workspaceId = c.get("workspace").id;
      const stub = workspaceStub(c);
      const dataset = await stub.datasets.getDataset(slug);
      await stub.datasets.deleteDataset(slug, actorId(c));
      if (dataset) void emitEvent(c, { type: "dataset.deleted", resource: { type: "dataset", id: dataset.id }, data: { dataset } });
      await unpublishDatasetConfig(c.env, workspaceId, slug.toLowerCase()).catch((error) => logger.error("Could not remove a dataset from KV", { workspaceId, slug }, error));
      return c.json({ ok: true as const }, 200);
    },
  );

  app.openapi(
    createRoute({
      operationId: "datasets.test",
      method: "post",
      path: "/api/v1/datasets/{workspaceId}/{slug}/test",
      middleware: [authorize([PermissionScopes.DATASETS_READ])],
      tags: ["Datasets"],
      summary: "Try ingest rules on a sample event",
      description: "Runs one JSON event through parsing, scrubbing and the rules (the saved ones, or `settings`), and returns what would be stored. Nothing is stored.",
      security: [{ apiKey: [] }],
      request: { params: slugParam, ...body(zTestDataset) },
      responses: { 200: json(zPreview, "What would be stored"), ...errors },
    }),
    async (c) => {
      const { slug } = c.req.valid("param");
      const input = c.req.valid("json");
      // A draft rule's `enabled` decides, not a disabledAt carried over from the saved rule.
      let settings = input.settings
        ? {
            ...input.settings,
            scrubKeys: input.settings.scrubKeys ?? [],
            aiContent: input.settings.aiContent ?? true,
            rules: sanitizeRules(input.settings.rules.map(({ disabledAt: _disabledAt, ...rule }) => rule)),
          }
        : null;
      if (!settings) {
        const dataset = await workspaceStub(c).datasets.getDataset(slug);
        if (!dataset) throw new Exception(`No dataset ${slug}.`, 404);
        settings = {
          enabled: dataset.enabled,
          scrub: dataset.scrub,
          scrubDetectors: dataset.scrubDetectors,
          scrubKeys: dataset.scrubKeys,
          aiContent: dataset.aiContent,
          rules: dataset.rules,
        };
      }
      const problems = ruleProblems(settings.rules);
      if (problems.length) throw new Exception(problems[0] as string, 400, { code: "invalid_rules", problems });
      return c.json(await previewDatasetRules(slug.toLowerCase(), settings, input.event), 200);
    },
  );
}
