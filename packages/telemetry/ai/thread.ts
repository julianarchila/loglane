import { type AiMessage, readExchange } from "./messages";
import type { AiRecord } from "./span";

// A conversation as someone would read it. Every model call carries the whole conversation so far, so joining their
// prompts end to end repeats each message once per later call: only what a call adds is shown.

export type ThreadCall = Omit<AiRecord, "content">;

export type ThreadItem =
  /** Something said, and the model call whose prompt or reply first held it. */
  { type: "message"; at: number; traceId: string; spanId: string; agent?: string; direction: "input" | "output"; message: AiMessage };

export interface Thread {
  /** The latest system prompt of each agent; agents without a name share one. */
  system: Array<{ agent?: string; text: string }>;
  items: ThreadItem[];
  /** Model calls whose prompts and replies were not kept. */
  withoutContent: number;
}

// Two copies of a message are the same if they say the same. Ids are left out, as some senders make new ones on each call,
// and so is reasoning, which is not sent back.
function fingerprint(message: AiMessage): string {
  return JSON.stringify([
    message.role,
    ...message.parts.flatMap((part) => {
      if (part.type === "text") return [["t", part.text.trim()]];
      if (part.type === "tool_call") return [["c", part.name, part.arguments.replace(/\s+/g, "")]];
      if (part.type === "tool_result") return [["r", part.result.trim()]];
      return [];
    }),
  ]);
}

/** The messages of `prompt` that come after what `said` holds. */
export function newMessages(said: readonly string[], prompt: readonly string[]): number[] {
  const all = prompt.map((_, index) => index);
  if (!said.length) return all;
  // The usual case, a history that may have lost its start: the prompt opens with the end of what was said.
  for (let length = Math.min(said.length, prompt.length); length > 0; length--) {
    let same = true;
    for (let i = 0; i < length && same; i++) same = said[said.length - length + i] === prompt[i];
    if (same) return all.slice(length);
  }
  // A history that was edited or summarised: what was not said before, counting repeats.
  const left = new Map<string, number>();
  for (const item of said) left.set(item, (left.get(item) ?? 0) + 1);
  return all.filter((index) => {
    const item = prompt[index] as string;
    const count = left.get(item) ?? 0;
    if (count) left.set(item, count - 1);
    return count === 0;
  });
}

// Ingest names a call's agent from the spans sent along with it, and a long run is sent in several parts. With the whole
// run at hand, the agent is the closest one above the call.
function agentOf(call: AiRecord, spans: ReadonlyMap<string, AiRecord>): string {
  const seen = new Set<string>();
  for (let span: AiRecord | undefined = call; span && !seen.has(span.spanId); span = span.parentSpanId ? spans.get(`${span.traceId}/${span.parentSpanId}`) : undefined) {
    if (span.agent) return span.agent;
    seen.add(span.spanId);
  }
  return "";
}

// A call can come with the tools it was offered and nothing of what was said.
function saysSomething({ content, kind }: AiRecord): boolean {
  if (!content) return false;
  const { input, output } = readExchange(content, kind);
  return input.length + output.length > 0;
}

// The agent runs of a trace whose model calls do not say what was said, as in Anthropic's hosted sessions.
// Of runs inside one another, only the outermost.
function saidByRuns(records: readonly AiRecord[], spans: ReadonlyMap<string, AiRecord>): AiRecord[] {
  const above = function* (record: AiRecord) {
    const seen = new Set<string>();
    let parent = record.parentSpanId;
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      const span = spans.get(`${record.traceId}/${parent}`);
      if (span) yield span;
      parent = span?.parentSpanId;
    }
  };
  const covered = new Set(records.flatMap((record) => (record.kind === "model" && saysSomething(record) ? [record.traceId] : [])));
  const runs = new Set(records.filter((record) => record.kind === "agent" && !covered.has(record.traceId) && saysSomething(record)));
  return [...runs].filter((run) => ![...above(run)].some((span) => runs.has(span)));
}

export function buildThread(records: readonly AiRecord[]): Thread {
  const spans = new Map(records.map((record) => [`${record.traceId}/${record.spanId}`, record]));
  const calls = records
    .filter((record) => record.kind === "model")
    .concat(saidByRuns(records, spans))
    .sort((a, b) => a.startMs - b.startMs || a.spanId.localeCompare(b.spanId));
  const system = new Map<string, string>();
  // Agents talk apart: a sub-agent's prompt says nothing about what the main one has already said.
  const said = new Map<string, string[]>();
  const items: ThreadItem[] = [];
  let withoutContent = 0;
  for (const call of calls) {
    if (!call.content) {
      withoutContent++;
      continue;
    }
    const agent = agentOf(call, spans);
    const exchange = readExchange(call.content, call.kind);
    const instructions = exchange.system.flatMap((message) => message.parts.flatMap((part) => (part.type === "text" ? [part.text] : []))).join("\n\n");
    if (instructions) system.set(agent, instructions);
    const history = said.get(agent) ?? [];
    said.set(agent, history);
    const prints = exchange.input.map(fingerprint);
    const base = { traceId: call.traceId, spanId: call.spanId, agent: agent || undefined };
    for (const index of newMessages(history, prints)) {
      items.push({ type: "message", at: call.startMs, ...base, direction: "input", message: exchange.input[index] as AiMessage });
      history.push(prints[index] as string);
    }
    for (const message of exchange.output) {
      items.push({ type: "message", at: call.startMs + call.durationMs, ...base, direction: "output", message });
      history.push(fingerprint(message));
    }
  }
  // Agents that ran at the same time are shown in the order things were said.
  items.sort((a, b) => a.at - b.at);
  return { system: [...system].map(([agent, text]) => ({ agent: agent || undefined, text })), items, withoutContent };
}
