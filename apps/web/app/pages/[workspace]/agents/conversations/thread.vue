<script setup lang="ts">
import AiAlertHost from "~/components/ai/AiAlertHost.vue";
import AiMessageParts from "~/components/ai/AiMessageParts.vue";
import AiSteps from "~/components/ai/AiSteps.vue";
import AiTraceTimeline from "~/components/ai/AiTraceTimeline.vue";
import ModelLogo from "~/components/ai/ModelLogo.vue";
import PersonName from "~/components/PersonName.vue";
import StatusText from "~/components/StatusText.vue";
import { Button } from "~/components/ui/button";
import { Icon } from "~/components/ui/icon";
import { Input } from "~/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { useAiApi } from "~/composables/api/ai";
import { useSettings } from "~/composables/useSettings";
import { useNewAlert } from "~/composables/useNewAlert";
import {
  type AiScore,
  type AiSpanInfo,
  type AiThread,
  aiEventsQuery,
  costText,
  formatCost,
  formatTokens,
  type MessageView,
  rowAlert,
  stuckAlert,
  scoreText,
  threadBlocks,
  threadOutcome,
  threadRows,
} from "~/utils/ai";
import { getApiError } from "~/utils/api-types";
import {
  AlertCircleIcon,
  BellIcon,
  ChartLineIcon,
  CircleCheckIcon,
  CircleXIcon,
  CoinsIcon,
  CpuIcon,
  HashIcon,
  MessageSquareTextIcon,
  SettingsIcon,
  StarIcon,
  TextAlignLeftIcon,
  ThumbsDownIcon,
  ThumbsUpIcon,
  Timer02Icon,
  UserIcon,
  WrenchIcon,
  XIcon,
} from "~/utils/icons";
import { exploreLink, formatMs } from "~/utils/services-types";
import { STATUS_TONE, type StatusMeta } from "~/utils/status-text";
import { encodeExplorerQuery } from "~/utils/telemetry/query";

// One conversation (or one run that names none) from its first message to its last, with what each reply cost, and the
// scores given to it.
definePageMeta({ layout: "app", middleware: ["auth"] });
useSeoMeta({ title: "Conversation · Loglane" });

const route = useRoute();
const wp = useWorkspacePath();
const api = useAiApi();
const toast = useToast();
const { settings, load: loadSettings } = useSettings();
const router = useRouter();
const { createAlert } = useNewAlert();
const one = (value: unknown) => (typeof value === "string" && value ? value : null);
const target = computed(() => {
  const conversation = one(route.query.conversation);
  const trace = one(route.query.trace);
  return conversation ? { conversation } : trace ? { trace } : null;
});
useBreadcrumbLabel(() => (target.value && "conversation" in target.value ? target.value.conversation : target.value ? `Trace ${target.value.trace.slice(0, 8)}` : undefined));

const thread = ref<AiThread | null>(null);
const scores = ref<AiScore[]>([]);
const failed = ref<string | null>(null);
async function load() {
  thread.value = null;
  scores.value = [];
  failed.value = null;
  const asked = target.value;
  if (!asked) {
    failed.value = "This link names no conversation.";
    return;
  }
  void api.scores
    .about(asked)
    .then((next) => {
      if (target.value === asked) scores.value = next;
    })
    .catch(() => {});
  try {
    await loadSettings();
    const next = await api.thread(asked, settings.value?.maxQueryDays ?? 90);
    if (target.value === asked) thread.value = next;
  } catch (error) {
    if (target.value === asked) failed.value = getApiError("Loglane could not load the conversation.", error).message;
  }
}
watch(target, load, { immediate: true });

const blocks = computed(() => (thread.value ? threadBlocks(threadRows(thread.value.items, thread.value.spans, thread.value.unresolved)) : []));
const several = computed(() => new Set(thread.value?.spans.flatMap((span) => span.agent ?? [])).size > 1);
const mainCall = computed(() => thread.value?.spans.find((span) => span.kind === "model"));

// How it went, beside the conversation's name.
const TONES = {
  error: { icon: CircleXIcon, class: STATUS_TONE.error },
  warning: { icon: AlertCircleIcon, class: STATUS_TONE.warning },
  ok: { icon: CircleCheckIcon, class: STATUS_TONE.muted },
};
const outcome = computed(() => (thread.value ? threadOutcome(thread.value, scores.value) : null));
const status = computed<StatusMeta | null>(() => (outcome.value ? { label: outcome.value.title, hint: outcome.value.detail ?? "", ...TONES[outcome.value.tone] } : null));
const alert = computed(() => {
  const [main] = thread.value?.unresolved ?? [];
  return main ? rowAlert(main.kind, main.name) : outcome.value?.tone === "warning" ? stuckAlert() : null;
});
const facts = computed(() => {
  const now = thread.value;
  if (!now) return [];
  const { totals } = now;
  return [
    { label: "Cost", icon: CoinsIcon, value: costText(totals) },
    { label: "Tokens", icon: HashIcon, value: `${formatTokens(totals.inputTokens)} in, ${formatTokens(totals.outputTokens)} out` },
    { label: "Model calls", icon: CpuIcon, value: `${totals.calls.toLocaleString("en-US")} ${totals.calls === 1 ? "call" : "calls"}` },
    { label: "Tool runs", icon: WrenchIcon, value: `${totals.toolCalls.toLocaleString("en-US")} ${totals.toolCalls === 1 ? "tool run" : "tool runs"}` },
    { label: "From the first call to the last", icon: Timer02Icon, value: now.startedAt !== null && now.endedAt !== null ? formatMs(now.endedAt - now.startedAt) : "–" },
  ];
});
const explore = computed(() => {
  const now = thread.value;
  if (!now || !target.value || now.startedAt === null || now.endedAt === null) return null;
  return wp(exploreLink(aiEventsQuery({ kind: "absolute", from: Math.floor(now.startedAt) - 60_000, to: Math.ceil(now.endedAt) + 60_000 }, target.value), encodeExplorerQuery));
});

// ---------- messages or timeline ----------

// In the URL, with the span the timeline is on, so a link opens what its sender saw.
const view = computed(() => (route.query.view === "timeline" ? "timeline" : "messages"));
const span = computed(() => one(route.query.span));
const show = (next: string, spanId?: string) => void router.replace({ query: { ...route.query, view: next === "timeline" ? "timeline" : undefined, span: spanId } });
const showSpan = (item: { spanId: string }) => show("timeline", item.spanId);
const OPEN_RUNS = 2;
const runs = computed(() => {
  const now = thread.value;
  if (!now) return [];
  return now.traceIds
    .map((traceId) => {
      const asked = now.items.filter((item) => item.traceId === traceId && item.message.role === "user").at(-1);
      const text = asked?.message.parts
        .find((part) => part.type === "text")
        ?.text.replace(/\s+/g, " ")
        .slice(0, 200);
      const spans = now.spans.filter((item) => item.traceId === traceId);
      return {
        traceId,
        title: text || `Trace ${traceId.slice(0, 8)}`,
        at: spans.length ? Math.min(...spans.map((item) => item.startMs)) : null,
        spanId: spans.some((item) => item.spanId === span.value) ? span.value : null,
      };
    })
    .sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
});

const name = (message: MessageView) =>
  message.role === "user"
    ? (thread.value?.user ?? "User")
    : message.role === "assistant"
      ? (several.value && message.agent) || "Assistant"
      : message.role === "system"
        ? "System"
        : "Tool";
const callFacts = (item: AiSpanInfo) =>
  [
    item.model,
    formatMs(item.durationMs),
    item.usage && `${formatTokens(item.usage.inputTokens + item.usage.outputTokens)} tokens`,
    item.costSource === "unpriced" ? "unpriced" : formatCost(item.cost),
  ]
    .filter(Boolean)
    .join(" · ");
const openPrompts = ref(new Set<number>());
function togglePrompt(index: number) {
  const next = new Set(openPrompts.value);
  if (!next.delete(index)) next.add(index);
  openPrompts.value = next;
}

// ---------- scores ----------

const comment = ref("");
const scoring = ref(false);
async function rate(value: 0 | 1) {
  if (!target.value) return;
  scoring.value = true;
  try {
    const about = "conversation" in target.value ? { conversationId: target.value.conversation } : { traceId: target.value.trace };
    const score = await api.scores.create({ name: "thumbs", value, comment: comment.value.trim() || undefined, ...about });
    scores.value = [score, ...scores.value];
    comment.value = "";
  } catch (error) {
    toast.add({ title: getApiError("Loglane could not save the score.", error).message, color: "error" });
  } finally {
    scoring.value = false;
  }
}
async function removeScore(score: AiScore) {
  try {
    await api.scores.remove(score.id);
    scores.value = scores.value.filter((item) => item.id !== score.id);
  } catch (error) {
    toast.add({ title: getApiError("Loglane could not delete the score.", error).message, color: "error" });
  }
}
const isPerson = (id: string) => id.startsWith("user_");
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
    <PageHeader title="Conversation">
      <template v-if="status" #meta><StatusText :meta="status" size="sm" /></template>
      <template #actions>
        <Button v-if="explore" variant="secondary" size="sm" :to="explore"><Icon :icon="ChartLineIcon" />Explore</Button>
        <Button v-if="alert" variant="secondary" size="sm" @click="createAlert(alert)"><Icon :icon="BellIcon" />Create alert</Button>
      </template>
    </PageHeader>
    <div v-if="failed" class="flex flex-col items-center gap-3 px-6 py-16 text-center">
      <Icon :icon="AlertCircleIcon" class="size-6 text-(--ui-text-dimmed)" />
      <p class="text-sm text-(--ui-text-highlighted)">{{ failed }}</p>
      <Button variant="secondary" size="sm" :to="wp('/agents/conversations')">All conversations</Button>
    </div>
    <template v-else>
      <div class="sticky top-0 z-20 flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-(--ui-border) bg-(--ui-bg) px-3 py-2 sm:px-6">
        <Tabs :model-value="view" @update:model-value="(value) => show(String(value))">
          <TabsList>
            <TabsTrigger value="messages"><Icon :icon="MessageSquareTextIcon" />Messages</TabsTrigger>
            <TabsTrigger value="timeline"><Icon :icon="TextAlignLeftIcon" />Timeline</TabsTrigger>
          </TabsList>
        </Tabs>
        <div class="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-(--ui-text)">
          <UTooltip v-for="fact in facts" :key="fact.label" :text="fact.label"><MetaItem :icon="fact.icon" class="tabular-nums">{{ fact.value }}</MetaItem></UTooltip>
          <USkeleton v-if="!thread" class="h-4 w-80 max-w-full" />
        </div>
      </div>

      <div v-if="view === 'timeline'">
        <div v-if="!thread" class="flex flex-col gap-3 px-3 py-6 sm:px-6"><USkeleton v-for="n in 6" :key="n" class="h-8 w-full" /></div>
        <AiTraceTimeline v-for="(run, index) in runs" v-else :key="run.traceId" :trace-id="run.traceId" :at="run.at" :title="run.title" :initially-open="!span && index < OPEN_RUNS" :span-id="run.spanId" />
      </div>

      <div v-else class="grid min-w-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div class="min-w-0 px-3 py-6 sm:px-6 lg:border-r lg:border-(--ui-border)">
          <div v-if="!thread" class="flex flex-col gap-4"><USkeleton v-for="n in 5" :key="n" class="h-16 w-2/3" :class="n % 2 && 'self-end'" /></div>
          <div v-else class="flex flex-col gap-5">
            <p v-if="!thread.complete" class="text-sm text-(--ui-text-muted)">This conversation is too long to show whole. Its latest part is below, and the numbers above cover only that part.</p>
            <p v-if="thread.withoutContent" class="text-sm text-(--ui-text-muted)">
              {{ thread.withoutContent === thread.totals.calls ? "The messages were not kept. The app did not send them, or the dataset does not store them." : `${thread.withoutContent} of ${thread.totals.calls} model calls came without their messages.` }}
            </p>
            <!-- System on a dashed card, people on the right, the agent on the left. -->
            <button v-for="(prompt, index) in thread.system" :key="`system-${index}`" type="button" class="w-full rounded-lg border border-dashed border-(--ui-border-accented) px-4 py-3 text-left" :aria-expanded="openPrompts.has(index)" @click="togglePrompt(index)">
              <span class="flex items-center gap-2 text-xs text-(--ui-text-muted)"><Icon :icon="SettingsIcon" class="size-3.5" />System<template v-if="prompt.agent">, {{ prompt.agent }}</template></span>
              <span class="mt-1.5 block text-sm leading-6 break-words text-(--ui-text-muted)" :class="openPrompts.has(index) ? 'whitespace-pre-wrap' : 'line-clamp-2'">{{ prompt.text }}</span>
            </button>
            <template v-for="block in blocks" :key="block.key">
              <AiSteps v-if="block.type === 'steps'" :block="block" @span="showSpan" />
              <div v-else class="flex max-w-[min(85%,48rem)] min-w-0 flex-col gap-1.5" :class="block.message.role === 'user' ? 'items-end self-end' : 'items-start self-start'">
                <div class="flex items-center gap-2 text-xs text-(--ui-text-muted)">
                  <ModelLogo v-if="block.message.role === 'assistant'" :model="block.message.call?.model ?? mainCall?.model" :provider="block.message.call?.provider ?? mainCall?.provider" class="size-3.5 shrink-0" />
                  <Icon v-else :icon="block.message.role === 'user' ? UserIcon : block.message.role === 'system' ? SettingsIcon : WrenchIcon" class="size-3.5" />
                  <span class="font-medium text-(--ui-text)">{{ name(block.message) }}</span>
                  <Timestamp :date="block.message.at" format="precise" />
                </div>
                <div class="max-w-full min-w-0 rounded-2xl px-4 py-2.5" :class="block.message.role === 'user' ? 'rounded-tr-md bg-(--ui-bg-accented)' : 'rounded-tl-md border border-(--ui-border) bg-(--ui-bg-muted)'"><AiMessageParts :parts="block.message.parts" /></div>
                <button v-if="block.message.call" type="button" class="max-w-full truncate text-xs text-(--ui-text-dimmed) hover:text-(--ui-text) hover:underline" title="Show in the timeline" @click="showSpan(block.message.call)">{{ callFacts(block.message.call) }}</button>
              </div>
            </template>
          </div>
        </div>

        <aside class="min-w-0 max-lg:border-t max-lg:border-(--ui-border)">
          <Panel title="Scores" :icon="StarIcon">
            <div class="flex flex-col gap-3">
              <Input v-model="comment" placeholder="Comment (optional)" maxlength="5000" aria-label="Comment" />
              <div class="flex gap-2">
                <Button variant="secondary" size="sm" class="flex-1" :disabled="scoring || !thread" @click="rate(1)"><Icon :icon="ThumbsUpIcon" />Good</Button>
                <Button variant="secondary" size="sm" class="flex-1" :disabled="scoring || !thread" @click="rate(0)"><Icon :icon="ThumbsDownIcon" />Bad</Button>
              </div>
              <ul v-if="scores.length" class="flex flex-col divide-y divide-(--ui-border)">
                <li v-for="score in scores" :key="score.id" class="flex items-start gap-2 py-2 text-sm">
                  <div class="min-w-0 flex-1">
                    <p><span class="text-(--ui-text-muted)">{{ score.name }}</span> <span class="font-medium text-(--ui-text-highlighted)">{{ scoreText(score) }}</span></p>
                    <p v-if="score.comment" class="whitespace-pre-wrap break-words text-(--ui-text)">{{ score.comment }}</p>
                    <p class="flex flex-wrap items-center gap-1 text-xs text-(--ui-text-dimmed)">
                      <template v-if="score.user">{{ score.user }}</template><PersonName v-else-if="isPerson(score.createdBy)" :user-id="score.createdBy" :avatar="false" /><template v-else>API</template>
                      <Timestamp :date="score.createdAt" format="relative" />
                    </p>
                  </div>
                  <Button variant="ghost" size="icon-xs" class="text-(--ui-text-dimmed)" aria-label="Delete score" @click="removeScore(score)"><Icon :icon="XIcon" /></Button>
                </li>
              </ul>
              <p v-else class="text-sm text-(--ui-text-muted)">No scores yet.</p>
            </div>
          </Panel>
        </aside>
      </div>
    </template>
    <AiAlertHost />
  </div>
</template>
