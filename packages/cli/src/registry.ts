import type { Command } from "./command";
import { GLOBAL_OPTIONS } from "./command";
import type { Styles } from "./output";

interface Node {
  command?: Command;
  children: Map<string, Node>;
}

export interface Group {
  description: string;
  section?: string;
}

// Descriptions for nouns and sub-nouns, and the section each top-level noun sits in on the root help.
export const GROUPS: Record<string, Group> = {
  login: { section: "Account", description: "Log in with the browser and save an API key" },
  logout: { section: "Account", description: "Forget the saved API key" },
  whoami: { section: "Account", description: "Show the deployment, workspace and key in use" },
  status: { section: "Account", description: "Check the deployment, the key and ingestion" },
  workspaces: { section: "Account", description: "The workspaces the key reaches" },
  query: { section: "Explore", description: "Run a telemetry query (JSON file or flags)" },
  sql: { section: "Explore", description: "Run a read-only SQL query over events" },
  events: { section: "Explore", description: "List matching events, newest first" },
  search: { section: "Explore", description: "Full-text search over events" },
  traces: { section: "Explore", description: "List traces and show one as a span tree" },
  keys: { section: "Explore", description: "Discover the fields seen on events" },
  values: { section: "Explore", description: "Top values of a field" },
  services: { section: "Explore", description: "Service health, breakdowns and the service map" },
  metrics: { section: "Explore", description: "Metric names and counter/histogram series" },
  queries: { section: "Library", description: "Saved queries" },
  dashboards: { section: "Library", description: "Dashboards, widgets and public share links" },
  "dashboards widgets": { description: "A dashboard's widgets" },
  "dashboards share": { description: "Public links to a dashboard or one widget" },
  markers: { section: "Library", description: "Deploy and incident markers on charts" },
  alerts: { section: "Alerting", description: "Alert rules, incidents, destinations and heartbeats" },
  "alerts rules": { description: "Alert rules on a calculation query" },
  "alerts incidents": { description: "Incidents opened by rules and heartbeats" },
  "alerts destinations": { description: "Where notifications go (webhook, Slack, Discord, email)" },
  "alerts heartbeats": { description: "Heartbeat monitors for cron jobs" },
  issues: { section: "Alerting", description: "Grouped exceptions" },
  datasets: { section: "Data", description: "Datasets and their ingest rules" },
  "datasets rules": { description: "A dataset's drop, sample, mask, remove and extract rules" },
  ingest: { section: "Data", description: "Send events with an ingest token" },
  "source-maps": { section: "Data", description: "Source maps that make minified browser stack traces readable" },
  tokens: { section: "Data", description: "Ingest tokens (API keys are managed in the web app)" },
  settings: { section: "Data", description: "Workspace settings and endpoints" },
  health: { section: "Data", description: "Check that the deployment answers" },
  api: { section: "Data", description: "Call any API route (advanced)" },
  install: { section: "Self-host", description: "Provision Cloudflare resources and deploy (interactive)" },
  deploy: { section: "Self-host", description: "Regenerate wrangler configs and deploy" },
  auth: { section: "Self-host", description: "Turn on sign in with GitHub or Google" },
};

const SECTIONS = ["Account", "Explore", "Library", "Alerting", "Data", "Self-host"];

export class Registry {
  private root: Node = { children: new Map() };
  private all: Command[] = [];

  register(command: Command): void {
    this.all.push(command);
    let node = this.root;
    for (const part of command.name.split(/\s+/)) {
      let child = node.children.get(part);
      if (!child) {
        child = { children: new Map() };
        node.children.set(part, child);
      }
      node = child;
    }
    node.command = command;
  }

  node(path: string[]): Node | null {
    let node: Node | undefined = this.root;
    for (const part of path) {
      node = node.children.get(part);
      if (!node) return null;
    }
    return node;
  }

  hasChild = (path: string[], word: string): boolean => Boolean(this.node(path)?.children.has(word));

  commands(): Command[] {
    return [...this.all];
  }

  /** Every command under a path, in registration order. */
  under(path: string[]): Command[] {
    const prefix = path.join(" ");
    return this.all.filter((command) => command.name === prefix || command.name.startsWith(`${prefix} `));
  }

  suggest(word: string, path: string[] = []): string | null {
    const node = this.node(path);
    if (!node) return null;
    let best: { name: string; distance: number } | null = null;
    for (const candidate of node.children.keys()) {
      const distance = editDistance(word.toLowerCase(), candidate);
      const close = distance <= 2 && distance * 2 <= candidate.length;
      const prefix = candidate.startsWith(word) && word.length >= 2;
      if (!close && !prefix) continue;
      const score = prefix ? 0 : distance;
      if (!best || score < best.distance) best = { name: candidate, distance: score };
    }
    return best ? [...path, best.name].join(" ") : null;
  }
}

function editDistance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = prev[0] as number;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const next = Math.min((prev[j] as number) + 1, (prev[j - 1] as number) + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = prev[j] as number;
      prev[j] = next;
    }
  }
  return prev[b.length] as number;
}

// ---------- help ----------

function usageOf(command: Command): string {
  if (command.usage) return command.usage;
  const parts = [`loglane ${command.name}`];
  for (const p of command.positional ?? []) {
    const token = p.required === false ? `[${p.name}]` : `<${p.name}>`;
    parts.push(p.variadic ? `${token}...` : token);
  }
  if (command.options?.length) parts.push("[options]");
  return parts.join(" ");
}

export function renderRootHelp(registry: Registry, s: Styles, status: string | null): string {
  const lines: string[] = [];
  if (status) lines.push(s.dim(status), "");
  lines.push(`${s.bold("loglane")}: query and manage your Loglane telemetry from the terminal`, "");
  lines.push(`${s.bold("Usage:")} loglane <command> [subcommand] [options]`, "");
  const tops = [...new Set(registry.commands().map((command) => command.name.split(" ")[0] as string))];
  const width = Math.max(...tops.map((top) => top.length)) + 2;
  for (const section of SECTIONS) {
    const inSection = tops.filter((top) => GROUPS[top]?.section === section);
    if (!inSection.length) continue;
    lines.push(s.bold(`${section}:`));
    for (const top of inSection) lines.push(`  ${s.cyan(top.padEnd(width))}${s.dim(GROUPS[top]?.description ?? "")}`);
  }
  lines.push("", `${s.bold("Global flags:")} --url <origin>  --profile <name>  --api-key <key>  --workspace <id|slug>  --json`);
  lines.push("              --output text|json  --timeout <s>  --verbose  --no-color  --help", "");
  lines.push(s.dim("Add --help to any command for its flags and examples, e.g. loglane alerts rules create --help"));
  return `${lines.join("\n")}\n`;
}

export function renderGroupHelp(registry: Registry, path: string[], s: Styles): string {
  const commands = registry.under(path);
  const prefix = path.join(" ");
  const lines: string[] = [];
  const description = GROUPS[prefix]?.description;
  if (description) lines.push(description, "");
  lines.push(`${s.bold("Usage:")} loglane ${prefix} <command> [options]`, "", s.bold("Commands:"));
  const width = Math.max(...commands.map((command) => command.name.length)) + 2;
  for (const command of commands) lines.push(`  ${s.cyan(command.name.padEnd(width))}${s.dim(command.description)}`);
  lines.push("", s.dim(`Run loglane ${prefix} <command> --help for its flags and examples.`));
  return `${lines.join("\n")}\n`;
}

export function renderCommandHelp(command: Command, s: Styles): string {
  const lines: string[] = [command.description, "", `${s.bold("Usage:")} ${usageOf(command)}`];
  if (command.positional?.length) {
    lines.push("", s.bold("Arguments:"));
    const width = Math.max(...command.positional.map((p) => p.name.length)) + 2;
    for (const p of command.positional) lines.push(`  ${s.cyan(p.name.padEnd(width))}${p.description}${p.required === false ? s.dim(" (optional)") : ""}`);
  }
  if (command.options?.length) {
    lines.push("", s.bold("Options:"));
    const width = Math.max(...command.options.map((o) => o.flag.length)) + 2;
    for (const o of command.options) lines.push(`  ${s.cyan(o.flag.padEnd(width))}${o.description}`);
  }
  if (command.examples?.length) {
    lines.push("", s.bold("Examples:"));
    for (const example of command.examples) lines.push(`  ${s.dim(example)}`);
  }
  const globals = GLOBAL_OPTIONS.map((o) => o.flag.split(" ")[0]).join(" ");
  lines.push("", s.dim(`Global flags: ${globals}`));
  return `${lines.join("\n")}\n`;
}
