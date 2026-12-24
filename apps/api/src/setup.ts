import type { OpenAPIHono } from "@hono/zod-openapi";
import { API_KEY_PREFIX, hashSecret, looksLikeSecret } from "@loglane/store/api-keys";
import { installSecrets, setUserEmail } from "@loglane/store/setup";
import { TELEMETRY_TOKEN_PREFIX } from "@loglane/store/telemetry-tokens";
import { listInvitesByEmail } from "@loglane/store/invites";
import { createUser, deleteUserSessions, getPasswordHash, getUser, getUserByEmail, updateUser } from "@loglane/store/users";
import { addMember, createWorkspace, getMember, getWorkspaceBySlug } from "@loglane/store/workspaces";
import { hashPassword, verifyPassword } from "./auth";
import type { Bindings, Variables } from "./bindings";
import { initialiseWorkspace } from "./domains/workspaces";

// A deployment made as code (packages/alchemy) has its workspace, its owner, ingest token and API key from the start, with
// nobody signing up. The deployment generates the secrets, gives them to this worker and calls this route when they change.
// It can be repeated: what exists is kept. Such a deployment has a public URL, so only people invited can sign up.

const NAME = "Main";
const SLUG = "main";
const SECRETS_NAME = "Deployment";

type Secrets = { ingestToken: string; apiKey: string; owner: { email: string; password: string } };

export async function setup(env: Bindings, { owner, ...secrets }: Secrets): Promise<{ workspaceId: string }> {
  const existing = await getWorkspaceBySlug(env, SLUG);
  const user =
    (existing && (await getUser(env, existing.ownerId))) ??
    (await getUserByEmail(env, owner.email)) ??
    (await createUser(env, { email: owner.email, name: "Owner", source: "email", emailVerified: true }));
  if (user.email !== owner.email.trim().toLowerCase()) await setUserEmail(env, user.id, owner.email);
  if (!(await verifyPassword(owner.password, await getPasswordHash(env, user.id)))) {
    await updateUser(env, user.id, { password: await hashPassword(owner.password) });
    await deleteUserSessions(env, user.id);
  }
  const workspace = existing ?? (await createWorkspace(env, { name: NAME, slug: SLUG, ownerId: user.id }));
  if (!(await getMember(env, { workspaceId: workspace.id, userId: user.id }))) {
    await addMember(env, { workspaceId: workspace.id, userId: user.id, position: "owner" });
  }
  await initialiseWorkspace(env, workspace);
  await installSecrets(env, { workspaceId: workspace.id, ownerId: user.id, name: SECRETS_NAME, ...secrets });
  return { workspaceId: workspace.id };
}

export function registerSetupRoute(app: OpenAPIHono<{ Bindings: Bindings; Variables: Variables }>) {
  app.use("/api/auth/signup", async (c, next) => {
    if (!c.env.SETUP_API_KEY) return next();
    const input = (await c.req.json().catch(() => null)) as { email?: unknown } | null;
    const invited = typeof input?.email === "string" && (await listInvitesByEmail(c.env, input.email.trim().toLowerCase())).length > 0;
    if (!invited) return c.json({ message: "Only people invited to this deployment can create an account." }, 403);
    return next();
  });

  app.post("/api/setup", async (c) => {
    const { SETUP_INGEST_TOKEN: ingestToken, SETUP_API_KEY: apiKey, SETUP_OWNER_EMAIL: email, SETUP_OWNER_PASSWORD: password } = c.env;
    if (!ingestToken || !apiKey || !email || !password || !looksLikeSecret(apiKey, API_KEY_PREFIX) || !looksLikeSecret(ingestToken, TELEMETRY_TOKEN_PREFIX)) {
      return c.json({ message: "Not Found" }, 404);
    }
    const given = c.req.header("authorization")?.replace(/^Bearer /i, "") ?? "";
    // Compares hashes, so the time it takes says nothing about the key.
    if ((await hashSecret(given)) !== (await hashSecret(apiKey))) return c.json({ message: "Unauthorized" }, 401);
    // Right after a deploy the previous version can still answer, with the previous secrets: the caller then tries again.
    const expected = await hashSecret([ingestToken, apiKey, email, password].join("\n"));
    if (c.req.header("x-loglane-setup") !== expected) return c.json({ message: "This version was deployed with another configuration." }, 409);
    return c.json(await setup(c.env, { ingestToken, apiKey, owner: { email, password } }));
  });
}
