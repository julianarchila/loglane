import { newId } from "@loglane/core";
import { and, eq, isNull, ne } from "drizzle-orm";
import { getDrizzleClient, type StoreEnv } from "../d1";
import { ALL_PERMISSIONS } from "../schemas/permissions";
import { users } from "../schemas/users";
import { apiKeys, telemetryTokens } from "../schemas/workspaces";
import { hashSecret } from "./api-keys";
import { normalizeEmail } from "./users";

const hint = (secret: string) => `${secret.slice(0, 8)}…${secret.slice(-4)}`;

// Stores an ingest token and an API key that the deployment generated. Repeating it changes nothing, and the
// ones it stored before under the same name stop working when the secrets change.
export async function installSecrets(env: StoreEnv, params: { workspaceId: string; ownerId: string; name: string; ingestToken: string; apiKey: string }): Promise<void> {
  const { workspaceId, ownerId, name } = params;
  const db = getDrizzleClient(env);
  const now = Date.now();
  const common = { workspaceId, name, createdBy: ownerId, lastEditedBy: ownerId, createdAt: now, updatedAt: now };
  const tokenHash = await hashSecret(params.ingestToken);
  const keyHash = await hashSecret(params.apiKey);
  await db
    .insert(telemetryTokens)
    .values({ ...common, id: newId("telemetry_token"), hash: tokenHash, hint: hint(params.ingestToken) })
    .onConflictDoNothing({ target: telemetryTokens.hash });
  await db
    .update(telemetryTokens)
    .set({ revokedAt: now })
    .where(and(eq(telemetryTokens.workspaceId, workspaceId), eq(telemetryTokens.name, name), ne(telemetryTokens.hash, tokenHash), isNull(telemetryTokens.revokedAt)));
  await db
    .insert(apiKeys)
    .values({ ...common, id: newId("api_key"), hash: keyHash, hint: hint(params.apiKey), ownerId, scopes: ALL_PERMISSIONS })
    .onConflictDoNothing({ target: apiKeys.hash });
  await db
    .update(apiKeys)
    .set({ deletedAt: now })
    .where(and(eq(apiKeys.workspaceId, workspaceId), eq(apiKeys.name, name), ne(apiKeys.hash, keyHash), isNull(apiKeys.deletedAt)));
}

// The owner's address is set by the deployment, and it can change.
export async function setUserEmail(env: StoreEnv, id: string, email: string): Promise<void> {
  await getDrizzleClient(env)
    .update(users)
    .set({ email: normalizeEmail(email), updatedAt: Date.now() })
    .where(eq(users.id, id));
}
