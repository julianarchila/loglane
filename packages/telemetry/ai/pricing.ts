import type { AiCost, AiSpan, AiUsage } from "./span";
import prices from "./prices.json";

// What a model call costs. The bundled list (prices.json, from models.dev; `bun scripts/update-ai-prices.ts`
// refreshes it) holds each provider's list prices; a workspace's own prices come before it.

/** US dollars per million tokens. */
export interface AiRates {
  input: number;
  output: number;
  /** Absent: cached tokens cost what other input does. */
  cacheRead?: number | null;
  cacheWrite?: number | null;
}

/** A workspace's own price for the models whose name matches (`*` matches any run of characters). */
export interface AiPriceOverride extends AiRates {
  model: string;
}

// [input, output, cache read, cache write], then the same for prompts over a number of tokens.
type Row = [number, number, number | null, number | null, Array<[number, number, number, number | null, number | null]>?];
const PRICES = prices as unknown as Record<string, Record<string, Row>>;

// The names instrumentations give a provider, to the names of the price list.
const PROVIDERS: Record<string, string> = {
  "aws.bedrock": "amazon-bedrock",
  aws_bedrock: "amazon-bedrock",
  bedrock: "amazon-bedrock",
  "azure.ai.openai": "azure",
  "azure.ai.inference": "azure",
  "az.ai.openai": "azure",
  "az.ai.inference": "azure",
  "gcp.gemini": "google",
  "gcp.gen_ai": "google",
  gemini: "google",
  google_genai: "google",
  "gcp.vertex_ai": "google-vertex",
  vertex_ai: "google-vertex",
  vertex: "google-vertex",
  x_ai: "xai",
  "x.ai": "xai",
  mistral_ai: "mistral",
  mistralai: "mistral",
  moonshot_ai: "moonshotai",
  moonshot: "moonshotai",
  together: "togetherai",
  together_ai: "togetherai",
  fireworks: "fireworks-ai",
  fireworks_ai: "fireworks-ai",
  cloudflare: "cloudflare-workers-ai",
  workersai: "cloudflare-workers-ai",
  "workers-ai": "cloudflare-workers-ai",
  workers_ai: "cloudflare-workers-ai",
};

// The providers whose own models others resell: where a model is looked up when its span does not name a provider
// the list knows, such as a gateway.
const FIRST_PARTY = ["openai", "anthropic", "google", "deepseek", "xai", "mistral", "cohere", "moonshotai", "alibaba", "perplexity", "cloudflare-workers-ai"];
// Models someone runs themselves have no list price.
const SELF_HOSTED = new Set(["ollama", "vllm", "lmstudio", "llamacpp", "llama_cpp", "transformers", "huggingface_local"]);

function row(provider: string, model: string): Row | undefined {
  const models = PRICES[provider];
  return models && Object.hasOwn(models, model) ? models[model] : undefined;
}

// Bedrock's names start with a region and a maker and end with a version (`us.anthropic.claude-…-v1:0`), and what sends
// a call may leave any of them out. The price without a region comes first: some regions charge more.
const unversioned = (model: string) => model.replace(/-v\d+(?::\d+)?$/, "");
let bedrock: Map<string, Row> | undefined;
function bedrockRow(model: string): Row | undefined {
  if (!bedrock) {
    bedrock = new Map();
    const rows = Object.entries(PRICES["amazon-bedrock"] ?? {}).map(([key, value]) => ({ parts: /^((?:us|eu|au|ca|jp|apac|global)\.)?[a-z0-9-]+\.(.+)$/.exec(key), value }));
    for (const regional of [false, true])
      for (const { parts, value } of rows) {
        const name = parts?.[2];
        if (name && Boolean(parts[1]) === regional && !bedrock.has(unversioned(name))) bedrock.set(unversioned(name), value);
      }
  }
  return bedrock.get(unversioned(model));
}

// The names a model may be listed under: as sent, without a path before it, and without a date after it.
function candidates(model: string): string[] {
  const name = model
    .trim()
    .toLowerCase()
    .replace(/^models\//, "");
  const names = [name];
  const last = name.startsWith("@") ? name : (name.split("/").at(-1) ?? name);
  if (last !== name) names.push(last);
  for (const known of [...names]) {
    const undated = known.replace(/[-@](?:\d{4}-\d{2}-\d{2}|\d{8})$/, "");
    if (undated !== known) names.push(undated);
  }
  return names;
}

function listed(provider: string | undefined, model: string): Row | undefined {
  const given = provider?.trim().toLowerCase();
  if (given && SELF_HOSTED.has(given)) return undefined;
  const named = given ? (PROVIDERS[given] ?? given) : undefined;
  const names = candidates(model);
  const providers: string[] = [];
  if (named && PRICES[named]) {
    providers.push(named);
    // Azure sells OpenAI's models at OpenAI's prices. Any other known provider that does not list a model sets its
    // own price for it, which is then unknown.
    if (named === "azure") providers.push("openai");
  } else {
    // `anthropic/claude-…`, as gateways name them.
    const prefix = model.includes("/") ? model.split("/")[0]?.toLowerCase() : undefined;
    const maker = prefix && (PROVIDERS[prefix] ?? prefix);
    if (maker && PRICES[maker]) providers.push(maker);
    providers.push(...FIRST_PARTY);
  }
  for (const candidate of providers) {
    for (const name of names) {
      // Vertex lists Anthropic's models with the version it serves unless asked for another.
      const found = row(candidate, name) ?? (candidate === "amazon-bedrock" ? bedrockRow(name) : candidate === "google-vertex" ? row(candidate, `${name}@default`) : undefined);
      if (found) return found;
    }
  }
  return undefined;
}

function matches(pattern: string, model: string): boolean {
  const escaped = pattern
    .trim()
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${escaped}$`, "i").test(model);
}

function ratesFor(span: Pick<AiSpan, "provider" | "model" | "requestModel">, inputTokens: number, overrides: readonly AiPriceOverride[]): AiRates | null {
  const models = [span.model, span.requestModel].filter((model): model is string => Boolean(model));
  for (const model of models) {
    const own = overrides.find((override) => matches(override.model, model));
    if (own) return own;
  }
  for (const model of models) {
    const found = listed(span.provider, model);
    if (!found) continue;
    const tier = (found[4] ?? []).filter(([over]) => inputTokens > over).sort((a, b) => b[0] - a[0])[0];
    const [input, output, cacheRead, cacheWrite] = tier ? [tier[1], tier[2], tier[3], tier[4]] : found;
    return { input, output, cacheRead, cacheWrite };
  }
  return null;
}

export function costOf(usage: AiUsage, rates: AiRates): number {
  const plainInput = Math.max(0, usage.inputTokens - usage.cacheReadTokens - usage.cacheWriteTokens);
  const total =
    plainInput * rates.input +
    usage.cacheReadTokens * (rates.cacheRead ?? rates.input) +
    usage.cacheWriteTokens * (rates.cacheWrite ?? rates.input) +
    usage.outputTokens * rates.output;
  return total / 1_000_000;
}

/** The cost of a model call: what the sender said, else worked out from its tokens. Null for anything but a model call that says what it used. */
export function priceSpan(span: AiSpan, overrides: readonly AiPriceOverride[] = []): AiCost | null {
  if (span.kind !== "model") return null;
  if (span.reportedCost !== undefined) return { cost: span.reportedCost, costSource: "reported" };
  // A call that failed, or whose sender counts no tokens, has nothing to price: its model may well have one.
  if (!span.usage) return null;
  const rates = ratesFor(span, span.usage.inputTokens, overrides);
  return rates ? { cost: costOf(span.usage, rates), costSource: "calculated" } : { costSource: "unpriced" };
}

/** What Loglane charges a model's tokens at, for the settings page; null when it knows no price. */
export function lookupRates(provider: string | undefined, model: string): AiRates | null {
  return ratesFor({ provider, model }, 0, []);
}

export const MAX_AI_PRICES = 200;
export const aiPricesKvKey = (workspaceId: string) => `ai-prices:${workspaceId}`;

/** A workspace's prices as read back from KV: anything unreadable is left out. */
export function sanitizeAiPrices(value: unknown): AiPriceOverride[] {
  if (!Array.isArray(value)) return [];
  const rate = (raw: unknown) => (typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : null);
  return value.slice(0, MAX_AI_PRICES).flatMap((raw): AiPriceOverride[] => {
    if (!raw || typeof raw !== "object") return [];
    const { model, input, output, cacheRead, cacheWrite } = raw as Record<string, unknown>;
    const [inputRate, outputRate] = [rate(input), rate(output)];
    if (typeof model !== "string" || !model.trim() || inputRate === null || outputRate === null) return [];
    return [{ model, input: inputRate, output: outputRate, cacheRead: rate(cacheRead), cacheWrite: rate(cacheWrite) }];
  });
}
