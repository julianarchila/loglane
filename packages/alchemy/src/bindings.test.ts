import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as cli from "../../cli/src/config";

// The installer and this package describe the same deployment. A binding the installer gives a worker, and this package
// does not, fails here: that is how a change from upstream shows up.

// Left out on purpose: email needs a domain onboarded to Email Service.
const LEFT_OUT = ["EMAIL"];

const config: cli.LoglaneConfig = {
  accountId: "a",
  domain: "example.com",
  appHost: "example.com",
  d1Id: "d",
  doIndexId: "i",
  kvId: "k",
  streamId: "s",
  retentionDays: 30,
  retentionContainer: false,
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

const source = readFileSync(new URL("./Loglane.ts", import.meta.url), "utf8");
const web = "ASSETS"; // Alchemy adds it with the static files.

for (const [app, { generate }] of Object.entries(cli.APPS)) {
  test(`${app} has every binding of the installer's`, () => {
    const names = bindingNames(generate(config)).filter((name) => name !== web && !LEFT_OUT.includes(name));
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((name) => !new RegExp(`\\b${name}\\b`).test(source))).toEqual([]);
  });
}
