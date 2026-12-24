import * as logger from "@loglane/core/logger";
import { sourceMapPrefix } from "@loglane/core/source-maps";
import { datasetKvPrefix } from "@loglane/durable-workspaces/operations/dataset-config";
import { aiContentPrefix, aiPricesKvKey } from "@loglane/telemetry/ai";
import { getWorkspaceStub } from "@loglane/durable-workspaces/stub";
import { unregisterWorkspaceLinks } from "@loglane/store/public-links";
import { listWorkspacesToPurge, purgeWorkspaceRows, type Workspace } from "@loglane/store/workspaces";
import { removeAlert } from "./alerts/objects";
import type { Bindings } from "./bindings";
import { snapshotPrefix } from "./routes/snapshots";
import { deleteWorkspaceIcon } from "./workspace-icon";

// The daily purge of workspaces deleted 60 days ago: their Durable Objects, public links, snapshots, source
// maps, AI prompts and replies, cached settings and D1 rows. Events are not touched here: the lake's go by retention, a day of every workspace at
// a time, and Analytics Engine drops its own after three months.

export async function runWorkspacePurge(env: Bindings, now: Date): Promise<{ purged: string[]; failed: string[] }> {
  const purged: string[] = [];
  const failed: string[] = [];
  for (const workspace of await listWorkspacesToPurge(env, now.getTime())) {
    try {
      await purgeWorkspace(env, workspace, now.getTime());
      purged.push(workspace.id);
    } catch (error) {
      // Not marked as purged, so tomorrow's run starts it over; every step can run twice.
      logger.error("Workspace purge failed", { workspaceId: workspace.id }, error);
      failed.push(workspace.id);
    }
  }
  if (purged.length || failed.length) logger.info("Purged deleted workspaces", { purged: purged.length, failed: failed.length });
  return { purged, failed };
}

async function purgeWorkspace(env: Bindings, workspace: Workspace, now: number): Promise<void> {
  const { id } = workspace;
  const stub = getWorkspaceStub(env, id);
  // The alerts' own objects are found through the workspace's, so they go before it does.
  const [rules, heartbeats, endpoints] = await Promise.all([stub.alerts.listRules(), stub.alerts.listHeartbeats(), stub.endpoints.listEndpoints()]);
  for (const alert of [...rules, ...heartbeats, ...endpoints]) await removeAlert(env, id, alert.id);
  await unregisterWorkspaceLinks(env, id);
  await deleteObjects(env.SNAPSHOTS, snapshotPrefix(id));
  await deleteObjects(env.SOURCE_MAPS, sourceMapPrefix(id));
  await deleteObjects(env.AI_CONTENT, aiContentPrefix(id));
  await env.KV.delete(aiPricesKvKey(id));
  await deleteDatasetSettings(env, id);
  await deleteWorkspaceIcon(env, id);
  await stub.purge(workspace.deletedAt ?? now);
  await purgeWorkspaceRows(env, id, now);
}

async function deleteObjects(bucket: R2Bucket | undefined, prefix: string): Promise<void> {
  if (!bucket) return;
  for (;;) {
    // Always the first page: the ones listed before are gone.
    const { objects, truncated } = await bucket.list({ prefix });
    if (objects.length) await bucket.delete(objects.map((object) => object.key));
    if (!truncated) return;
  }
}

async function deleteDatasetSettings(env: Bindings, workspaceId: string): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await env.KV.list({ prefix: datasetKvPrefix(workspaceId), cursor });
    for (const { name } of page.keys) await env.KV.delete(name);
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
}
