// Counts self-hosted deployments: one request when `install` starts, and one when `install` or `deploy` ends. Each holds
// a random id kept in loglane.config.json, the command, how it went, the step it stopped at if it did not finish and the
// CLI's version, and nothing about the deployment or what it stores.
import type { LoglaneConfig } from "./config";

const ENDPOINT = "https://api.polylane.com/v1/telemetry/loglane";
const TIMEOUT_MS = 2000;

/** Where an install or a deploy can stop, in the order an install gets there. Polylane keeps only the steps it knows:
 * add a new one to its api-cli-telemetry first. The docs list them (self-host/configuration). */
export const INSTALL_STEPS = [
  "requirements",
  "download",
  "dependencies",
  "account",
  "domain",
  "runtime-token",
  "sign-in",
  "retention",
  "docker",
  "d1",
  "queues",
  "kv",
  "r2",
  "catalog",
  "pipelines",
  "secrets",
  "migrations",
  "build",
  "deploy",
] as const;
export type InstallStep = (typeof INSTALL_STEPS)[number];

export interface InstallReport {
  installId: string;
  command: "install" | "deploy";
  outcome: "started" | "completed" | "failed" | "cancelled";
  /** The step that failed or was cancelled. */
  step?: InstallStep;
  version: string;
}

type Env = Record<string, string | undefined>;

const off = (value: string | undefined) => value !== undefined && ["", "0", "false", "no", "off"].includes(value.toLowerCase());

/** Off with DO_NOT_TRACK=1 or LOGLANE_TELEMETRY=0, in CI, and for Loglane Cloud's own deployment. */
export function reportsInstalls(env: Env, config: Pick<LoglaneConfig, "polylaneEventsService"> | null): boolean {
  if (env.DO_NOT_TRACK !== undefined && !off(env.DO_NOT_TRACK)) return false;
  if (off(env.LOGLANE_TELEMETRY)) return false;
  if (env.CI !== undefined && !off(env.CI)) return false;
  return !config?.polylaneEventsService;
}

/** Carries the id from `bunx loglane install` to the installer of the checkout it downloads, so both count as one. */
export const INSTALL_ID_ENV = "LOGLANE_INSTALL_ID";

export function continuedInstallId(env: Env): string | undefined {
  const id = env[INSTALL_ID_ENV];
  return id && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) ? id : undefined;
}

export const REPORT_NOTICE =
  "Loglane counts installs: when an install starts, and when an install or a deploy ends, it sends a random id, the command, how it went, the step it stopped at if it didn't finish, and Loglane's version. Nothing else.\nTo turn that off, set LOGLANE_TELEMETRY=0 or DO_NOT_TRACK=1.";

/** Best effort: a report that is refused, fails or takes over two seconds is dropped. */
export async function reportInstall(report: InstallReport, env: Env = process.env, send: typeof fetch = fetch): Promise<void> {
  try {
    await send(env.LOGLANE_TELEMETRY_ENDPOINT || ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": `loglane-cli/${report.version}` },
      body: JSON.stringify({
        event: "loglane.installation",
        installId: report.installId,
        command: report.command,
        outcome: report.outcome,
        step: report.step,
        version: report.version,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    // Counting must never change what the command did.
  }
}
