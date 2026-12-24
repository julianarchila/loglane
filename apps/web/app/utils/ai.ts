import { type AiKind, type AiMessage, type AiPart, type AiRecord, isThumbs, isThumbsDown, RUNAWAY_CALLS, type Thread, type ThreadItem } from "@loglane/telemetry/ai";
export { modelLogo } from "~/utils/ai-logos";
import { defaultRuleDraft, type RuleDraft } from "~/utils/alerts-types";
import { ERROR_FILTER, formatMs, formatPercent } from "~/utils/services-types";
import { type CalculationOperator, defaultExplorerQuery, type ExplorerQuery, type Filter, type TimeRange } from "~/utils/telemetry/query";
import type { ChartCalculation } from "~/utils/telemetry/results";

// What the AI pages show: the API's answers (apps/api/src/ai/ai.ts), how their numbers read, and links to the Explorer
// and to new alert rules over the `$ai.*` attributes ingest writes on every AI span.

export interface AiMeasures {
  calls: number;
  errors: number;
  errorRate: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cost: number;
  unpricedCalls: number;
  p50Ms: number | null;
  p95Ms: number | null;
  firstTokenMs: number | null;
}
export type AiTotals = AiMeasures & { toolCalls: number; toolErrors: number; conversations: number; failedConversations: number };
export interface AiFailure {
  kind: AiKind;
  name: string;
  error: string;
  at: number;
}
export interface AiSeriesPoint {
  time: number;
  calls: number;
  errors: number;
  cost: number;
  inputTokens: number;
  outputTokens: number;
}
export interface AiSeries {
  model: string | null;
  points: AiSeriesPoint[];
}
export interface AiOverview {
  totals: AiTotals;
  previous: AiTotals;
  series: AiSeries[];
}
export type AiBreakdown = "model" | "agent" | "user" | "tool";
export type AiBreakdownRow = AiMeasures & { name: string; provider: string | null };
export interface AiConversation extends Omit<AiMeasures, "p50Ms" | "p95Ms" | "firstTokenMs"> {
  conversationId: string | null;
  traceId: string | null;
  startedAt: number;
  lastAt: number;
  traces: number;
  failures: number;
  failed: boolean;
  failure: AiFailure | null;
  ratedDown: { comment: string | null; user: string | null } | null;
  expensive: boolean;
  /** Model calls of its longest run, when there are so many that the agent may be stuck. */
  stuckCalls: number | null;
  toolCalls: number;
  model: string | null;
  agent: string | null;
  user: string | null;
  service: string | null;
  models: string[];
  agents: string[];
  tools: string[];
  preview: string | null;
}
export type AiSpanInfo = Omit<AiRecord, "content">;
export interface AiThread extends Thread {
  conversationId: string | null;
  traceIds: string[];
  startedAt: number | null;
  endedAt: number | null;
  user: string | null;
  totals: { calls: number; toolCalls: number; failures: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cost: number; unpricedCalls: number };
  unresolved: Array<AiFailure & { traceId: string; spanId: string }>;
  spans: AiSpanInfo[];
  complete: boolean;
}
export interface AiSpanDetail {
  span: AiSpanInfo;
  exchange: { system: AiMessage[]; input: AiMessage[]; output: AiMessage[]; tools: Array<{ name: string; description?: string }>; arguments?: string; result?: string } | null;
}
export interface AiScore {
  id: string;
  name: string;
  value: number;
  comment: string | null;
  conversationId: string | null;
  traceId: string | null;
  spanId: string | null;
  user: string | null;
  createdBy: string;
  createdAt: number;
}
export interface AiScoreSummary {
  name: string;
  count: number;
  average: number;
}
export interface AiPrice {
  model: string;
  input: number;
  output: number;
  cacheRead: number | null;
  cacheWrite: number | null;
  lastEditedBy: string;
  updatedAt: number;
}

// ---------- numbers ----------

/** Dollars. A call often costs a fraction of a cent, so small amounts keep two significant digits. */
export function formatCost(cost: number | null | undefined): string {
  if (cost === null || cost === undefined || !Number.isFinite(cost)) return "–";
  if (cost === 0) return "$0";
  if (cost < 0.000001) return "<$0.000001";
  if (cost < 0.1) return `$${cost.toFixed(Math.min(7, 1 - Math.floor(Math.log10(cost))))}`;
  return `$${cost.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatTokens(tokens: number): string {
  if (tokens < 10_000) return Math.round(tokens).toLocaleString("en-US");
  if (tokens < 1_000_000) return `${(tokens / 1_000).toFixed(tokens < 100_000 ? 1 : 0)}k`;
  if (tokens < 1_000_000_000) return `${(tokens / 1_000_000).toFixed(tokens < 100_000_000 ? 1 : 0)}M`;
  return `${(tokens / 1_000_000_000).toFixed(1)}B`;
}

/** What to show for a cost some of whose calls have no price: never a plain $0. */
export function costText(row: { cost: number; calls: number; unpricedCalls: number }): string {
  if (row.unpricedCalls > 0 && row.unpricedCalls >= row.calls) return "Unpriced";
  return formatCost(row.cost);
}

/** How much a number moved against the window before, or null when there is nothing to compare with. */
export function change(now: number | null, before: number | null): string | null {
  if (now === null || before === null || before <= 0) return null;
  const ratio = now / before - 1;
  if (Math.abs(ratio) < 0.005) return "no change";
  if (ratio > 9.99) return `${Math.round(ratio + 1)}x`;
  return `${ratio > 0 ? "+" : "-"}${formatPercent(Math.abs(ratio))}`;
}

export interface AiStat {
  key: string;
  label: string;
  value: string;
  /** What the number is out of. */
  detail?: string;
  change: string | null;
}

const versus = (moved: string | null) => (moved === null ? null : `${moved.charAt(0).toUpperCase()}${moved.slice(1)} vs the period before`);
const per = (value: number, count: number) => (count > 0 ? value / count : null);

/** How many conversations fail, against the period before. */
export function failureChange(now: AiTotals, before: AiTotals): string | null {
  const share = per(now.failedConversations, now.conversations);
  if (share === null) return null;
  // A share that grew "830%" says less than what it grew from.
  const was = per(before.failedConversations, before.conversations);
  return `${formatPercent(share)} failed${was === null ? "" : `, was ${formatPercent(was)} the period before`}`;
}

/** What the models cost and how fast they answer, against the period before. */
export function aiStats(now: AiTotals, before: AiTotals): AiStat[] {
  const each = per(now.cost, now.conversations);
  return [
    {
      key: "cost",
      label: "Cost",
      value: costText(now),
      detail: each === null || (now.calls > 0 && now.unpricedCalls >= now.calls) ? undefined : `${formatCost(each)} per conversation`,
      change: versus(change(now.cost, before.cost)),
    },
    {
      key: "p95",
      label: "Model response time",
      value: formatMs(now.p95Ms),
      detail: "95% of calls are faster",
      change: versus(change(now.p95Ms, before.p95Ms)),
    },
  ];
}

/** The conversation list, narrowed. */
export const conversationsPath = (query: Record<string, string>) => ({ path: "/agents/conversations", query });

// ---------- how a conversation went ----------

/** Every outcome a conversation has: one can fail and be rated down. "failed" covers both. */
export function outcomesOf(row: Pick<AiConversation, "failed" | "ratedDown" | "stuckCalls" | "expensive" | "failures">): string[] {
  const outcomes = [...(row.failed ? ["failed"] : []), ...(row.ratedDown ? ["down"] : []), ...(row.stuckCalls ? ["stuck"] : []), ...(row.expensive ? ["expensive"] : [])];
  if (!row.failed && row.failures) outcomes.push("recovered");
  return outcomes.length ? outcomes : ["ok"];
}

export const conversationTitle = (row: Pick<AiConversation, "preview" | "conversationId" | "traceId">) =>
  row.preview ?? row.conversationId ?? `Trace ${row.traceId?.slice(0, 8) ?? ""}`;

/** Why someone should read it, in a line; null when there is nothing to say. */
export function reasonOf(row: Pick<AiConversation, "failure" | "ratedDown" | "stuckCalls" | "expensive" | "failures" | "failed">): { text: string; bad: boolean } | null {
  if (row.failure) return { text: `${row.failure.name} failed${row.failure.error ? `: ${row.failure.error}` : ""}`, bad: true };
  if (row.ratedDown) return { text: `Rated down${row.ratedDown.comment ? `: ${row.ratedDown.comment}` : ""}`, bad: true };
  if (row.stuckCalls) return { text: `May be stuck: ${row.stuckCalls.toLocaleString("en-US")} model calls in one run`, bad: false };
  if (row.expensive) return { text: "Cost far more than the others", bad: false };
  if (row.failures) return { text: "Recovered from a failed call", bad: false };
  return null;
}

/** What made a conversation fail, as the list's filter holds it. */
export const causeOf = (row: Pick<AiConversation, "failure">) => (row.failure ? `${row.failure.kind}:${row.failure.name}` : null);
/** The one line a thread opens with. */
export function threadOutcome(
  thread: AiThread,
  scores: ReadonlyArray<Pick<AiScore, "name" | "value" | "comment" | "user">>,
): { tone: "error" | "warning" | "ok"; title: string; detail: string | null; span: { traceId: string; spanId: string; at: number } | null } {
  const [main] = thread.unresolved;
  const down = scores.find(isThumbsDown);
  if (main) return { tone: "error", title: `Failed: ${main.name} never succeeded`, detail: main.error || null, span: main };
  if (down) return { tone: "error", title: down.user ? `Rated down by ${down.user}` : "Rated down", detail: down.comment, span: null };
  const calls = new Map<string, number>();
  for (const span of thread.spans) if (span.kind === "model") calls.set(span.traceId, (calls.get(span.traceId) ?? 0) + 1);
  const longest = Math.max(0, ...calls.values());
  if (longest > RUNAWAY_CALLS)
    return { tone: "warning", title: "The agent may have been stuck", detail: `One run made ${longest.toLocaleString("en-US")} model calls`, span: null };
  const { failures } = thread.totals;
  return {
    tone: "ok",
    title: failures ? "Recovered" : "Nothing failed",
    detail: failures ? `${failures === 1 ? "A call failed" : `${failures} calls failed`}, then worked on a retry` : null,
    span: null,
  };
}

/** One line per model for the shared time chart. */
export function aiChart(series: readonly AiSeries[], alias: string, value: (point: AiSeriesPoint) => number): ChartCalculation[] {
  const lines = series.map((line) => {
    const model = line.model ?? "Unknown model";
    return { line, groupKey: model, groups: [{ key: "model", value: model }], total: line.points.reduce((sum, point) => sum + value(point), 0) };
  });
  const times = series[0]?.points.map((point) => point.time) ?? [];
  return [
    {
      alias,
      calculation: alias,
      aggregates: lines.map(({ groupKey, groups, total, line }) => ({ value: total, count: line.points.length, groups, groupKey })),
      series: times.map((time, index) => ({
        time: new Date(time).toISOString(),
        data: lines.map(({ groupKey, groups, line }) => {
          const point = line.points[index];
          return { value: point ? value(point) : 0, count: point?.calls ?? 0, groups, groupKey };
        }),
      })),
    },
  ];
}

export const AI_METRICS = {
  cost: { title: "Cost", yLabel: "US dollars", value: (point: AiSeriesPoint) => point.cost },
  tokens: { title: "Tokens", yLabel: "tokens", value: (point: AiSeriesPoint) => point.inputTokens + point.outputTokens },
  calls: { title: "Model calls", yLabel: "calls", value: (point: AiSeriesPoint) => point.calls },
  errors: { title: "Errors", yLabel: "failed calls", value: (point: AiSeriesPoint) => point.errors },
};
export type AiMetric = keyof typeof AI_METRICS;

// ---------- links ----------

const string = (key: string, value: string): Filter => ({ key, type: "string", operation: "eq", value });
const MODEL_CALLS = string("$ai.kind", "model");
const TOOL_CALLS = string("$ai.kind", "tool");

const AI_CALCULATIONS: Record<AiMetric, { filters: Filter[]; operator: CalculationOperator; key?: string }> = {
  cost: { filters: [MODEL_CALLS], operator: "sum", key: "$ai.cost" },
  tokens: { filters: [MODEL_CALLS], operator: "sum", key: "$ai.totalTokens" },
  calls: { filters: [MODEL_CALLS], operator: "count" },
  errors: { filters: [MODEL_CALLS, ERROR_FILTER], operator: "count" },
};
const calculation = ({ filters, operator, key }: { filters: Filter[]; operator: CalculationOperator; key?: string }, groupBy?: string): ExplorerQuery => ({
  ...defaultExplorerQuery(),
  view: "calculations",
  filters,
  calculations: [key ? { operator, key, keyType: "number" } : { operator }],
  groupBys: groupBy ? [{ type: "string", value: groupBy }] : [],
});
/** The Explorer query behind a chart. */
export const aiMetricQuery = (metric: AiMetric, range: TimeRange, groupBy?: string): ExplorerQuery => ({ ...calculation(AI_CALCULATIONS[metric], groupBy), range });
/** The Explorer query behind a table: what each row cost, or how often each tool ran. */
export const aiTableQuery = (by: AiBreakdown, range: TimeRange): ExplorerQuery =>
  by === "tool" ? { ...calculation({ filters: [TOOL_CALLS], operator: "count" }, "$ai.tool"), range } : aiMetricQuery("cost", range, `$ai.${by}`);
/** The model calls, agents and tools of the conversations in a range, or of one of them, as events. */
export const aiEventsQuery = (range: TimeRange, target?: { conversation: string } | { trace: string }): ExplorerQuery => ({
  ...defaultExplorerQuery(),
  view: "events",
  range,
  filters: !target ? [MODEL_CALLS] : "conversation" in target ? [string("$ai.conversation", target.conversation)] : [string("$metadata.traceId", target.trace)],
});

/** Where an Explorer query about AI spans leads in Agents: the conversation it names, the conversations it narrows, or the page of what it groups by. Null for any other query. */
export function agentsPath(query: Pick<ExplorerQuery, "filters" | "groupBys" | "calculations">): { path: string; query?: Record<string, string> } | null {
  const keys = [...query.filters.map((filter) => filter.key), ...query.groupBys.map((group) => group.value), ...query.calculations.map((item) => item.key ?? "")];
  if (!keys.some((key) => key.startsWith("$ai.") || key.startsWith("gen_ai."))) return null;
  const exact = (key: string) => {
    const filter = query.filters.find((item) => item.key === key && item.operation === "eq" && typeof item.value === "string" && item.value);
    return filter ? String(filter.value) : undefined;
  };
  const conversation = exact("$ai.conversation");
  if (conversation) return threadPath({ conversationId: conversation, traceId: null });
  const narrowed = Object.fromEntries((["model", "tool", "agent", "user"] as const).flatMap((by) => (exact(`$ai.${by}`) ? [[by, exact(`$ai.${by}`) as string]] : [])));
  if (Object.keys(narrowed).length) return conversationsPath(narrowed);
  const page = (["model", "tool", "agent", "user"] as const).find((by) => query.groupBys.some((group) => group.value === `$ai.${by}`));
  return { path: page ? `/agents/${page}s` : "/agents/conversations" };
}

/** The conversation some events belong to, or the trace of a run that names none. Null when none is an AI span. */
export function eventsConversation(
  events: ReadonlyArray<{ source: Record<string, unknown>; $metadata: { traceId?: string | null } }>,
): Pick<AiConversation, "conversationId" | "traceId"> | null {
  const ai = events.filter((event) => event.source["$ai.kind"]);
  const named = ai.find((event) => typeof event.source["$ai.conversation"] === "string" && event.source["$ai.conversation"]);
  if (named) return { conversationId: String(named.source["$ai.conversation"]), traceId: null };
  const traceId = ai.find((event) => event.$metadata.traceId)?.$metadata.traceId;
  return traceId ? { conversationId: null, traceId } : null;
}

/** The model calls (or tool runs) of one row of a breakdown, as events in the Explorer. */
export function aiRowQuery(by: AiBreakdown, name: string, range: TimeRange): ExplorerQuery {
  return { ...defaultExplorerQuery(), view: "events", range, filters: [by === "tool" ? TOOL_CALLS : MODEL_CALLS, string(`$ai.${by}`, name)] };
}

export type AiRowMetric = "cost" | "calls" | "errors";
/** One number of one model, agent, tool or user, over time. */
export function aiRowMetricQuery(by: AiBreakdown, name: string, metric: AiRowMetric, range: TimeRange): ExplorerQuery {
  const filters = [by === "tool" ? TOOL_CALLS : MODEL_CALLS, string(`$ai.${by}`, name), ...(metric === "errors" ? [ERROR_FILTER] : [])];
  return { ...calculation(metric === "cost" ? { filters, operator: "sum", key: "$ai.cost" } : { filters, operator: "count" }), range };
}

export const threadPath = (conversation: Pick<AiConversation, "conversationId" | "traceId">): { path: string; query: Record<string, string> } => ({
  path: "/agents/conversations/thread",
  query: conversation.conversationId ? { conversation: conversation.conversationId } : { trace: conversation.traceId ?? "" },
});

// ---------- ready-made alerts ----------

export interface AiAlertTemplate {
  id: string;
  label: string;
  description: string;
  draft: () => RuleDraft;
}

function template(
  id: string,
  label: string,
  description: string,
  rule: { filters: Filter[]; operator: CalculationOperator; key?: string; groupBy?: string } & Partial<RuleDraft>,
): AiAlertTemplate {
  const { filters, operator, key, groupBy, ...draft } = rule;
  return {
    id,
    label,
    description,
    draft: () => ({
      ...defaultRuleDraft(calculation({ filters, operator, key }, groupBy)),
      // No such call is none, so an incident resolves once they stop.
      noData: "zero",
      name: label,
      ...draft,
    }),
  };
}

const HOURLY = { windowMinutes: 60, evaluationIntervalMinutes: 15, consecutiveBreaches: 1 } as const;
// 3 errors in an hour.
const FAILING = { threshold: 2, ...HOURLY } as const;
export const AI_ALERT_TEMPLATES: AiAlertTemplate[] = [
  template("ai-spend", "AI spend is high", "Model calls cost more than $10 in an hour.", {
    filters: [MODEL_CALLS],
    operator: "sum",
    key: "$ai.cost",
    threshold: 10,
    windowMinutes: 60,
    evaluationIntervalMinutes: 15,
    consecutiveBreaches: 1,
  }),
  template("ai-errors", "A model is failing", "3 or more calls to one model failed in an hour.", {
    filters: [MODEL_CALLS, ERROR_FILTER],
    operator: "count",
    groupBy: "$ai.model",
    ...FAILING,
  }),
  template("ai-tools", "A tool is failing", "3 or more runs of one tool failed in an hour.", {
    filters: [TOOL_CALLS, ERROR_FILTER],
    operator: "count",
    groupBy: "$ai.tool",
    ...FAILING,
  }),
  template("ai-runaway", "An agent may be stuck", "One trace made more than 50 model calls in 15 minutes.", {
    filters: [MODEL_CALLS],
    // The trace's own calls: a count also stands for those a sampling rule left out of other traces.
    operator: "uniq",
    key: "$metadata.spanId",
    groupBy: "$metadata.traceId",
    threshold: 50,
    windowMinutes: 15,
    evaluationIntervalMinutes: 5,
    consecutiveBreaches: 1,
  }),
  template("ai-unpriced", "A model has no price", "Calls to a model whose price Loglane does not know.", {
    filters: [string("$ai.costSource", "unpriced")],
    operator: "count",
    groupBy: "$ai.model",
    threshold: 0,
    windowMinutes: 60,
    evaluationIntervalMinutes: 15,
    consecutiveBreaches: 1,
  }),
];

const ready = (id: string) => AI_ALERT_TEMPLATES.find((item) => item.id === id)?.draft() ?? null;

/** The rule to start from for one model, tool, agent or user: it fails, or for a user, it spends. */
export function rowAlert(by: AiBreakdown, name: string): RuleDraft {
  const one = string(`$ai.${by}`, name);
  return by === "user"
    ? template("", `${name} spends a lot on AI`, "", { filters: [MODEL_CALLS, one], operator: "sum", key: "$ai.cost", threshold: 5, ...HOURLY }).draft()
    : template("", `${name} is failing`, "", {
        filters: [...(by === "tool" ? [TOOL_CALLS] : by === "model" ? [MODEL_CALLS] : []), one, ERROR_FILTER],
        operator: "count",
        ...FAILING,
      }).draft();
}
/** One run makes so many model calls that its agent may be stuck. */
export const stuckAlert = () => ready("ai-runaway");
export function metricAlert(metric: AiMetric): RuleDraft | null {
  if (metric === "cost") return ready("ai-spend");
  if (metric === "errors") return ready("ai-errors");
  return metric === "tokens"
    ? template("", "Agents use many tokens", "", { filters: [MODEL_CALLS], operator: "sum", key: "$ai.totalTokens", threshold: 1_000_000, ...HOURLY }).draft()
    : template("", "Agents make many model calls", "", { filters: [MODEL_CALLS], operator: "count", threshold: 1_000, ...HOURLY }).draft();
}

// ---------- a thread, ready to draw ----------

export type ToolCallView = Extract<AiPart, { type: "tool_call" }> & { output?: string; span?: AiSpanInfo };
export type PartView = Exclude<AiPart, { type: "tool_call" }> | ToolCallView;
export interface MessageView {
  key: string;
  role: AiMessage["role"];
  at: number;
  agent?: string;
  parts: PartView[];
  /** The call that produced it: only a reply has one. */
  call?: AiSpanInfo;
}
export type ThreadRow =
  | { type: "message"; at: number; message: MessageView }
  /** `recovered`: the same step worked afterwards. */
  | { type: "failure"; at: number; key: string; span: AiSpanInfo; recovered: boolean };

/** Puts each tool's result under the call that asked for it, and failed spans where they happened. */
export function threadRows(items: readonly ThreadItem[], spans: readonly AiSpanInfo[], unresolved: ReadonlyArray<{ traceId: string; spanId: string }> = []): ThreadRow[] {
  const lasting = new Set(unresolved.map((item) => `${item.traceId}/${item.spanId}`));
  const byId = new Map(spans.map((span) => [`${span.traceId}/${span.spanId}`, span]));
  const calls = new Map<string, ToolCallView>();
  // Tool spans in the order they ran, for calls to be matched with by name.
  const runs = spans.filter((span) => span.kind === "tool");
  const taken = new Set<AiSpanInfo>();
  const rows: ThreadRow[] = [];
  items.forEach((item, index) => {
    const parts: PartView[] = [];
    for (const part of item.message.parts) {
      if (part.type === "tool_call") {
        const span = runs.find((run) => !taken.has(run) && run.traceId === item.traceId && run.tool === part.name && run.startMs >= item.at - 1_000);
        if (span) taken.add(span);
        const view: ToolCallView = { ...part, span };
        if (part.id) calls.set(part.id, view);
        parts.push(view);
      } else if (part.type === "tool_result" && part.id && calls.has(part.id)) {
        const call = calls.get(part.id);
        if (call) call.output = part.result;
      } else parts.push(part);
    }
    if (!parts.length) return;
    rows.push({
      type: "message",
      at: item.at,
      message: {
        key: `${item.traceId}/${item.spanId}/${index}`,
        role: item.message.role,
        at: item.at,
        agent: item.agent,
        parts,
        call: item.direction === "output" ? byId.get(`${item.traceId}/${item.spanId}`) : undefined,
      },
    });
  });
  // A failed tool that a call shows already is not repeated.
  for (const span of spans)
    if (span.error && span.kind !== "agent" && !taken.has(span))
      rows.push({
        type: "failure",
        at: span.startMs + span.durationMs,
        key: `${span.traceId}/${span.spanId}/failure`,
        span,
        recovered: !lasting.has(`${span.traceId}/${span.spanId}`),
      });
  return rows.sort((a, b) => a.at - b.at);
}

/** One thing an agent did between two messages. */
export type StepView =
  | { type: "part"; key: string; part: Exclude<PartView, { type: "text" }>; call?: AiSpanInfo }
  | { type: "failure"; key: string; span: AiSpanInfo; recovered: boolean };
export type ThreadBlock =
  | { type: "message"; key: string; message: MessageView }
  | {
      type: "steps";
      key: string;
      steps: StepView[] /** What the calls that only led to steps cost. */;
      cost: number;
      durationMs: number;
      failed: number;
      tools: Array<{ name: string; count: number }>;
    };

const isStep = (part: PartView) => part.type === "tool_call" || part.type === "tool_result" || part.type === "reasoning";

/** The messages people read, with everything the agent did between two of them gathered in one group. */
export function threadBlocks(rows: readonly ThreadRow[]): ThreadBlock[] {
  const blocks: ThreadBlock[] = [];
  let steps: StepView[] = [];
  let calls = new Set<AiSpanInfo>();
  const flush = () => {
    if (!steps.length) return;
    const spans = [...calls, ...steps.flatMap((step) => (step.type === "failure" ? step.span : step.part.type === "tool_call" && step.part.span ? step.part.span : []))];
    const tools = new Map<string, number>();
    for (const step of steps) if (step.type === "part" && step.part.type === "tool_call") tools.set(step.part.name, (tools.get(step.part.name) ?? 0) + 1);
    blocks.push({
      type: "steps",
      key: `steps/${steps[0]?.key}`,
      steps,
      cost: [...calls].reduce((sum, call) => sum + (call.cost ?? 0), 0),
      durationMs: spans.length ? Math.max(...spans.map((span) => span.startMs + span.durationMs)) - Math.min(...spans.map((span) => span.startMs)) : 0,
      failed: steps.filter((step) => (step.type === "failure" ? !step.recovered : step.part.type === "tool_call" && !!step.part.span?.error)).length,
      tools: [...tools].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
    });
    steps = [];
    calls = new Set();
  };
  for (const row of rows) {
    if (row.type === "failure") {
      steps.push({ type: "failure", key: row.key, span: row.span, recovered: row.recovered });
      continue;
    }
    const { message } = row;
    const said = message.parts.some((part) => !isStep(part));
    let text: PartView[] = [];
    let index = 0;
    const say = () => {
      if (!text.length) return;
      flush();
      blocks.push({ type: "message", key: `${message.key}/${index}`, message: { ...message, parts: text } });
      text = [];
    };
    for (const part of message.parts) {
      index++;
      if (part.type !== "tool_call" && part.type !== "tool_result" && part.type !== "reasoning") {
        text.push(part);
        continue;
      }
      say();
      steps.push({ type: "part", key: `${message.key}/${index}`, part, call: message.call });
      if (message.call && !said) calls.add(message.call);
    }
    say();
  }
  flush();
  return blocks;
}

/** What a tool was given, as people write it: `order_id: FW-1, limit: 3`. */
export function argumentsText(text: string): string {
  const json = parseJson(text);
  const plain = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));
  const line =
    !json || Array.isArray(json)
      ? text
      : Object.entries(json)
          .map(([key, value]) => `${key}: ${plain(value)}`)
          .join(", ");
  return line.replace(/\s+/g, " ").slice(0, 200);
}

const MAX_JSON = 300_000;
/** The object or list a text holds, for the JSON viewer. Null when it is not one, is too large to draw as a tree, or has a number JavaScript would round. */
export function parseJson(text: string): Record<string, unknown> | null {
  if (text.length > MAX_JSON || !/^\s*[[{]/.test(text)) return null;
  if (/\d{16,}/.test(text.replace(/"(?:[^"\\]|\\.)*"/g, ""))) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** A score as people read it: 1 and 0 of a thumbs score are up and down. */
export function scoreText(score: Pick<AiScore, "name" | "value">): string {
  if (isThumbs(score.name) && (score.value === 0 || score.value === 1)) return score.value ? "Up" : "Down";
  return String(Number(score.value.toFixed(3)));
}
export const summaryText = (summary: AiScoreSummary) => String(Number(summary.average.toFixed(2)));
/** How a thumbs score splits, or null for any other score. */
export function thumbsSplit({ name, average, count }: AiScoreSummary): { up: string; down: string; ups: number; downs: number } | null {
  if (!isThumbs(name) || average < 0 || average > 1) return null;
  const ups = Math.round(average * count);
  // One is worked out from the other, so the two always add up to 100%.
  const share = Math.round(average * 100);
  return { up: `${share}%`, down: `${100 - share}%`, ups, downs: count - ups };
}
/** Each score's name with its average, the most given first. */
export function summarizeScores(scores: ReadonlyArray<Pick<AiScore, "name" | "value">>): AiScoreSummary[] {
  const byName = Map.groupBy(scores, (score) => score.name);
  return [...byName]
    .map(([name, given]) => ({ name, count: given.length, average: given.reduce((total, score) => total + score.value, 0) / given.length }))
    .sort((a, b) => b.count - a.count);
}
