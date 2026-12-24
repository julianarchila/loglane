// Rewrites packages/telemetry/ai/prices.json, the list prices model calls are costed with, from https://models.dev
// (MIT). Run it with `bun scripts/update-ai-prices.ts` and read the diff before committing it.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const PROVIDERS = [
  "openai",
  "anthropic",
  "google",
  "google-vertex",
  "amazon-bedrock",
  "azure",
  "deepseek",
  "xai",
  "mistral",
  "groq",
  "cohere",
  "cloudflare-workers-ai",
  "togetherai",
  "fireworks-ai",
  "cerebras",
  "moonshotai",
  "alibaba",
  "perplexity",
  "openrouter",
];

type Cost = { input?: number; output?: number; cache_read?: number; cache_write?: number; tiers?: Array<Cost & { tier?: { type?: string; size?: number } }> };
type Source = Record<string, { models?: Record<string, { cost?: Cost }> }>;

const source = process.argv[2] ? ((await Bun.file(process.argv[2]).json()) as Source) : ((await (await fetch("https://models.dev/api.json")).json()) as Source);
const rates = (cost: Cost) => [cost.input ?? 0, cost.output ?? 0, cost.cache_read ?? null, cost.cache_write ?? null];

const lines: string[] = [];
for (const provider of PROVIDERS) {
  const models = Object.entries(source[provider]?.models ?? {}).flatMap(([name, { cost }]) => {
    if (!cost || cost.input === undefined) return [];
    const tiers = (cost.tiers ?? []).flatMap((tier) => (tier.tier?.type === "context" && tier.tier.size ? [[tier.tier.size, ...rates(tier)]] : []));
    return [`    ${JSON.stringify(name.toLowerCase())}: ${JSON.stringify([...rates(cost), ...(tiers.length ? [tiers] : [])])}`];
  });
  if (!models.length) throw new Error(`models.dev lists no prices for ${provider}`);
  lines.push(`  ${JSON.stringify(provider)}: {\n${models.sort().join(",\n")}\n  }`);
}
writeFileSync(join(import.meta.dir, "../packages/telemetry/ai/prices.json"), `{\n${lines.join(",\n")}\n}\n`);
console.log(`Wrote the prices of ${lines.length} providers.`);
