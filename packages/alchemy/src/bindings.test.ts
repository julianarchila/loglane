import { expect, test } from "bun:test";
import * as cli from "../../cli/src/config";
import { declared } from "./declared.fixture.ts";
import { ID } from "./ids.ts";

// The installer and this package describe the same deployment. A binding the installer gives a worker, and this package
// does not, fails here: that is how a change from upstream shows up.

const config: cli.LoglaneConfig = {
  accountId: "a",
  domain: "example.com",
  appHost: "example.com",
  d1Id: "d",
  doIndexId: "i",
  kvId: "k",
  streamId: "s",
  retentionDays: 30,
  retentionContainer: true,
  tokenRateLimitPerMinute: 1,
};

function bindingNames(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(bindingNames);
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, inner]) => {
    if (key === "vars") return Object.keys(inner as object);
    if ((key === "binding" || key === "name") && typeof inner === "string" && /^([A-Z][A-Z0-9_]+|Durable\w+)$/.test(inner)) return [inner];
    return bindingNames(inner);
  });
}

const web = "ASSETS"; // Alchemy adds it with the static files.
const WORKERS: Record<string, string> = {
  "workspace-objects": "WorkspaceObjects",
  "user-objects": "UserObjects",
  "alert-objects": "AlertObjects",
  api: "Api",
  ingest: ID.ingest,
  web: "Web",
};

for (const [app, { generate }] of Object.entries(cli.APPS)) {
  test(`${app} has every binding of the installer's`, async () => {
    const names = bindingNames(generate(config)).filter((name) => name !== web);
    const { bindings } = await declared({ domain: "example.com", emailFrom: "loglane@example.com" });
    const ours = bindings(WORKERS[app] ?? app);
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((name) => !ours.includes(name))).toEqual([]);
  });
}
