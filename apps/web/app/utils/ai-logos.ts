import type { LogoName } from "@loglane/logos/names";

// Whose logo stands for a model, a tool, or the framework or product that sent a span.

// A model's own name comes first: Claude on Bedrock is still Claude.
const MAKERS: ReadonlyArray<[RegExp, LogoName]> = [
  [/(^|[^a-z])claude/, "Anthropic"],
  [/(^|[^a-z])(gpt|chatgpt|o[1-9](?![a-z0-9])|text-embedding-|dall-e|whisper)/, "Openai"],
  [/(^|[^a-z])(gemini|gemma|lyria)|^deep-research/, "GoogleGemini"],
  [/(^|[^a-z])(mistral|mixtral|codestral|ministral|magistral|devstral|pixtral|voxtral)/, "Mistral"],
  [/(^|[^a-z])deepseek/, "Deepseek"],
  [/(^|[^a-z])grok/, "Xai"],
  // Before Llama: Nvidia names its versions of it llama-nemotron.
  [/nemotron|(^|[^a-z])nvidia/, "Nvidia"],
  [/(^|[^a-z])(llama|muse-)/, "Meta"],
  [/(^|[^a-z])(qwen|qwq)/, "Qwen"],
  [/(^|[^a-z])(kimi|moonshot)/, "Kimi"],
  [/(^|[^a-z])(glm|chatglm|zhipu|z-?ai[^a-z])/, "Zai"],
  [/(^|[^a-z])minimax/, "Minimax"],
  [/(^|[^a-z])(bytedance|doubao|seed-[0-9])/, "Bytedance"],
  [/(^|[^a-z])(tencent|hunyuan|hy[0-9])/, "Tencent"],
  [/(^|[^a-z])(xiaomi|mimo-)/, "Xiaomimimo"],
  [/(^|[^a-z])(stepfun|step-[0-9])/, "Stepfun"],
  [/(^|[^a-z])(baidu|ernie)/, "Baidu"],
  [/(^|[^a-z])(upstage|solar-(mini|pro))/, "Upstage"],
  [/(^|[^a-z])(command-|cohere|c4ai)/, "Cohere"],
  [/(^|[^a-z])sonar/, "Perplexity"],
  // Not every nova: Deepgram has a nova-3.
  [/(^|[^a-z])(amazon[./]|nova-(micro|lite|pro|premier))/, "Aws"],
  [/(^|[^a-z])phi-?[1-9]/, "Microsoft"],
  [/(^|[^a-z])granite/, "Ibm"],
  [/(^|[^a-z])voyage-/, "Voyage"],
  [/(^|[^a-z])jina-/, "Jina"],
  [/(^|[^a-z])(jamba|j2-)/, "Ai21"],
  [/(^|[^a-z])eleven_/, "Elevenlabs"],
  [/(^|[^a-z])flux/, "BlackForestLabs"],
  [/(^|[^a-z])(stable-|sd3|sdxl)/, "StabilityAi"],
];
const PROVIDERS: ReadonlyArray<[RegExp, LogoName]> = [
  [/anthropic/, "Anthropic"],
  [/azure/, "AzureOpenai"],
  [/openai/, "Openai"],
  [/bedrock/, "AwsBedrock"],
  [/gemini|vertex|google|gcp/, "GoogleGemini"],
  [/mistral/, "Mistral"],
  [/deepseek/, "Deepseek"],
  [/x[._-]?ai/, "Xai"],
  [/cohere/, "Cohere"],
  [/groq/, "Groq"],
  [/perplexity/, "Perplexity"],
  [/ollama/, "Ollama"],
  [/openrouter/, "Openrouter"],
  [/together/, "TogetherAi"],
  [/replicate/, "Replicate"],
  [/hugging/, "HuggingFace"],
  [/workers-?ai|cloudflare/, "CloudflareAi"],
  [/watsonx|ibm/, "Ibm"],
  [/fireworks/, "Fireworks"],
  [/cerebras/, "Cerebras"],
  [/alibaba|dashscope|qwen/, "Qwen"],
  [/moonshot/, "Kimi"],
  [/zhipu|(^|[^a-z])z[._-]?ai/, "Zai"],
  [/nvidia/, "Nvidia"],
  [/minimax/, "Minimax"],
  [/litellm/, "Litellm"],
  [/vercel|^gateway$/, "Vercel"],
  [/voyage/, "Voyage"],
  [/jina/, "Jina"],
  [/ai21/, "Ai21"],
  [/eleven/, "Elevenlabs"],
  [/assembly/, "Assemblyai"],
  [/baseten/, "Baseten"],
  [/deepinfra/, "Deepinfra"],
  [/sambanova/, "Sambanova"],
  [/silicon/, "Siliconflow"],
  [/nebius/, "Nebius"],
  [/novita/, "Novita"],
  [/stability/, "StabilityAi"],
  [/black[ _-]?forest|(^|[^a-z])bfl/, "BlackForestLabs"],
  [/(^|[^a-z])fal([^a-z]|$)/, "Fal"],
  [/vllm/, "Vllm"],
  [/lm[_-]?studio/, "LmStudio"],
];
export function modelLogo(model: string | null | undefined, provider?: string | null): LogoName | null {
  const find = (rules: typeof MAKERS, text: string | null | undefined) => (text ? rules.find(([pattern]) => pattern.test(text.toLowerCase()))?.[1] : undefined);
  return find(MAKERS, model) ?? find(PROVIDERS, provider) ?? null;
}

// Tools of a known product, by a word of their name: slack_read_channel, mcp__github__get_commit.
const TOOLS: Record<string, LogoName> = {
  slack: "Slack",
  github: "Github",
  stripe: "Stripe",
  notion: "Notion",
  linear: "Linear",
  cloudflare: "Cloudflare",
  sentry: "Sentry",
  datadog: "Datadog",
  discord: "Discord",
  hubspot: "Hubspot",
  intercom: "Intercom",
  postgres: "Postgresql",
  exa: "Exa",
  firecrawl: "Firecrawl",
  perplexity: "Perplexity",
  resend: "Resend",
  salesforce: "Salesforce",
  shopify: "Shopify",
  supabase: "Supabase",
  tavily: "Tavily",
  twilio: "Twilio",
  vercel: "Vercel",
  zendesk: "Zendesk",
};
export function toolLogo(tool: string | null | undefined): LogoName | null {
  for (const word of (tool ?? "").toLowerCase().split(/[^a-z0-9]+/)) if (Object.hasOwn(TOOLS, word)) return TOOLS[word] ?? null;
  return null;
}

// The frameworks and products that send AI spans, by the instrumentation that wrote the span, its provider or its service.
// Before a framework's own name comes what is built on it: LangGraph on LangChain.
const FRAMEWORKS: ReadonlyArray<[RegExp, LogoName]> = [
  [/claude[._-]?code/, "ClaudeCode"],
  [/com\.anthropic|claude-platform/, "Claude"],
  [/openclaw/, "Openclaw"],
  [/hermes/, "HermesAgent"],
  [/tanstack/, "Tanstack"],
  [/crew-?ai/, "Crewai"],
  [/pydantic[._-]?ai/, "PydanticAi"],
  [/langgraph/, "Langgraph"],
  [/langchain/, "Langchain"],
  [/langsmith/, "Langsmith"],
  [/llama[._-]?index/, "LlamaIndex"],
  [/mastra/, "Mastra"],
  [/copilotkit/, "Copilotkit"],
  [/litellm/, "Litellm"],
  [/openrouter/, "Openrouter"],
  [/openai[._-]?agents/, "Openai"],
  [/oh[._-]my[._-]pi|(^|[\s/@._-])omp([\s/._-]|$)/, "OhMyPi"],
  [/(^|[\s/@._-])pi[._-]coding/, "Pi"],
  [/opencode/, "Opencode"],
  [/codex/, "Codex"],
  [/gemini[._-]cli/, "GeminiCli"],
  [/github[._-]?copilot|copilot[._-]?(chat|cli)/, "GithubCopilot"],
  [/kilo[._-]?code/, "KiloCode"],
  [/roo[._-]?code/, "RooCode"],
  [/windsurf/, "Windsurf"],
  [/(^|[\s/@._-])cursor([\s/._-]|$)/, "Cursor"],
  [/(^|[\s/@._-])cline([\s/._-]|$)/, "Cline"],
  [/(^|[\s/@._-])goose([\s/._-]|$)/, "Goose"],
  [/(^|[\s/@._-])(dify)([\s/._-]|$)/, "Dify"],
  [/(^|[\s/@._-])n8n([\s/._-]|$)/, "N8n"],
  [/@ai-sdk/, "Vercel"],
];

type Source = Readonly<Record<string, unknown>>;
const lower = (source: Source, key: string) => (typeof source[key] === "string" ? source[key].toLowerCase() : "");
const framework = (text: string) => (text ? FRAMEWORKS.find(([pattern]) => pattern.test(text))?.[1] : undefined);

/** The logo of the framework or product whose instrumentation wrote a span of any kind. Null when nothing on it says. */
export function instrumentationLogo(source: Source, spanName = ""): LogoName | null {
  const value = (key: string) => lower(source, key);
  const scope = value("scope.name");
  // Two that name neither themselves nor their instrumentation leave it to the attributes only they write.
  const has = (prefix: string) => Object.keys(source).some((key) => key.startsWith(prefix));
  if (has("eve.") || has("ai.settings.context.eve.")) return "Eve";
  if (has("tanstack.ai.")) return "Tanstack";
  if (scope.includes("langchain") && value("metadata").includes("langgraph")) return "Langgraph";
  if (value("mcp.method.name")) return "Mcp";
  const product = /^(?:claude_code|openclaw|hermes)(?=\.)/.exec(spanName.toLowerCase())?.[0] ?? (spanName === "raw_gen_ai_request" ? "litellm" : "");
  const known = framework(product) ?? framework(scope) ?? framework(value("gen_ai.provider.name")) ?? framework(value("gen_ai.system"));
  if (known) return known;
  // The AI SDK's spans, whose instrumentation is called `ai` or `gen_ai`.
  if (scope === "ai" || scope === "gen_ai" || value("ai.operationId")) return "Vercel";
  return null;
}

/** The logo of what sent an AI span: a framework, a gateway or a coding agent. */
export function frameworkLogo(source: Source, spanName = ""): LogoName | null {
  return instrumentationLogo(source, spanName) ?? framework(lower(source, "service.name")) ?? null;
}
