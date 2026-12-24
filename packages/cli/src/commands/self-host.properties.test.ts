import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import * as p from "@clack/prompts";
import * as hegel from "@hegeldev/hegel";
import * as gs from "@hegeldev/hegel/generators";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, relative } from "node:path";
import type { Args } from "../command";
import { APP_NAMES, APPS, type AppName, loadConfig, type LoglaneConfig, NAMES, saveConfig } from "../config";
import { Wrangler } from "../wrangler";
import { selfHostCommands } from "./self-host";

// The installer against a Cloudflare account held in memory, with every prompt answered. Only wrangler's own calls are
// replaced: the checkout, its config files and the secrets files are real.

const TOKEN = "runtime-token-0123456789abcdef";
const ACCOUNT = "0123456789abcdef0123456789abcdef";

class Exit extends Error {}

class Cloud {
  /** Everything made, as "kind name". Making one twice fails, as Cloudflare does. */
  made = new Set<string>();
  secrets = new Map<AppName, Record<string, string>>();
  deployed: AppName[] = [];
  secretFiles: string[] = [];
  lifecycle: { rules: unknown[] } | null = null;
  oldStream = false;
  calls = 0;
  /** The number of the wrangler call that fails, if any. */
  failAt = Number.POSITIVE_INFINITY;

  constructor(readonly root: string) {}

  private create(kind: string, name: string) {
    if (this.made.has(`${kind} ${name}`)) return { ok: false, stdout: "", stderr: `${name} already exists` };
    this.made.add(`${kind} ${name}`);
    return { ok: true, stdout: "", stderr: "" };
  }

  private named(kind: string) {
    return [...this.made].filter((entry) => entry.startsWith(`${kind} `)).map((entry) => entry.slice(kind.length + 1));
  }

  private keepSecrets(app: AppName, file: string) {
    this.secretFiles.push(file);
    this.secrets.set(app, { ...this.secrets.get(app), ...JSON.parse(readFileSync(file, "utf8")) });
  }

  answer(args: string[], cwd: string): { ok: boolean; stdout: string; stderr: string } {
    const command = args.join(" ");
    const said = (value: unknown) => ({ ok: true, stdout: typeof value === "string" ? value : JSON.stringify(value), stderr: "" });
    const app = APP_NAMES.find((name) => APPS[name].dir === relative(this.root, cwd)) as AppName;
    if (++this.calls === this.failAt) return { ok: false, stdout: "", stderr: "A network error" };
    if (command.startsWith("whoami")) return said({ accounts: [{ id: ACCOUNT, name: "Acme" }] });
    if (command.startsWith("d1 create")) return this.create("d1", args[2] as string);
    if (command.startsWith("d1 list")) return said(this.named("d1").map((name) => ({ name, uuid: `id-of-${name}` })));
    if (command.startsWith("queues create")) return this.create("queue", args[2] as string);
    if (command.startsWith("kv namespace create")) return this.create("kv", args[3] as string);
    if (command.startsWith("kv namespace list")) return said(this.named("kv").map((title) => ({ title, id: `id-of-${title}` })));
    if (command.startsWith("r2 bucket create")) return this.create("bucket", args[3] as string);
    if (command.startsWith("r2 bucket lifecycle set")) {
      this.lifecycle = JSON.parse(readFileSync(args[args.indexOf("--file") + 1] as string, "utf8"));
      return said("");
    }
    if (command.startsWith("basin pipelines streams create")) {
      const created = this.create("stream", args[4] as string);
      if (created.ok) this.oldStream = false;
      return created;
    }
    if (command.startsWith("basin pipelines streams list")) return said(this.named("stream").map((name) => ({ name, id: `id-of-${name}` })));
    if (command.startsWith("basin pipelines streams get")) return said(this.oldStream ? "{}" : '{"schema":["workspaceId"]}');
    if (command.startsWith("basin pipelines streams delete")) return said(String(this.made.delete(`stream ${args[4]}`)));
    if (command.startsWith("basin pipelines sinks list"))
      return said(
        args.at(-1) === "1"
          ? this.named("sink")
              .map((name) => `{ name: '${name}' }`)
              .join()
          : "",
      );
    if (command.startsWith("basin pipelines sinks create")) return this.create("sink", args[4] as string);
    if (command.startsWith("basin pipelines sinks delete")) return said(String(this.made.delete(`sink ${args[4]}`)));
    if (command.startsWith("basin pipelines create")) return this.create("pipeline", args[3] as string);
    if (command.startsWith("basin pipelines delete")) return said(String(this.made.delete(`pipeline ${args[3]}`)));
    if (command.startsWith("secret list")) {
      if (!this.deployed.includes(app)) return { ok: false, stdout: "", stderr: `Worker "${APPS[app].worker}" not found.` };
      return said(Object.keys(this.secrets.get(app) ?? {}).map((name) => ({ name })));
    }
    if (command.startsWith("secret bulk")) {
      this.keepSecrets(app, args[2] as string);
      return said("");
    }
    if (args[0] === "deploy") {
      // Every deploy reads the config that was generated for its worker.
      expect(readFileSync(join(cwd, "wrangler.generated.jsonc"), "utf8")).toContain(`"name": "${APPS[app].worker}"`);
      const file = args[args.indexOf("--secrets-file") + 1];
      if (args.includes("--secrets-file")) this.keepSecrets(app, file as string);
      this.deployed.push(app);
      return said("");
    }
    if (/^(login|basin catalog|d1 migrations apply)/.test(command)) return said("");
    throw new Error(`The fake account has no answer for: wrangler ${command}`);
  }
}

let root: string;
let bin: string;
let cloud: Cloud;
let printed: string;
let reports: Array<Record<string, unknown>>;
/** Answers by the start of the prompt's message, the longest first. A symbol cancels. */
let answers: Record<string, string | boolean | symbol>;
const PATH = process.env.PATH;
const CI = process.env.CI;

const CANCEL = Symbol("cancel");

beforeAll(() => {
  // Programs that write down how they were run and succeed. `git clone` leaves a checkout behind.
  bin = mkdtempSync(join(tmpdir(), "loglane-bin-"));
  for (const name of ["docker", "bun", "git"]) {
    const clone = name === "git" ? `[ "$1" = clone ] && mkdir -p "$5/apps/api" && echo '{ "name": "loglane" }' > "$5/package.json"\n` : "";
    writeFileSync(
      join(bin, name),
      `#!/bin/sh\necho "$(basename "$PWD"): ${name} $*" >> "${bin}/ran"\n[ -z "$LOGLANE_INSTALL_ID" ] || echo "$LOGLANE_INSTALL_ID" > "${bin}/id"\n${clone}exit 0\n`,
    );
    chmodSync(join(bin, name), 0o755);
  }
});
afterAll(() => rmSync(bin, { recursive: true, force: true }));

beforeEach(() => {
  process.env.PATH = `${bin}${delimiter}${PATH}`;
  delete process.env.CI;
  const answer = (async ({ message, validate, initialValue }: { message: string; validate?: (value: string) => unknown; initialValue?: unknown }) => {
    const key = Object.keys(answers)
      .filter((start) => message.startsWith(start))
      .sort((a, b) => b.length - a.length)[0];
    const given = key === undefined ? initialValue : answers[key];
    if (given === undefined) throw new Error(`No answer for the prompt: ${message}`);
    const refused = typeof given === "string" ? validate?.(given) : undefined;
    if (refused) throw new Error(`The prompt refused "${String(given)}": ${String(refused)}`);
    return given;
  }) as never;
  const quiet = (text?: string) => {
    printed += `${text ?? ""}\n`;
  };
  for (const prompt of ["text", "password", "confirm", "select"] as const) spyOn(p, prompt).mockImplementation(answer);
  for (const print of ["note", "intro", "outro", "cancel"] as const) spyOn(p, print).mockImplementation(quiet);
  for (const level of ["info", "warn", "error", "step"] as const) spyOn(p.log, level).mockImplementation(quiet);
  spyOn(p, "isCancel").mockImplementation(((value: unknown) => value === CANCEL) as never);
  spyOn(p, "spinner").mockImplementation((() => ({ start: quiet, stop: quiet, message: quiet })) as never);
  spyOn(console, "log").mockImplementation(quiet);
  spyOn(process, "cwd").mockImplementation(() => root);
  spyOn(process, "exit").mockImplementation((() => {
    throw new Exit();
  }) as never);
  spyOn(globalThis, "fetch").mockImplementation((async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") reports.push(JSON.parse(String(init.body)));
    return new Response("{}", { status: new URL(url).hostname === "api.cloudflare.com" && new Headers(init?.headers).get("authorization") !== `Bearer ${TOKEN}` ? 401 : 200 });
  }) as never);
  spyOn(Wrangler.prototype, "run").mockImplementation((args, options = {}) => {
    const result = cloud.answer(args, options.cwd ?? root);
    if (!result.ok && !options.allowFailure) throw new Error(result.stderr);
    return result;
  });
});

afterEach(() => {
  mock.restore();
  process.env.PATH = PATH;
  if (CI === undefined) delete process.env.CI;
  else process.env.CI = CI;
});

/** Runs `body` in a new checkout, against a new account. */
async function inCheckout(body: () => Promise<void>) {
  root = mkdtempSync(join(tmpdir(), "loglane-install-"));
  writeFileSync(join(root, "package.json"), '{ "name": "loglane" }');
  for (const { dir } of Object.values(APPS)) mkdirSync(join(root, dir), { recursive: true });
  cloud = new Cloud(root);
  printed = "";
  reports = [];
  try {
    await body();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** Runs a command, and says whether it finished rather than exiting. */
async function run(name: string, flags: Args["flags"] = {}): Promise<boolean> {
  try {
    await selfHostCommands.find((command) => command.name === name)?.execute({} as never, { flags, positional: [] });
    return true;
  } catch (error) {
    if (error instanceof Exit) return false;
    throw error;
  }
}

const outcomes = () => reports.map(({ outcome, step }) => (step === undefined ? [outcome] : [outcome, step]));
const sealingKeys = () => (["workspace-objects", "api"] as const).map((app) => cloud.secrets.get(app)?.LOGLANE_SESSION_SECRET);
const RESOURCES = [
  `d1 ${NAMES.d1}`,
  `d1 ${NAMES.doIndex}`,
  `queue ${NAMES.alertsQueue}`,
  `queue ${NAMES.internalEventsQueue}`,
  `kv ${NAMES.kv}`,
  `bucket ${NAMES.bucket}`,
  `bucket ${NAMES.snapshotsBucket}`,
  `bucket ${NAMES.sourceMapsBucket}`,
  `bucket ${NAMES.aiContentBucket}`,
  `stream ${NAMES.stream}`,
  `sink ${NAMES.sink}`,
  `pipeline ${NAMES.pipeline}`,
];
const domains = gs.fromRegex("([a-z][a-z0-9]{0,8}\\.){1,2}(com|dev|io)", { fullmatch: true });
const INSTALL = { "Paste the runtime": TOKEN, "Sign in with": false, "Send sign-in codes": "codes@example.com", "Retention in days": "30" };
const CONFIG: LoglaneConfig = {
  accountId: ACCOUNT,
  domain: "logs.example.com",
  appHost: "logs.example.com",
  d1Id: "id-of-loglane",
  doIndexId: `id-of-${NAMES.doIndex}`,
  kvId: "id-of-loglane",
  streamId: `id-of-${NAMES.stream}`,
  retentionDays: 30,
  retentionContainer: true,
  tokenRateLimitPerMinute: 10_000,
};

test("an install that stops at any step, or finds some of its resources, ends the same when it is run again", () =>
  hegel.testAsync(
    async (tc) => {
      const domain = tc.draw(domains, "domain");
      const existing = tc.draw(gs.arrays(gs.sampledFrom(RESOURCES), { maxSize: 4 }), "existing");
      const oldStream = tc.draw(gs.booleans(), "oldStream");
      const failAt = tc.draw(gs.integers({ minValue: 1, maxValue: 60 }), "failAt");
      const retention = tc.draw(gs.integers({ minValue: 2, maxValue: 400 }), "retention");
      const github = tc.draw(gs.booleans(), "github");
      await inCheckout(async () => {
        answers = {
          ...INSTALL,
          Domain: ` ${domain.toUpperCase()} `,
          "Retention in days": String(retention),
          "Sign in with GitHub": github,
          "GitHub client ID": "github-id",
          "GitHub client secret": "github-secret",
          "The stream": true,
        };
        for (const resource of existing) cloud.made.add(resource);
        cloud.oldStream = oldStream && existing.includes(`stream ${NAMES.stream}`);
        cloud.failAt = failAt;
        await run("install");
        cloud.failAt = Number.POSITIVE_INFINITY;
        cloud.deployed = [];
        expect(await run("install"), printed).toBe(true);

        expect([...cloud.made].sort()).toEqual([...RESOURCES].sort());
        // AI prompts expire with the events.
        expect(cloud.lifecycle?.rules).toMatchObject([{ deleteObjectsTransition: { condition: { type: "Age", maxAge: retention * 86_400 } } }]);
        expect(cloud.oldStream).toBe(false);
        expect(cloud.deployed).toEqual(APP_NAMES);
        const [objects, api] = sealingKeys();
        expect(objects).toMatch(/^[\w-]{43}$/);
        expect(api).toBe(objects as string);
        expect(cloud.secrets.get("api")).toMatchObject({ BASIN_SQL_TOKEN: TOKEN, ANALYTICS_ENGINE_API_TOKEN: TOKEN, LAKE_CATALOG_TOKEN: TOKEN });
        expect(cloud.secrets.get("api")?.GITHUB_CLIENT_SECRET).toBe(github ? "github-secret" : (undefined as never));
        expect(loadConfig(root)).toMatchObject({ ...CONFIG, domain, appHost: domain, retentionDays: retention, authEmailFrom: "codes@example.com" });
        expect(loadConfig(root)?.githubClientId).toBe(github ? "github-id" : undefined);

        // No secret stays on disk or on the screen.
        for (const secret of [TOKEN, objects as string, "github-secret"]) {
          expect(readFileSync(join(root, "loglane.config.json"), "utf8")).not.toContain(secret);
          expect(printed).not.toContain(secret);
        }
        expect(cloud.secretFiles.filter((file) => existsSync(file))).toEqual([]);
        // The report holds a random id and nothing that names the deployment.
        expect(reports.at(-1)).toEqual({
          event: "loglane.installation",
          installId: loadConfig(root)?.installId,
          command: "install",
          outcome: "completed",
          version: expect.any(String),
        });
      });
    },
    { testCases: 60 },
  ));

test("a deploy ships the workers it was asked for, in order, and both sealing workers keep one key", () =>
  hegel.testAsync(
    async (tc) => {
      const only = tc.draw(gs.arrays(gs.sampledFrom(APP_NAMES), { maxSize: 3 }), "only");
      const holders = tc.draw(gs.arrays(gs.sampledFrom(["workspace-objects", "api"] as const), { maxSize: 2 }), "holders");
      const ci = tc.draw(gs.booleans(), "ci");
      await inCheckout(async () => {
        answers = {};
        saveConfig(root, CONFIG);
        cloud.made.add(`stream ${NAMES.stream}`);
        for (const app of holders) cloud.secrets.set(app, { LOGLANE_SESSION_SECRET: "kept" });
        cloud.deployed = [...APP_NAMES];
        if (ci) process.env.CI = "true";
        else delete process.env.CI;

        const before = cloud.deployed.length;
        const finished = await run("deploy", only.length ? { only: only.join(",") } : {});
        const deployed = cloud.deployed.slice(before);
        const keyLost = new Set(holders).size < 2;
        const seals = !only.length || only.includes("api") || only.includes("workspace-objects");

        // A new key makes what the old one sealed unreadable, so an unattended deploy stops instead.
        expect(finished, printed).toBe(!(ci && keyLost && seals));
        if (!finished) return expect(deployed).toEqual([]);
        const wanted = new Set<AppName>([...(only.length ? only : APP_NAMES), ...(keyLost && seals ? (["workspace-objects", "api"] as const) : [])]);
        expect(deployed).toEqual(APP_NAMES.filter((app) => wanted.has(app)));
        const [objects, api] = sealingKeys();
        if (seals) expect(objects).toBe(api as string);
        if (!keyLost) expect(objects).toBe("kept");
      });
    },
    { testCases: 60 },
  ));

test("turning a provider on and off changes its client id, deploys only the api, and keeps the secret out of the config", async () => {
  for (const [provider, label, key, secret] of [
    ["github", "GitHub", "githubClientId", "GITHUB_CLIENT_SECRET"],
    ["google", "Google", "googleClientId", "GOOGLE_CLIENT_SECRET"],
  ] as const) {
    await inCheckout(async () => {
      saveConfig(root, CONFIG);
      answers = { [`${label} client ID`]: " the-id ", [`${label} client secret`]: "the-secret" };
      expect(await run(`auth ${provider}`)).toBe(true);
      expect(loadConfig(root)?.[key]).toBe("the-id");
      expect(cloud.secrets.get("api")).toEqual({ [secret]: "the-secret" });
      expect(cloud.deployed).toEqual(["api"]);
      expect(readFileSync(join(root, "loglane.config.json"), "utf8")).not.toContain("the-secret");

      expect(await run(`auth ${provider}`, { off: true })).toBe(true);
      expect(loadConfig(root)).toEqual(CONFIG);
      expect(cloud.deployed).toEqual(["api", "api"]);
    });
  }
});

test("an install that does not finish reports where it stopped, whether it was cancelled, refused or failed", async () => {
  const ends = async (given: typeof answers, expected: unknown[], failAt = Number.POSITIVE_INFINITY) =>
    inCheckout(async () => {
      answers = { ...INSTALL, Domain: "logs.example.com", ...given };
      cloud.failAt = failAt;
      expect(await run("install")).toBe(false);
      expect(outcomes()).toEqual([["started"], expected]);
      expect(new Set(reports.map(({ installId }) => installId)).size).toBe(1);
      expect(JSON.stringify(reports)).not.toContain("example.com");
    });
  await ends({ Domain: CANCEL }, ["cancelled", "domain"]);
  await ends({ "Paste the runtime": CANCEL }, ["cancelled", "runtime-token"]);
  await ends({ "Paste the runtime": "a-token-cloudflare-refuses" }, ["failed", "runtime-token"]);
  await ends({ "Retention in days": CANCEL }, ["cancelled", "retention"]);
  await ends({}, ["failed", "d1"], 3);
});

test("Ctrl-C while a program runs stops the install and counts as cancelled, even when the program says it worked", async () => {
  for (const ok of [true, false]) {
    await inCheckout(async () => {
      answers = { ...INSTALL, Domain: "logs.example.com" };
      const answer = cloud.answer.bind(cloud);
      let after = 0;
      let pressed = false;
      cloud.answer = (args, cwd) => {
        if (pressed) after++;
        if (args[0] !== "kv") return answer(args, cwd);
        pressed = true;
        process.kill(process.pid, "SIGINT");
        return ok ? answer(["kv", "namespace", "create", NAMES.kv], cwd) : { ok, stdout: "", stderr: "Killed" };
      };
      expect(await run("install")).toBe(false);
      expect(outcomes()).toEqual([["started"], ["cancelled", "kv"]]);
      // `kv create` and `kv list` are one step; nothing is made after it.
      expect(after).toBeLessThanOrEqual(1);
      expect([...cloud.made].some((entry) => entry.startsWith("bucket "))).toBe(false);
    });
  }
});

test("a continued install keeps its id and does not start again, and no report means no id", async () => {
  const id = "7d0f3c1e-52c4-4d0e-9a51-0c6f2f3b8a11";
  answers = { ...INSTALL, Domain: "logs.example.com" };
  try {
    process.env.LOGLANE_INSTALL_ID = id;
    await inCheckout(async () => {
      expect(await run("install"), printed).toBe(true);
      expect(outcomes()).toEqual([["completed"]]);
      expect(reports[0]?.installId).toBe(id);
      expect(loadConfig(root)?.installId).toBe(id);
    });
    process.env.LOGLANE_TELEMETRY = "0";
    await inCheckout(async () => {
      expect(await run("install"), printed).toBe(true);
      expect(reports).toEqual([]);
      expect(loadConfig(root)?.installId).toBeUndefined();
    });
  } finally {
    delete process.env.LOGLANE_INSTALL_ID;
    delete process.env.LOGLANE_TELEMETRY;
  }
});

test("what can't go on stops with a reason, and changes nothing", async () => {
  const stops = async (name: string, reason: string, flags: Args["flags"] = {}) => {
    printed = "";
    const made = [...cloud.made];
    expect(await run(name, flags)).toBe(false);
    expect(printed).toContain(reason);
    expect([...cloud.made]).toEqual(made);
    expect(cloud.deployed).toEqual([]);
  };
  await inCheckout(async () => {
    answers = { ...INSTALL, Domain: "logs.example.com", "Paste the runtime": "a-token-cloudflare-refuses" };
    await stops("install", "Cloudflare did not accept that token.");
    answers = { ...INSTALL, Domain: CANCEL };
    await stops("install", "Cancelled.");
    reports = [];
    await stops("deploy", "Run loglane install first.");
    expect(reports).toEqual([]);
    await stops("auth github", "Run loglane install first.");
    saveConfig(root, CONFIG);
    await stops("deploy", "--only takes", { only: "api,everything" });
    saveConfig(root, { ...CONFIG, doIndexId: "" });
    await stops("auth google", "Run loglane deploy first.");

    rmSync(join(root, "package.json"));
    await stops("deploy", "Run loglane deploy from your Loglane checkout.");
  });
});

test("outside a checkout, install gets one into ./loglane once and hands over to its installer", async () => {
  await inCheckout(async () => {
    rmSync(join(root, "package.json"));
    const ran = async () => {
      rmSync(join(bin, "ran"), { force: true });
      const finished = await run("install");
      const lines = readFileSync(join(bin, "ran"), "utf8").trim().split("\n");
      return { finished, commands: lines.filter((line) => !line.endsWith("--version")) };
    };
    answers = { "Download Loglane": false };
    expect(await ran()).toEqual({ finished: false, commands: [] });
    expect(outcomes()).toEqual([["started"], ["cancelled", "download"]]);
    reports = [];
    expect(existsSync(join(root, "loglane"))).toBe(false);

    answers = { "Download Loglane": true };
    const handedOver = ["loglane: bun install", "loglane: bun run loglane install"];
    const first = await ran();
    expect(first.finished).toBe(true);
    expect(first.commands[0]).toContain("git clone --depth 1 https://github.com/coreplanelabs/loglane");
    expect(first.commands.slice(1)).toEqual(handedOver);
    // The checkout's installer says how it ends, under the same id.
    expect(outcomes()).toEqual([["started"]]);
    expect(readFileSync(join(bin, "id"), "utf8").trim()).toBe(String(reports[0]?.installId));
    reports = [];
    // The checkout is there now: it is used, and nothing is asked.
    answers = {};
    expect(await ran()).toEqual({ finished: true, commands: handedOver });

    // Someone's own ./loglane is left alone.
    rmSync(join(root, "loglane", "package.json"));
    expect(await ran()).toEqual({ finished: false, commands: [] });
    expect(printed).toContain("is not a Loglane checkout");
    // The published CLI provisions nothing itself.
    expect(cloud.calls).toBe(0);
    expect(outcomes()).toEqual([["started"], ["started"], ["failed", "download"]]);
  });
});
