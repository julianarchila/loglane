import { type Attributes, type Failure, type Random, type Span, Trace } from "./otlp.ts";
import { type Script, scripts } from "./conversations.ts";
import { type Story, serve } from "./shop.ts";

// AI agents, as OpenTelemetry's GenAI conventions describe them (https://github.com/open-telemetry/semantic-conventions-genai):
// `invoke_agent` around `chat` and `execute_tool`, every call with the whole conversation so far.

const SECOND = 1000;

export interface Tool {
  name: string;
  description: string;
}
export interface Agent {
  name: string;
  description: string;
  service: string;
  route: string;
  provider: string;
  host: string;
  models: ReadonlyArray<readonly [string, number]>;
  system: string;
  tools: Tool[];
  scope: string;
}

export type Step =
  | {
      tool: string;
      args: Record<string, unknown>;
      result?: unknown;
      ms?: number;
      think?: string;
      say?: string;
      /** The shop's services it calls: `orders GET /orders/:id`. */
      calls?: string[];
      /** Looks it up by meaning, so the question becomes a vector first. */
      retrieval?: boolean;
      fails?: { type: string; message: string };
    }
  | { transfer: Agent; request: string; steps: Step[]; reply: string; think?: string };

export interface Turn {
  user: string;
  steps?: Step[];
  think?: string;
  reply: string;
  /** Cut short, or refused. */
  finish?: string;
}

/** What went wrong with the whole conversation, if anything did. */
type Ending = "fine" | "overloaded" | "context";

export interface Score {
  conversationId: string;
  user: string;
  name: string;
  value: number;
  comment?: string;
}

type Part = Record<string, unknown> & { type: string };
type Message = { role: "user" | "assistant" | "tool"; parts: Part[]; finish_reason?: string };

const tokensOf = (value: unknown) => Math.ceil((typeof value === "string" ? value : JSON.stringify(value)).length / 3.8);

const OVERLOADED: Record<string, Failure> = {
  anthropic: { type: "overloaded_error", message: "529 Overloaded: the API is temporarily overloaded" },
  openai: { type: "rate_limit_exceeded", message: "429 Rate limit reached for tokens per min (TPM): limit 2000000, used 1998112" },
  "gcp.gemini": { type: "RESOURCE_EXHAUSTED", message: "429 Quota exceeded for generate_content requests per minute" },
  "aws.bedrock": { type: "ThrottlingException", message: "ThrottlingException: Too many tokens, please wait before trying again" },
};

class Run {
  now: number;
  // What the provider has in its cache: a call reads what the one before it sent.
  private cached = 0;

  constructor(
    readonly trace: Trace,
    readonly random: Random,
    readonly agent: Agent,
    readonly common: Attributes,
    readonly model: string,
    readonly history: Message[],
    readonly span: Span,
    readonly story?: Story,
  ) {
    this.now = span.start + random.around(6);
  }

  private open(parent: Span, name: string, kind: Span["kind"], attributes: Attributes): Span {
    return this.trace.open({ parent: parent.id, service: this.agent.service, scope: this.agent.scope, name, kind, start: this.now, attributes: { ...this.common, ...attributes } });
  }

  chat(output: Part[], finish: string, failure?: Failure) {
    const { agent, random, model } = this;
    const system = [{ type: "text", content: agent.system }];
    const definitions = agent.tools.map((tool) => ({ type: "function", ...tool, parameters: { type: "object" } }));
    const input = tokensOf(system) + tokensOf(definitions) * 3 + tokensOf(this.history) + 380;
    const thought = output.filter((part) => part.type === "reasoning");
    const reasoning = tokensOf(thought) * (thought.length ? random.int(3, 9) : 0);
    const written = tokensOf(output) + reasoning;
    const firstToken = random.around(/haiku|mini|flash/.test(model) ? 340 : 820);
    const span = this.open(this.span, `chat ${model}`, "client", {
      "gen_ai.operation.name": "chat",
      "gen_ai.provider.name": agent.provider,
      "gen_ai.request.model": model,
      "gen_ai.agent.name": agent.name,
      "gen_ai.request.max_tokens": 4096,
      "gen_ai.request.stream": true,
      "server.address": agent.host,
      "server.port": 443,
      "gen_ai.system_instructions": JSON.stringify(system),
      "gen_ai.input.messages": JSON.stringify(this.history),
      "gen_ai.tool.definitions": definitions.length ? JSON.stringify(definitions) : undefined,
    });
    if (failure) {
      span.failure = failure;
      span.end = this.now = this.now + random.around(900);
      return;
    }
    const message: Message = { role: "assistant", parts: output, finish_reason: finish };
    const cached = this.cached > 1024 ? this.cached : 0;
    Object.assign(span.attributes, {
      "gen_ai.response.model": model,
      "gen_ai.response.id": `${agent.provider === "anthropic" ? "msg" : "resp"}_${random.hex(20)}`,
      "gen_ai.response.finish_reasons": [finish],
      "gen_ai.response.time_to_first_chunk": firstToken / 1000,
      "gen_ai.output.messages": JSON.stringify([message]),
      "gen_ai.usage.input_tokens": input,
      "gen_ai.usage.output_tokens": written,
      "gen_ai.usage.cache_read.input_tokens": cached || undefined,
      "gen_ai.usage.cache_write.input_tokens": agent.provider === "anthropic" && input > 1024 ? input - cached : undefined,
      "gen_ai.usage.reasoning.output_tokens": reasoning || undefined,
    });
    this.cached = input;
    span.end = this.now = this.now + firstToken + (written / random.int(60, 130)) * SECOND;
    this.now += random.around(3);
    // Reasoning is not sent back to the model.
    this.history.push({ role: "assistant", parts: output.filter((part) => part.type !== "reasoning") });
  }

  step(step: Step) {
    const { random, agent } = this;
    const id = `call_${random.hex(12)}`;
    const name = "transfer" in step ? `transfer_to_${step.transfer.name}` : step.tool;
    const args = "transfer" in step ? { request: step.request } : step.args;
    const spoken: Part[] = [];
    if (step.think) spoken.push({ type: "reasoning", content: step.think });
    if ("say" in step && step.say) spoken.push({ type: "text", content: step.say });
    this.chat([...spoken, { type: "tool_call", id, name, arguments: args }], "tool_call");

    const span = this.open(this.span, `execute_tool ${name}`, "internal", {
      "gen_ai.operation.name": "execute_tool",
      "gen_ai.agent.name": agent.name,
      "gen_ai.tool.name": name,
      "gen_ai.tool.type": "function",
      "gen_ai.tool.call.id": id,
      "gen_ai.tool.description": agent.tools.find((tool) => tool.name === name)?.description,
      "gen_ai.tool.call.arguments": JSON.stringify(args),
    });
    let result: unknown;
    if ("transfer" in step) {
      Object.assign(span.attributes, { "gen_ai.transfer.mode": "return_to_caller", "gen_ai.transfer.target.name": step.transfer.name });
      this.now += random.around(4);
      const other = begin(this.trace, random, step.transfer, this.common, this.now, span, random.weighted(step.transfer.models), [], this.story);
      other.history.push({ role: "user", parts: [{ type: "text", content: step.request }] });
      for (const inner of step.steps) other.step(inner);
      other.chat([{ type: "text", content: step.reply }], "stop");
      this.now = other.close() + random.around(3);
      result = step.reply;
    } else {
      if (step.retrieval) this.embed(span, JSON.stringify(args));
      for (const target of step.calls ?? []) {
        const [service = "", ...route] = target.split(" ");
        const client = this.trace.open({
          parent: span.id,
          service: agent.service,
          name: route.join(" "),
          kind: "client",
          start: this.now,
          attributes: { "http.request.method": route[0], "url.full": `http://${service}.internal${route[1]}`, "server.address": `${service}.internal` },
        });
        const answer = serve(
          { trace: this.trace, random, story: this.story, user: String(this.common["user.id"] ?? "agent"), calm: true },
          service,
          route.join(" "),
          this.now + 1,
          client.id,
        );
        client.end = this.now = answer.end + 1;
        client.attributes["http.response.status_code"] = answer.status;
        client.failed = answer.status >= 500;
      }
      this.now += random.around(step.ms ?? (step.calls ? 4 : 160));
      if (step.fails)
        span.failure = {
          ...step.fails,
          stack: `${step.fails.type}: ${step.fails.message}\n    at ${name} (/app/src/tools/${name}.ts:${31}:11)\n    at runTool (/app/src/agent/run.ts:88:24)`,
        };
      result = step.fails ? { error: step.fails.message } : step.result;
      if (step.fails) this.trace.log(span, this.now, "warn", `Tool ${name} failed: ${step.fails.message}`, { "gen_ai.tool.name": name });
    }
    span.attributes["gen_ai.tool.call.result"] = typeof result === "string" ? result : JSON.stringify(result);
    span.end = this.now;
    this.now += random.around(4);
    this.history.push({ role: "tool", parts: [{ type: "tool_call_response", id, name, response: result }] });
  }

  private embed(parent: Span, text: string) {
    const { random } = this;
    const model = "text-embedding-3-small";
    const span = this.open(parent, `embeddings ${model}`, "client", {
      "gen_ai.operation.name": "embeddings",
      "gen_ai.provider.name": "openai",
      "gen_ai.request.model": model,
      "gen_ai.response.model": model,
      "gen_ai.embeddings.dimension.count": 1536,
      "gen_ai.usage.input_tokens": tokensOf(text),
      "server.address": "api.openai.com",
    });
    span.end = this.now = this.now + random.around(95);
    const search = this.trace.open({
      parent: parent.id,
      service: this.agent.service,
      scope: "@opentelemetry/instrumentation-opensearch",
      name: "search help-articles",
      kind: "client",
      start: this.now,
      attributes: {
        "db.system.name": "opensearch",
        "db.namespace": "help",
        "db.operation.name": "search",
        "db.collection.name": "help-articles",
        "server.address": "search.internal",
      },
    });
    search.end = this.now = this.now + random.around(32);
  }

  close(failure?: Failure): number {
    this.span.failure = failure;
    this.span.end = this.now;
    return this.now;
  }
}

function begin(trace: Trace, random: Random, agent: Agent, common: Attributes, at: number, parent: Span, model: string, history: Message[], story?: Story): Run {
  const span = trace.open({
    parent: parent.id,
    service: agent.service,
    scope: agent.scope,
    name: `invoke_agent ${agent.name}`,
    kind: "internal",
    start: at,
    attributes: {
      ...common,
      "gen_ai.operation.name": "invoke_agent",
      "gen_ai.provider.name": agent.provider,
      "gen_ai.agent.name": agent.name,
      "gen_ai.agent.description": agent.description,
      "gen_ai.request.model": model,
    },
  });
  return new Run(trace, random, agent, common, model, history, span, story);
}

const PEOPLE = [
  "ada",
  "bruno",
  "camila",
  "dmitri",
  "elif",
  "farah",
  "gustavo",
  "hana",
  "ines",
  "jonas",
  "kavya",
  "lucia",
  "mateo",
  "nadia",
  "oscar",
  "priya",
  "quentin",
  "rosa",
  "samir",
  "tomoko",
  "ursula",
  "valeria",
  "wei",
  "ximena",
];
const GOOD = ["Solved it, thanks!", "Fast and clear", "Exactly what I needed", "Better than waiting on the phone"];
const BAD = ["It did not answer my question", "I had to ask three times", "Wrong order", "I wanted to talk to a person"];

/** A conversation from its first message, one trace per turn. */
export function converse(random: Random, start: number, story?: Story, chosen?: Script): { traces: Trace[]; scores: Score[]; end: number } {
  const { agent, turns, personal = true } = chosen ?? random.weighted(scripts.map((script) => [script, script.weight] as const));
  const values = turns(random);
  // A few people talk to the agents far more than the rest.
  const user = `${PEOPLE[Math.floor(random.next() ** 2 * PEOPLE.length)]}@example.com`;
  const conversationId = `conv_${random.hex(16)}`;
  const common: Attributes = { "gen_ai.conversation.id": conversationId, "user.id": personal ? user : undefined };
  const model = random.weighted(agent.models);
  const history: Message[] = [];
  const traces: Trace[] = [];
  const failed = values.some((turn) => turn.steps?.some((step) => "fails" in step && step.fails));
  const ending: Ending = random.weighted([
    ["fine", 95],
    ["overloaded", 3],
    ["context", 2],
  ] as const);
  let at = start;
  for (const [index, turn] of values.entries()) {
    const last = index === values.length - 1;
    const trace = new Trace();
    const [method = "POST", path = "/"] = agent.route.split(" ");
    const root = trace.open({
      service: agent.service,
      name: agent.route,
      kind: "server",
      start: at,
      attributes: {
        "http.request.method": method,
        "http.route": path,
        "url.path": path,
        "http.response.status_code": 200,
        "user.id": common["user.id"],
        "gen_ai.conversation.id": conversationId,
      },
    });
    history.push({ role: "user", parts: [{ type: "text", content: turn.user }] });
    const run = begin(trace, random, agent, common, at + 3, root, model, history, story);
    for (const step of turn.steps ?? []) run.step(step);
    const overloaded = OVERLOADED[agent.provider] as Failure;
    if (last && ending !== "fine") {
      const failure = ending === "overloaded" ? overloaded : { type: "context_length_exceeded", message: "The prompt is longer than the model's context window" };
      for (let attempt = 0; attempt < (ending === "overloaded" ? 3 : 1); attempt++) run.chat([], "error", failure);
      root.end = run.close(failure) + 2;
      root.failed = true;
      root.attributes["http.response.status_code"] = 502;
      trace.log(root, root.end, "warn", `The ${agent.name} agent gave up: ${failure.message}`, { "gen_ai.conversation.id": conversationId });
    } else {
      // Now and then the provider is busy and the second try works.
      if (random.chance(0.03)) run.chat([], "error", overloaded);
      run.chat([...(turn.think ? [{ type: "reasoning", content: turn.think }] : []), { type: "text", content: turn.reply }], turn.finish ?? "stop");
      root.end = run.close() + 2;
      trace.log(root, root.end, "info", `Answered a turn of ${conversationId} in ${Math.round(root.end - at)} ms`, { "gen_ai.agent.name": agent.name });
    }
    traces.push(trace);
    at = root.end + random.around(35 * SECOND, 0.6);
  }
  const scores: Score[] = [];
  if (personal && random.chance(0.4)) {
    const happy = random.chance(failed || ending !== "fine" ? 0.15 : 0.88);
    scores.push({ conversationId, user, name: "thumbs", value: happy ? 1 : 0, comment: random.chance(0.5) ? random.pick(happy ? GOOD : BAD) : undefined });
  }
  if (random.chance(0.5)) scores.push({ conversationId, user, name: "helpfulness", value: (Math.round((failed ? random.int(30, 65) : random.int(68, 98)) / 5) * 5) / 100 });
  return { traces, scores, end: at };
}

/** One call to a small model with no conversation around it. */
export function moderate(random: Random, at: number): Trace {
  const trace = new Trace();
  const root = trace.open({
    service: "catalog",
    name: "POST /reviews",
    kind: "server",
    start: at,
    attributes: { "http.request.method": "POST", "http.route": "/reviews", "http.response.status_code": 201 },
  });
  const review = random.pick([
    "Held up in two days of rain, but the zipper sticks.",
    "Great tent, the poles feel a little thin.",
    "Buy followers cheap at my-spam-site.example!!!",
    "Runs small. Order one size up.",
    "Best headlamp I have owned, the battery lasts forever.",
  ]);
  const spam = review.includes("spam");
  // A model of the shop's own, which no price list knows.
  const model = "acme-moderation-2";
  const input = [{ role: "user", parts: [{ type: "text", content: review }] }];
  const output = [
    {
      role: "assistant",
      parts: [{ type: "text", content: JSON.stringify({ allowed: !spam, category: spam ? "spam" : "ok", confidence: random.int(88, 99) / 100 }) }],
      finish_reason: "stop",
    },
  ];
  const span = trace.open({
    parent: root.id,
    service: "catalog",
    scope: "shop.moderation",
    name: `chat ${model}`,
    kind: "client",
    start: at + 4,
    attributes: {
      "gen_ai.operation.name": "chat",
      "gen_ai.provider.name": "acme",
      "gen_ai.request.model": model,
      "gen_ai.response.model": model,
      "gen_ai.output.type": "json",
      "gen_ai.response.finish_reasons": ["stop"],
      "gen_ai.system_instructions": JSON.stringify([{ type: "text", content: "Decide whether a product review can be published. Answer in JSON." }]),
      "gen_ai.input.messages": JSON.stringify(input),
      "gen_ai.output.messages": JSON.stringify(output),
      "gen_ai.usage.input_tokens": 60 + tokensOf(review),
      "gen_ai.usage.output_tokens": 24,
      "server.address": "models.internal",
    },
  });
  span.end = span.start + random.around(140);
  const write = trace.open({
    parent: root.id,
    service: "catalog",
    scope: "@opentelemetry/instrumentation-pg",
    name: "INSERT reviews",
    kind: "client",
    start: span.end + 1,
    attributes: {
      "db.system.name": "postgresql",
      "db.namespace": "catalog",
      "db.operation.name": "INSERT",
      "db.collection.name": "reviews",
      "server.address": "orders-db.internal",
    },
  });
  write.end = write.start + random.around(5);
  root.end = write.end + 2;
  return trace;
}
