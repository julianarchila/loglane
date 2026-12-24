// Self-hosting on Cloudflare: provisioning, deploys and sign-in providers, run from a Loglane checkout via wrangler.
import * as p from "@clack/prompts";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Command } from "../command";
import {
  APP_NAMES,
  type AppName,
  APPS,
  ingestHosts,
  type LoglaneConfig,
  loadConfig,
  NAMES,
  oauthCallbackUrl,
  pipelineSql,
  runtimeTokenUrl,
  saveConfig,
  writeWranglerConfigs,
} from "../config";
import pkg from "../../package.json";
import { continuedInstallId, INSTALL_ID_ENV, type InstallStep, REPORT_NOTICE, reportInstall, reportsInstalls } from "../install-report";
import { Wrangler } from "../wrangler";

const REPO_URL = process.env.LOGLANE_REPO ?? "https://github.com/coreplanelabs/loglane.git";
// ---------- repo discovery ----------

function findRepoRoot(start: string): string | null {
  let dir = resolve(start);
  for (;;) {
    const pkg = join(dir, "package.json");
    if (existsSync(pkg) && existsSync(join(dir, "apps", "api")) && JSON.parse(readFileSync(pkg, "utf8")).name === "loglane") return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function sh(command: string, args: string[], cwd: string): boolean {
  return spawnSync(command, args, { cwd, stdio: "inherit" }).status === 0;
}

// Where `install` puts Loglane when it runs outside a checkout: ./loglane. An earlier run may have left a checkout there.
export function installTarget(cwd: string): { path: string; state: "missing" | "checkout" | "taken" } {
  const path = resolve(cwd, "loglane");
  if (!existsSync(path)) return { path, state: "missing" };
  return { path, state: findRepoRoot(path) === path ? "checkout" : "taken" };
}

// `bunx loglane install` in any folder: gets the repository, then hands over to the checkout's own installer.
// The published CLI can be older than the code it would deploy, so it doesn't provision anything itself.
async function installFromAnywhere(): Promise<void> {
  const target = installTarget(process.cwd());
  let installId: string | undefined;
  await counted("install", { existing: target.state === "checkout" ? loadConfig(target.path) : null, handsOver: true }, async (id) => {
    installId = id;
    await download(target);
  });
  // The checkout's installer goes on with the same id, and reports how the install ends.
  const env = { ...process.env, ...(installId ? { [INSTALL_ID_ENV]: installId } : {}) };
  // Ctrl-C is that installer's to handle: this one waits for it to report and exit.
  const wait = () => {};
  process.on("SIGINT", wait);
  const installer = spawnSync("bun", ["run", "loglane", "install"], { cwd: target.path, stdio: "inherit", env });
  process.off("SIGINT", wait);
  if (installer.status !== 0) process.exit(installer.status ?? 1);
}

async function download({ path, state }: ReturnType<typeof installTarget>): Promise<void> {
  at("requirements");
  for (const [command, url] of [
    ["git", "https://git-scm.com"],
    ["bun", "https://bun.sh"],
  ] as const) {
    if (spawnSync(command, ["--version"], { stdio: "ignore" }).status !== 0) bail(`Loglane needs ${command} (${url}). Install it and run this again.`);
  }
  at("download");
  if (state === "taken") bail(`${path} exists and is not a Loglane checkout. Run this from another folder.`);
  if (state === "missing") {
    if (!value(await p.confirm({ message: "Download Loglane into ./loglane?" }))) cancel("Nothing was installed.");
    const cloned = sh("git", ["clone", "--depth", "1", REPO_URL, path], process.cwd());
    await stopIfInterrupted();
    if (!cloned) bail("git clone failed.");
  } else {
    p.log.info(`Using the checkout in ${path}`);
  }
  at("dependencies");
  const installed = sh("bun", ["install"], path);
  await stopIfInterrupted();
  if (!installed) bail("bun install failed.");
}

// ---------- helpers ----------

// Ends the command with a message that is already on the screen. Thrown rather than exiting on the spot, so that the
// report is sent first; `guarded` exits.
class Stopped extends Error {
  constructor(
    message: string,
    readonly outcome: "failed" | "cancelled",
  ) {
    super(message);
  }
}

function bail(message: string): never {
  p.cancel(message);
  throw new Stopped(message, "failed");
}

/** The person chose to stop. */
function cancel(message: string): never {
  p.cancel(message);
  throw new Stopped(message, "cancelled");
}

// Where the command is, for the report.
let reached: InstallStep | undefined;
function at(step: InstallStep) {
  reached = step;
}

// Ctrl-C between prompts. The programs it runs are run synchronously, so the signal is only seen once the event loop turns.
let interrupted = false;
const onInterrupt = () => {
  interrupted = true;
};
async function wasInterrupted() {
  // The first turn can end without looking for signals. The second always looks.
  for (let turn = 0; turn < 2; turn++) await new Promise((resolve) => setImmediate(resolve));
  return interrupted;
}
async function stopIfInterrupted() {
  if (await wasInterrupted()) cancel("Cancelled.");
}

function fail(message: string): never {
  throw new Error(message);
}

function value<T>(answer: T): Exclude<T, symbol> {
  if (p.isCancel(answer)) cancel("Cancelled.");
  return answer as Exclude<T, symbol>;
}

async function step<T>(label: string, fn: () => T | Promise<T>): Promise<T> {
  const s = p.spinner();
  s.start(label);
  try {
    const result = await fn();
    await stopIfInterrupted();
    s.stop(`${label} ✓`);
    return result;
  } catch (error) {
    s.stop(`${label} ✗`);
    if (!(error instanceof Stopped)) await stopIfInterrupted();
    throw error;
  }
}

// 32 random bytes, base64url: the key that seals stored secrets (LOGLANE_SESSION_SECRET): webhook URLs and share
// tokens in each workspace's Durable Object. The api and the workspace objects' worker hold the same value.
function randomSecret(bytes = 32): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("base64url");
}

const DOMAIN_PATTERN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

// Why the retention container can't be built here, or null when it can. Wrangler builds it with `docker build --load`,
// which needs the buildx plugin.
export function dockerProblem(run = (args: string[]) => spawnSync("docker", args, { stdio: "ignore" }).status === 0): { reason: string; fix: string } | null {
  if (!run(["info"])) return { reason: "Docker is not running", fix: "Start Docker" };
  if (!run(["buildx", "version"])) return { reason: "Docker has no buildx plugin", fix: "Install Docker buildx (https://docs.docker.com/build/install-buildx/)" };
  return null;
}

async function verifyRuntimeToken(accountId: string, token: string): Promise<boolean> {
  for (const url of [`https://api.cloudflare.com/client/v4/accounts/${accountId}/tokens/verify`, "https://api.cloudflare.com/client/v4/user/tokens/verify"]) {
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
    if (response?.ok) return true;
  }
  return false;
}

// ---------- provisioning ----------

type WhoamiAccount = { id: string; name: string };

async function chooseAccount(wrangler: Wrangler): Promise<string> {
  const who = wrangler.run(["whoami"], { allowFailure: true });
  if (!who.ok || /not authenticated/i.test(who.stdout + who.stderr)) {
    p.log.step("Logging in to Cloudflare with wrangler…");
    wrangler.run(["login"], { inherit: true });
    await stopIfInterrupted();
  }
  let accounts: WhoamiAccount[] = [];
  try {
    accounts = (wrangler.json<{ accounts?: WhoamiAccount[] }>(["whoami"]).accounts ?? []).filter((a) => a.id);
  } catch {
    const text = wrangler.run(["whoami"]).stdout;
    accounts = [...text.matchAll(/│\s*(.+?)\s*│\s*([0-9a-f]{32})\s*│/g)].map((m) => ({ name: m[1] as string, id: m[2] as string }));
  }
  if (accounts.length === 1) return (accounts[0] as WhoamiAccount).id;
  if (accounts.length > 1) return value(await p.select({ message: "Cloudflare account", options: accounts.map((a) => ({ value: a.id, label: a.name, hint: a.id })) }));
  return value(await p.text({ message: "Cloudflare account ID", validate: (v) => (/^[0-9a-f]{32}$/.test(v ?? "") ? undefined : "32 hex characters") }));
}

function d1Id(wrangler: Wrangler, name: string): string {
  const list = wrangler.json<Array<{ name: string; uuid: string }>>(["d1", "list"]);
  const db = list.find((d) => d.name === name);
  if (!db) throw new Error(`D1 database ${name} not found after creating it`);
  return db.uuid;
}

function kvId(wrangler: Wrangler): string {
  const { stdout } = wrangler.run(["kv", "namespace", "list"]);
  const list = JSON.parse(stdout.slice(stdout.indexOf("["))) as Array<{ id: string; title: string }>;
  const ns = list.find((n) => n.title === NAMES.kv);
  if (!ns) throw new Error(`KV namespace ${NAMES.kv} not found after creating it`);
  return ns.id;
}

function streamId(wrangler: Wrangler): string {
  const list = wrangler.json<Array<{ id: string; name: string }>>(["basin", "pipelines", "streams", "list"]);
  const stream = list.find((s) => s.name === NAMES.stream);
  if (!stream) throw new Error(`Basin Pipelines stream ${NAMES.stream} not found after creating it`);
  return stream.id;
}

// Shared query results, source maps and AI prompts each have their own bucket. `deploy` ensures them too, for installs made before they existed.
async function ensureBuckets(wrangler: Wrangler) {
  at("r2");
  for (const name of [NAMES.snapshotsBucket, NAMES.sourceMapsBucket, NAMES.aiContentBucket])
    await step(`R2 bucket ${name}`, () => wrangler.ensure(["r2", "bucket", "create", name]));
}

// AI prompts and replies go when the events they belong to do: after the retention period, or never when the deployment
// has no container to enforce it. R2 expires them itself.
export function aiContentLifecycle(config: Pick<LoglaneConfig, "retentionContainer" | "retentionDays">) {
  const age = { condition: { type: "Age", maxAge: config.retentionDays * 24 * 60 * 60 } };
  return { rules: config.retentionContainer ? [{ id: "loglane-retention", enabled: true, conditions: { prefix: "" }, deleteObjectsTransition: age }] : [] };
}

async function expireAiContent(wrangler: Wrangler, config: LoglaneConfig) {
  at("r2");
  const dir = mkdtempSync(join(tmpdir(), "loglane-lifecycle-"));
  const file = join(dir, "lifecycle.json");
  try {
    writeFileSync(file, JSON.stringify(aiContentLifecycle(config)));
    await step(`Retention of ${NAMES.aiContentBucket}`, () => wrangler.run(["r2", "bucket", "lifecycle", "set", NAMES.aiContentBucket, "--file", file, "--force"]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// What workspaces added: the DO index D1, the alerts queue and the internal events queue. `deploy` ensures them too, for installs made before.
async function ensureWorkspaceResources(wrangler: Wrangler): Promise<{ doIndex: string }> {
  at("d1");
  const doIndex = await step(`D1 database ${NAMES.doIndex}`, () => {
    wrangler.ensure(["d1", "create", NAMES.doIndex]);
    return d1Id(wrangler, NAMES.doIndex);
  });
  at("queues");
  await step(`Queue ${NAMES.alertsQueue}`, () => wrangler.ensure(["queues", "create", NAMES.alertsQueue]));
  await step(`Queue ${NAMES.internalEventsQueue}`, () => wrangler.ensure(["queues", "create", NAMES.internalEventsQueue]));
  return { doIndex };
}

// The stream's schema is fixed when it is created. One made before workspaces has no workspaceId field (the first
// field of packages/cli/schemas/telemetry.json), and ingest can't write to it.
function streamPredatesWorkspaces(wrangler: Wrangler, streamId: string): boolean {
  const details = wrangler.run(["basin", "pipelines", "streams", "get", streamId, "--json"], { allowFailure: true });
  return details.ok && !details.stdout.includes("workspaceId");
}

// `deploy` has no runtime token to make a sink with, so it only says what to do.
function warnOldStream(wrangler: Wrangler, streamId: string) {
  if (!streamPredatesWorkspaces(wrangler, streamId)) return;
  p.log.warn(
    `The stream ${NAMES.stream} was created before workspaces: its schema has no workspaceId, so ingest cannot write to it.\nRun \`loglane install\` again: it recreates the pipeline, sink and stream.`,
  );
}

// Deletes the pipeline, sink and stream, so they are made again from the current schema.
async function recreateLakeIngest(wrangler: Wrangler) {
  const go = value(
    await p.confirm({
      message: `The stream ${NAMES.stream} predates workspaces (no workspaceId). Delete and recreate the pipeline, sink and stream? Events already in the lake stay, but belong to no workspace.`,
    }),
  );
  if (!go) cancel("Ingest can't write to the old stream. Run loglane install again when you're ready to recreate it.");
  await step("Delete the old pipeline, sink and stream", () => {
    wrangler.run(["basin", "pipelines", "delete", NAMES.pipeline, "--force"], { allowFailure: true });
    wrangler.run(["basin", "pipelines", "sinks", "delete", NAMES.sink, "--force"], { allowFailure: true });
    wrangler.run(["basin", "pipelines", "streams", "delete", NAMES.stream, "--force"], { allowFailure: true });
  });
}

async function provision(root: string, wrangler: Wrangler, runtimeToken: string) {
  const schemaFile = join(root, "packages", "cli", "schemas", "telemetry.json");
  at("d1");
  const d1 = await step(`D1 database ${NAMES.d1}`, () => {
    wrangler.ensure(["d1", "create", NAMES.d1]);
    return d1Id(wrangler, NAMES.d1);
  });
  const { doIndex } = await ensureWorkspaceResources(wrangler);
  at("kv");
  const kv = await step(`KV namespace ${NAMES.kv}`, () => {
    wrangler.ensure(["kv", "namespace", "create", NAMES.kv]);
    return kvId(wrangler);
  });
  at("r2");
  await step(`R2 bucket ${NAMES.bucket} with Basin Catalog`, () => {
    wrangler.ensure(["r2", "bucket", "create", NAMES.bucket]);
    at("catalog");
    wrangler.ensure(["basin", "catalog", "enable", NAMES.bucket]);
  });
  await ensureBuckets(wrangler);
  // The schema's first field is workspaceId: every event names the workspace its ingest token belongs to.
  const createStream = () =>
    step(`Basin Pipelines stream ${NAMES.stream}`, () => {
      const created = wrangler.ensure(["basin", "pipelines", "streams", "create", NAMES.stream, "--schema-file", schemaFile, "--http-enabled=false"]) === "created";
      return { id: streamId(wrangler), created };
    });
  at("pipelines");
  let made = await createStream();
  if (!made.created && streamPredatesWorkspaces(wrangler, made.id)) {
    await recreateLakeIngest(wrangler);
    made = await createStream();
  }
  const stream = made.id;
  await step(`Basin Pipelines sink ${NAMES.sink} → ${NAMES.namespace}.${NAMES.table}`, () => {
    if (wrangler.hasSink(NAMES.sink)) return;
    wrangler.ensure([
      "basin",
      "pipelines",
      "sinks",
      "create",
      NAMES.sink,
      "--type",
      // Wrangler still calls a Basin Catalog sink by its old name.
      "r2-data-catalog",
      "--bucket",
      NAMES.bucket,
      "--namespace",
      NAMES.namespace,
      "--table",
      NAMES.table,
      "--catalog-token",
      runtimeToken,
      "--compression",
      "zstd",
      "--roll-interval",
      "60",
    ]);
  });
  await step(`Basin Pipelines pipeline ${NAMES.pipeline}`, () => {
    wrangler.ensure(["basin", "pipelines", "create", NAMES.pipeline, "--sql", pipelineSql()]);
  });
  at("catalog");
  await step("Basin Catalog compaction and snapshot expiration", () => {
    wrangler.run(["basin", "catalog", "compaction", "enable", NAMES.bucket, "--token", runtimeToken], { allowFailure: true });
    wrangler.run(["basin", "catalog", "snapshot-expiration", "enable", NAMES.bucket, "--older-than-days", "7", "--retain-last", "1", "--token", runtimeToken], {
      allowFailure: true,
    });
  });
  return { d1, doIndex, kv, stream };
}

// ---------- deploy ----------

type Secrets = Partial<Record<AppName, Record<string, string>>>;

// The api and the workspace objects must seal with the same key. Wrangler can't read a secret back, so when either
// worker has none (a first install, one that failed between the two deploys, or one made before workspaces) both get
// a new one. Nothing sealed with an older key can be opened after that.
export function sessionSecrets(root: string, wrangler: Wrangler, fresh: boolean): Secrets {
  const sharedBy: AppName[] = ["workspace-objects", "api"];
  if (!fresh && sharedBy.every((app) => wrangler.hasSecret("LOGLANE_SESSION_SECRET", join(root, APPS[app].dir)))) return {};
  const secret = randomSecret();
  return { api: { LOGLANE_SESSION_SECRET: secret }, "workspace-objects": { LOGLANE_SESSION_SECRET: secret } };
}

function mergeSecrets(a: Secrets, b: Secrets): Secrets {
  const merged: Secrets = { ...a };
  for (const [app, values] of Object.entries(b) as Array<[AppName, Record<string, string>]>) merged[app] = { ...merged[app], ...values };
  return merged;
}

function deployApps(root: string, wrangler: Wrangler, config: LoglaneConfig, options: { only?: AppName[]; secrets?: Secrets } = {}) {
  // The object hosts deploy first: api and ingest bind to their classes by script name.
  const apps = APP_NAMES.filter((app) => !options.only || options.only.includes(app));
  writeWranglerConfigs(root, config);
  return (async () => {
    const api = join(root, APPS.api.dir);
    at("migrations");
    await step("D1 migrations (core)", () => wrangler.run(["d1", "migrations", "apply", NAMES.d1, "--remote", "-c", "wrangler.generated.jsonc"], { cwd: api, input: "y\n" }));
    await step("D1 migrations (DO index)", () =>
      wrangler.run(["d1", "migrations", "apply", NAMES.doIndex, "--remote", "-c", "wrangler.generated.jsonc"], { cwd: api, input: "y\n" }),
    );
    for (const app of apps) {
      const { dir, worker } = APPS[app];
      const cwd = join(root, dir);
      if (app === "web") {
        at("build");
        await step("Build web", () => sh("bun", ["run", "build"], cwd) || fail("The web build failed."));
      }
      at("deploy");
      await step(`Deploy ${worker}`, () => {
        const args = ["deploy", "-c", "wrangler.generated.jsonc"];
        const secrets = options.secrets?.[app];
        if (secrets && Object.keys(secrets).length) return wrangler.withSecretsFile(secrets, (file) => wrangler.run([...args, "--secrets-file", file], { cwd }));
        return wrangler.run(args, { cwd });
      });
    }
  })();
}

// ---------- commands ----------

// A link too long for a clack note, which would break it across lines and put its border in a copied link. Printed on
// its own line instead, as a terminal hyperlink (OSC 8), so every row it wraps onto opens the whole link.
export function plainLink(url: string, tty = Boolean(process.stdout.isTTY)): string {
  return tty ? `\x1b]8;;${url}\x1b\\${url}\x1b]8;;\x1b\\` : url;
}

export function agentInstructions(appHost: string): string {
  return [
    "Add Loglane to your coding agent",
    "",
    `1. Sign in at https://${appHost}, open MCP in the sidebar and create an API key.`,
    "2. For Claude Code, run this with your key in place of llk_...:",
    "",
    `claude mcp add --transport http loglane https://${appHost}/mcp \\`,
    '  --header "Authorization: Bearer llk_..."',
    "",
    "For Codex, Cursor, OpenCode, Copilot or any other agent, copy the setup from the same page.",
    "Agents can only read, unless you let them write.",
    "",
  ].join("\n");
}

// Runs an install or a deploy and reports how it ended (install-report.ts says what is sent). An install also reports
// that it started, so that one nobody finishes is seen too. Without reports there is no id, and none is saved.
// `handsOver`: another installer goes on from here, so finishing is not the end.
async function counted(
  command: "install" | "deploy",
  { existing, handsOver = false }: { existing: LoglaneConfig | null; handsOver?: boolean },
  run: (installId: string | undefined) => Promise<void>,
) {
  reached = undefined;
  interrupted = false;
  process.once("SIGINT", onInterrupt);
  try {
    const continued = command === "install" ? continuedInstallId(process.env) : undefined;
    if (!continued) p.intro(`Loglane ${command}`);
    // A deploy with no config has nothing to deploy: it only says so.
    if (!reportsInstalls(process.env, existing) || (command === "deploy" && !existing)) return await run(undefined);
    const installId = existing?.installId ?? continued ?? randomUUID();
    const report = { installId, command, version: pkg.version };
    if (!continued) {
      p.log.info(REPORT_NOTICE);
      if (command === "install") await reportInstall({ ...report, outcome: "started" });
    }
    try {
      await stopIfInterrupted();
      await run(installId);
    } catch (error) {
      const outcome = error instanceof Stopped ? error.outcome : (await wasInterrupted()) ? "cancelled" : "failed";
      await reportInstall({ ...report, outcome, step: reached });
      throw error;
    }
    if (!handsOver) await reportInstall({ ...report, outcome: "completed" });
  } finally {
    process.off("SIGINT", onInterrupt);
  }
}

function countedInCheckout(command: "install" | "deploy", run: (installId: string | undefined) => Promise<void>) {
  const root = findRepoRoot(process.cwd());
  return counted(command, { existing: root ? loadConfig(root) : null }, run);
}

async function install(installId: string | undefined) {
  const root = findRepoRoot(process.cwd()) ?? bail("Run loglane install from your Loglane checkout.");
  const existing = loadConfig(root);
  const wrangler = new Wrangler(root);

  at("account");
  const accountId = existing?.accountId ?? (await chooseAccount(wrangler));
  wrangler.setAccount(accountId);

  at("domain");
  const domain = value(
    await p.text({
      message: "Domain for Loglane (a zone on this Cloudflare account, or a subdomain of one)",
      placeholder: "logs.example.com",
      initialValue: existing?.domain,
      validate: (v) => (DOMAIN_PATTERN.test((v ?? "").trim().toLowerCase()) ? undefined : "Enter a domain such as logs.example.com"),
    }),
  )
    .trim()
    .toLowerCase();
  const hosts = ingestHosts(domain);
  p.note(`UI and API     https://${domain}\nEvents         https://${hosts.events}\nOTLP HTTP      https://${hosts.otlp}\nOTLP gRPC      ${hosts.otlpGrpc}:443`, "Hostnames");

  at("runtime-token");
  p.note(
    "Loglane's workers need one API token at runtime to query the lake (Basin SQL), read Analytics Engine,\nand write the Basin Catalog (pipeline sink and retention). Create it with the link below.\n\nPermissions: Account Analytics Read, Workers R2 Data Catalog Write, Workers R2 SQL Read, Workers R2 Storage Write\n(Cloudflare still names these R2; they cover Basin Catalog and Basin SQL).",
    "Runtime API token",
  );
  console.log(`\n${plainLink(runtimeTokenUrl())}\n`);
  const runtimeToken = value(await p.password({ message: "Paste the runtime API token", validate: (v) => ((v ?? "").length > 20 ? undefined : "Paste the token") }));
  if (!(await step("Verify token", () => verifyRuntimeToken(accountId, runtimeToken)))) bail("Cloudflare did not accept that token.");

  const secrets: Record<string, string> = { BASIN_SQL_TOKEN: runtimeToken, ANALYTICS_ENGINE_API_TOKEN: runtimeToken, LAKE_CATALOG_TOKEN: runtimeToken };

  at("sign-in");
  p.note(
    "People sign in with an email and password, verified with a code sent by email.\nYou can also turn on sign in with GitHub and Google. Anyone who can reach the URL can create an account.",
    "Sign-in",
  );
  const signIn: Pick<LoglaneConfig, "githubClientId" | "googleClientId"> = {};
  for (const provider of PROVIDER_LIST) {
    const { label, configKey, secret } = PROVIDERS[provider];
    const current = existing?.[configKey];
    const on = value(await p.confirm({ message: `Sign in with ${label}?`, initialValue: Boolean(current) }));
    if (!on) continue;
    const answer = await promptProvider(provider, { appHost: domain }, current);
    signIn[configKey] = answer.clientId;
    if (answer.clientSecret) secrets[secret] = answer.clientSecret;
  }
  const defaultFrom = `noreply@${domain}`;
  const from = value(
    await p.text({
      message: "Send sign-in codes from (its domain must be onboarded to Cloudflare Email Service)",
      initialValue: existing?.authEmailFrom ?? defaultFrom,
      validate: (v) => (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test((v ?? "").trim()) ? undefined : "Enter an email address"),
    }),
  ).trim();

  at("retention");
  const retentionDays = Number(
    value(
      await p.text({
        message: "Retention in days (data older than this is deleted daily)",
        initialValue: String(existing?.retentionDays ?? 30),
        validate: (v) => (Number.isInteger(Number(v)) && Number(v) >= 2 ? undefined : "A whole number of days, at least 2"),
      }),
    ),
  );
  at("docker");
  const docker = dockerProblem();
  const retentionContainer = !docker;
  if (docker) {
    p.log.warn(`${docker.reason}, so the retention container cannot be built. Data will not expire until you fix that and run \`loglane deploy\`.`);
    const go = value(await p.confirm({ message: "Continue without retention for now?" }));
    if (!go) cancel(`${docker.fix} and run loglane install again.`);
  }

  const ids = await provision(root, wrangler, runtimeToken);
  const config: LoglaneConfig = {
    accountId,
    domain,
    appHost: domain,
    d1Id: ids.d1,
    doIndexId: ids.doIndex,
    kvId: ids.kv,
    streamId: ids.stream,
    retentionDays,
    retentionContainer,
    tokenRateLimitPerMinute: existing?.tokenRateLimitPerMinute ?? 10_000,
    ...signIn,
    authEmailFrom: from === defaultFrom ? undefined : from,
    polylaneEventsService: existing?.polylaneEventsService,
    legal: existing?.legal,
    openTelemetry: existing?.openTelemetry,
    installId: installId ?? existing?.installId,
  };
  saveConfig(root, config);
  writeWranglerConfigs(root, config);
  // The sealing key is made once and shared with the workspace objects: a new one could not open what is stored.
  at("secrets");
  const shared = await step("Session secret", () => sessionSecrets(root, wrangler, !existing));
  await expireAiContent(wrangler, config);
  await deployApps(root, wrangler, config, { secrets: mergeSecrets({ api: secrets }, shared) });

  p.note(
    [
      `Open https://${domain} and create your account: your first workspace is made with it. Then create an ingest token (Settings → Ingest tokens).`,
      "",
      `Sign-in codes are sent from ${from}: onboard its domain to Cloudflare Email Service.`,
      "gRPC: turn on Network → gRPC for the zone in the Cloudflare dashboard to use otel-grpc.",
      `Run these in ${root}:`,
      "Turn on GitHub or Google later: bun run loglane auth github | bun run loglane auth google",
      "Update: git pull && bun install && bun run loglane deploy",
    ].join("\n"),
    "Done",
  );
  p.outro(`Loglane is live at https://${domain}`);
  // Printed plain, after the outro: clack's border would end up in a copied command.
  console.log(agentInstructions(domain));
}

type Provider = "github" | "google";

const PROVIDERS = {
  github: {
    label: "GitHub",
    configKey: "githubClientId",
    secret: "GITHUB_CLIENT_SECRET",
    setup: (callback: string) =>
      `Create an OAuth app at https://github.com/settings/developers (New OAuth App).\nAuthorization callback URL: ${callback}\nThen generate a client secret.`,
  },
  google: {
    label: "Google",
    configKey: "googleClientId",
    secret: "GOOGLE_CLIENT_SECRET",
    setup: (callback: string) => `Create an OAuth client ID at https://console.cloud.google.com/apis/credentials (type: Web application).\nAuthorized redirect URI: ${callback}`,
  },
} as const;
const PROVIDER_LIST: Provider[] = ["github", "google"];

// Asks for an OAuth app's client id and secret. With a current id, an empty secret keeps the one already set.
async function promptProvider(provider: Provider, config: Pick<LoglaneConfig, "appHost">, currentId?: string) {
  const { label, setup } = PROVIDERS[provider];
  p.note(setup(oauthCallbackUrl(config, provider)), `Sign in with ${label}`);
  const clientId = value(await p.text({ message: `${label} client ID`, initialValue: currentId, validate: (v) => ((v ?? "").trim() ? undefined : "Paste the client ID") })).trim();
  const clientSecret = value(
    await p.password({
      message: currentId ? `${label} client secret (leave empty to keep the current one)` : `${label} client secret`,
      validate: (v) => ((v ?? "").trim() || currentId ? undefined : "Paste the client secret"),
    }),
  ).trim();
  return { clientId, clientSecret };
}

async function deploy(onlyFlag: string | undefined, installId: string | undefined) {
  const root = findRepoRoot(process.cwd()) ?? bail("Run loglane deploy from your Loglane checkout.");
  const config = loadConfig(root) ?? bail("No loglane.config.json. Run loglane install first.");
  if (installId && config.installId !== installId) {
    config.installId = installId;
    saveConfig(root, config);
  }
  const only = onlyFlag !== undefined ? (onlyFlag.split(",").filter(Boolean) as AppName[]) : undefined;
  if (only?.some((a) => !APP_NAMES.includes(a))) bail(`--only takes ${APP_NAMES.join(", ")}`);
  if (!config.retentionContainer && !dockerProblem()) {
    const enable = value(await p.confirm({ message: "Docker is running. Deploy the retention container now?" }));
    if (enable) {
      config.retentionContainer = true;
      saveConfig(root, config);
    }
  }
  const wrangler = new Wrangler(root, config.accountId);
  if (!only || only.includes("api") || only.includes("ingest")) {
    await ensureBuckets(wrangler);
    await expireAiContent(wrangler, config);
  }
  // Installs made before workspaces: the DO index and the alerts queue, and the stream's schema.
  const { doIndex } = await ensureWorkspaceResources(wrangler);
  if (config.doIndexId !== doIndex) {
    config.doIndexId = doIndex;
    saveConfig(root, config);
  }
  warnOldStream(wrangler, config.streamId);
  writeWranglerConfigs(root, config);
  at("secrets");
  const secrets = !only || only.includes("workspace-objects") || only.includes("api") ? await step("Session secret", () => sessionSecrets(root, wrangler, false)) : {};
  // A new key makes everything sealed with the old one unreadable, so an unattended deploy never makes one.
  if (process.env.CI && Object.keys(secrets).length) bail("LOGLANE_SESSION_SECRET is missing from a deployed worker. Run loglane deploy yourself to set a new one.");
  // A new shared secret must reach both workers, whatever --only says.
  const targets = only && secrets.api ? [...new Set<AppName>([...only, "workspace-objects", "api"])] : only;
  await deployApps(root, wrangler, config, { only: targets, secrets });
  p.outro(`Deployed to https://${config.appHost}`);
}

async function auth(provider: Provider, off: boolean) {
  const root = findRepoRoot(process.cwd()) ?? bail("Run loglane auth from your Loglane checkout.");
  const config = loadConfig(root) ?? bail("No loglane.config.json. Run loglane install first.");
  const wrangler = new Wrangler(root, config.accountId);
  const { label, configKey, secret } = PROVIDERS[provider];
  p.intro(`Sign in with ${label}`);
  if (!config.doIndexId) bail("This install predates workspaces. Run loglane deploy first.");
  if (off) {
    delete config[configKey];
  } else {
    const answer = await promptProvider(provider, config, config[configKey]);
    if (answer.clientSecret) {
      writeWranglerConfigs(root, config);
      const cwd = join(root, "apps", "api");
      await step(`Set ${secret}`, () =>
        wrangler.withSecretsFile({ [secret]: answer.clientSecret }, (file) => wrangler.run(["secret", "bulk", file, "-c", "wrangler.generated.jsonc"], { cwd })),
      );
    }
    config[configKey] = answer.clientId;
  }
  saveConfig(root, config);
  await deployApps(root, wrangler, config, { only: ["api"] });
  p.outro(off ? `Sign in with ${label} is off.` : `Sign in with ${label} is on.`);
}

// The wizard reports its own errors through clack and exits 1, as it always has. A Stopped has said why already.
async function guarded(fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (error) {
    if (!(error instanceof Stopped)) p.log.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

const RUN_FROM = "Outside a Loglane checkout, it downloads one into ./loglane first.";

export const selfHostCommands: Command[] = [
  {
    name: "install",
    description: "Provision Cloudflare resources and deploy Loglane (interactive)",
    examples: ["bunx loglane install", RUN_FROM],
    execute: () => guarded(() => (findRepoRoot(process.cwd()) ? countedInCheckout("install", install) : installFromAnywhere())),
  },
  {
    name: "deploy",
    description: "Regenerate wrangler configs from loglane.config.json and deploy",
    options: [{ flag: "--only <apps>", description: "Comma-separated: workspace-objects, user-objects, alert-objects, api, ingest, web (default all, in that order)" }],
    examples: ["loglane deploy", "loglane deploy --only api,web", "git pull && loglane deploy"],
    execute: (_ctx, args) => guarded(() => countedInCheckout("deploy", (installId) => deploy(typeof args.flags.only === "string" ? args.flags.only : undefined, installId))),
  },
  ...PROVIDER_LIST.map(
    (provider): Command => ({
      name: `auth ${provider}`,
      description: `Turn on sign in with ${PROVIDERS[provider].label}: set the OAuth client ID and secret, then deploy the api`,
      options: [{ flag: "--off", description: `Turn sign in with ${PROVIDERS[provider].label} off`, type: "boolean" }],
      examples: [`loglane auth ${provider}`, `loglane auth ${provider} --off`],
      execute: (_ctx, args) => guarded(() => auth(provider, args.flags.off === true)),
    }),
  ),
];
