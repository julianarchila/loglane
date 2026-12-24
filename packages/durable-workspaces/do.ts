import { Neuron } from "@loglane/neuron";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import type { DurableWorkspacesBindings } from "./bindings";
import migrations from "./drizzle/migrations";
import { WORKSPACE_OPERATIONS as OPS } from "./operations/registry";
import { bindOperations } from "./rpc";
import * as schema from "./schemas";
import type { StoreEnv, WorkspaceDB } from "./store";

// One per workspace, named by the workspace id. It holds everything that belongs to the workspace alone:
// saved queries, dashboards and their links, datasets, alert definitions and incidents, issues, snapshots,
// markers, scores of AI answers, model prices and the MCP clients that connected. Identity and membership stay in D1. It has no schedule:
// each alert rule, heartbeat and endpoint has its own DurableAlert (packages/durable-alerts) that owns its timing.
export class DurableWorkspace extends Neuron<DurableWorkspacesBindings> {
  private readonly db: WorkspaceDB;

  constructor(ctx: DurableObjectState, env: DurableWorkspacesBindings) {
    super(ctx, env);
    this.db = drizzle(ctx.storage, { schema, logger: false });
    ctx.blockConcurrencyWhile(async () => {
      await migrate(this.db as Parameters<typeof migrate>[0], migrations);
    });
  }

  protected override async recreateOwnSchema() {
    await migrate(this.db as Parameters<typeof migrate>[0], migrations);
  }

  // Called once when the workspace is created (and safe to call again): records which workspace this is.
  async init(id: string, createdAt: number) {
    await Promise.all([this.ctx.storage.put<string>("id", id), this.ctx.storage.put<number>("createdAt", createdAt)]);
  }

  async getIdentity(): Promise<{ id: string; createdAt: number | undefined; deletedAt: number | undefined }> {
    const [id, createdAt, deletedAt] = await Promise.all([
      this.ctx.storage.get<string>("id"),
      this.ctx.storage.get<number>("createdAt"),
      this.ctx.storage.get<number>("deletedAt"),
    ]);
    if (!id) throw new Error("Workspace is not initialised");
    return { id, createdAt, deletedAt };
  }

  // The workspace was deleted.
  async markDeleted(at: number) {
    await this.ctx.storage.put<number>("deletedAt", at);
  }

  // The workspace's data is due to go: everything in this object does, and only that it was deleted stays.
  async purge(deletedAt: number) {
    await this.clear();
    await this.markDeleted(deletedAt);
  }

  protected override async workspaceDeleted(): Promise<boolean> {
    return (await this.ctx.storage.get<number>("deletedAt")) !== undefined;
  }

  private store(): StoreEnv {
    const id = this.ctx.id.name ?? "";
    return { db: this.db, workspaceId: id, KV: this.env.KV, LOGLANE_SESSION_SECRET: this.env.LOGLANE_SESSION_SECRET, DO_INDEX: this.env.DO_INDEX };
  }

  get savedQueries() {
    return bindOperations("SavedQueries", OPS.savedQueries.module, OPS.savedQueries.names, this.store());
  }

  get dashboards() {
    return bindOperations("Dashboards", OPS.dashboards.module, OPS.dashboards.names, this.store());
  }

  get endpoints() {
    return bindOperations("Endpoints", OPS.endpoints.module, OPS.endpoints.names, this.store());
  }

  get datasets() {
    return bindOperations("Datasets", OPS.datasets.module, OPS.datasets.names, this.store());
  }

  get alerts() {
    return bindOperations("Alerts", OPS.alerts.module, OPS.alerts.names, this.store());
  }

  get issues() {
    return bindOperations("Issues", OPS.issues.module, OPS.issues.names, this.store());
  }

  get shares() {
    return bindOperations("Shares", OPS.shares.module, OPS.shares.names, this.store());
  }

  get snapshots() {
    return bindOperations("Snapshots", OPS.snapshots.module, OPS.snapshots.names, this.store());
  }

  get markers() {
    return bindOperations("Markers", OPS.markers.module, OPS.markers.names, this.store());
  }

  get ai() {
    return bindOperations("Ai", OPS.ai.module, OPS.ai.names, this.store());
  }

  get mcpClients() {
    return bindOperations("McpClients", OPS.mcpClients.module, OPS.mcpClients.names, this.store());
  }
}
