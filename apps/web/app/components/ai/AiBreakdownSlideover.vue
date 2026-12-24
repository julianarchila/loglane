<script setup lang="ts">
import ModelLogo from "~/components/ai/ModelLogo.vue";
import ToolLogo from "~/components/ai/ToolLogo.vue";
import TimeSeriesChart from "~/components/charts/TimeSeriesChart.vue";
import Quantity from "~/components/Quantity.vue";
import ResizableSlideover from "~/components/ResizableSlideover.vue";
import Timestamp from "~/components/Timestamp.vue";
import { Button } from "~/components/ui/button";
import { Icon } from "~/components/ui/icon";
import { useAiApi } from "~/composables/api/ai";
import { useApi } from "~/composables/useApi";
import { useMarkers } from "~/composables/useMarkers";
import { useNewAlert } from "~/composables/useNewAlert";
import {
  type AiBreakdown,
  type AiBreakdownRow,
  type AiConversation,
  type AiRowMetric,
  aiRowMetricQuery,
  aiRowQuery,
  conversationTitle,
  costText,
  formatTokens,
  reasonOf,
  rowAlert,
  threadPath,
} from "~/utils/ai";
import { getApiError } from "~/utils/api-types";
import { AlertCircleIcon, BellIcon, ChartLineIcon, CircleXIcon, CoinsIcon, CpuIcon, HashIcon, BotIcon, Timer02Icon, TriangleAlertIcon, UserIcon, WrenchIcon } from "~/utils/icons";
import { siblingIds } from "~/utils/panel-links";
import { exploreLink, formatMs, formatPercent } from "~/utils/services-types";
import { buildQueryRequest, encodeExplorerQuery, resolveTimeframe, type TimeRange } from "~/utils/telemetry/query";
import { type ChartCalculation, toChartCalculations } from "~/utils/telemetry/results";

// One model, agent, tool or user, beside the table it was picked from: its numbers, those numbers over time, then the
// conversations that used it. Back and forward step through the table's rows as shown.
const props = defineProps<{ by: AiBreakdown; rows: AiBreakdownRow[]; found: AiBreakdownRow[]; range: TimeRange }>();
/** The name of the open row; empty when closed. */
const name = defineModel<string>("name", { required: true });
const wp = useWorkspacePath();
const api = useApi();
const ai = useAiApi();
const { createAlert } = useNewAlert();
const { markers } = useMarkers(() => resolveTimeframe(props.range, Date.now()));

const row = computed(() => props.found.find((item) => item.name === name.value) ?? null);
const open = computed({
  get: () => row.value !== null,
  set: (value: boolean) => {
    if (!value) name.value = "";
  },
});
const neighbours = computed(() => siblingIds(props.rows, name.value, (item) => item.name));
const step = (id: string | null) => {
  if (id) name.value = id;
};

const isTool = computed(() => props.by === "tool");
const facts = computed(() => {
  const item = row.value;
  if (!item) return [];
  const duration = { label: "Response time (p95)", icon: Timer02Icon, value: formatMs(item.p95Ms) };
  const failures = [
    { label: "Errors", icon: CircleXIcon, value: item.errors.toLocaleString("en-US") },
    { label: "Error rate", icon: TriangleAlertIcon, value: formatPercent(item.errorRate) },
  ];
  if (isTool.value) return [{ label: "Runs", icon: WrenchIcon, value: item.calls.toLocaleString("en-US") }, duration, ...failures];
  return [
    { label: "Cost", icon: CoinsIcon, value: costText(item) },
    { label: "Model calls", icon: CpuIcon, value: item.calls.toLocaleString("en-US") },
    { label: "Tokens", icon: HashIcon, value: formatTokens(item.inputTokens + item.outputTokens) },
    duration,
    ...failures,
  ];
});

const METRICS = computed<Array<{ metric: AiRowMetric; title: string; yLabel: string }>>(() => [
  isTool.value ? { metric: "calls", title: "Runs", yLabel: "runs" } : { metric: "cost", title: "Cost", yLabel: "US dollars" },
  { metric: "errors", title: "Errors", yLabel: "errors" },
]);
const query = (metric: AiRowMetric) => aiRowMetricQuery(props.by, name.value, metric, props.range);
const charts = ref<Array<{ metric: AiRowMetric; title: string; yLabel: string; data: ChartCalculation[] }> | null>(null);
const chartsFailed = ref<string | null>(null);
const conversations = ref<AiConversation[] | null>(null);
const conversationsFailed = ref<string | null>(null);
const STEP = 10;
const shown = ref(STEP);
let runId = 0;
async function load() {
  const id = ++runId;
  charts.value = null;
  conversations.value = null;
  chartsFailed.value = null;
  conversationsFailed.value = null;
  shown.value = STEP;
  if (!name.value) return;
  const now = Date.now();
  const metrics = METRICS.value;
  await Promise.all([
    Promise.all(metrics.map((item) => api.telemetry.query(buildQueryRequest(query(item.metric), { now })))).then(
      (results) => {
        if (id === runId) charts.value = metrics.map((item, index) => ({ ...item, data: toChartCalculations(results[index]?.calculations ?? []) }));
      },
      (error) => {
        if (id === runId) chartsFailed.value = getApiError("Loglane could not load the charts.", error).message;
      },
    ),
    ai.conversations(props.range, { [props.by]: name.value }).then(
      (found) => {
        if (id === runId) conversations.value = found;
      },
      (error) => {
        if (id === runId) conversationsFailed.value = getApiError("Loglane could not load the conversations.", error).message;
      },
    ),
  ]);
}
watch([name, () => props.range], load, { deep: true, immediate: true });
</script>

<template>
  <ResizableSlideover
    v-model:open="open"
    storage-key="agents-row"
    :default-width="640"
    :title="name"
    :can-previous="!!neighbours.previous"
    :can-next="!!neighbours.next"
    :previous-label="`Previous ${by}`"
    :next-label="`Next ${by}`"
    @previous="step(neighbours.previous)"
    @next="step(neighbours.next)"
  >
    <template #title>
      <p class="flex min-w-0 items-center gap-2.5 text-base font-semibold text-(--ui-text-highlighted)" :title="name">
        <ModelLogo v-if="by === 'model'" :model="name" :provider="row?.provider" class="size-4 shrink-0" />
        <ToolLogo v-else-if="by === 'tool'" :tool="name" class="size-4 shrink-0" />
        <Icon v-else :icon="by === 'agent' ? BotIcon : UserIcon" class="size-4 shrink-0 text-(--ui-text-muted)" />
        <span class="truncate">{{ name }}</span>
      </p>
    </template>

    <div v-if="row" class="flex flex-col divide-y divide-(--ui-border)">
      <div class="flex flex-wrap items-center gap-2 px-4 py-3 sm:px-5">
        <Button variant="secondary" size="sm" :to="wp(exploreLink(aiRowQuery(by, name, range), encodeExplorerQuery))"><Icon :icon="ChartLineIcon" />Explore</Button>
        <Button variant="secondary" size="sm" @click="createAlert(rowAlert(by, name))"><Icon :icon="BellIcon" />Create alert</Button>
        <Button v-if="by === 'model' && row.unpricedCalls" variant="secondary" size="sm" :to="wp('/settings/model-prices')"><Icon :icon="CoinsIcon" />Set a price</Button>
      </div>
      <dl class="grid grid-cols-2 gap-x-8 gap-y-2.5 px-4 py-4 text-sm sm:px-5">
        <div v-for="fact in facts" :key="fact.label" class="flex min-w-0 items-center justify-between gap-3">
          <dt class="flex min-w-0 items-center gap-1.5 text-(--ui-text-muted)"><Icon :icon="fact.icon" class="size-4 shrink-0 text-(--ui-text-dimmed)" />{{ fact.label }}</dt>
          <dd class="shrink-0 font-mono tabular-nums text-(--ui-text)"><Quantity :text="fact.value" /></dd>
        </div>
      </dl>

      <p v-if="chartsFailed" class="px-4 py-4 text-sm text-(--ui-error) sm:px-5">{{ chartsFailed }}</p>
      <template v-else-if="!charts">
        <div v-for="n in 2" :key="n" class="flex flex-col gap-2 px-4 py-4 sm:px-5"><USkeleton class="h-4 w-32" /><USkeleton class="h-[160px] w-full" /></div>
      </template>
      <div v-for="chart in charts ?? []" v-else :key="chart.metric" class="min-w-0 px-4 py-4 sm:px-5">
        <TimeSeriesChart bare :title="chart.title" :tone="chart.metric === 'errors' ? 'error' : undefined" :data="chart.data" :y-label="chart.yLabel" :height="160" :markers="markers" :share-query="query(chart.metric)" :share-title="`${chart.title} · ${name}`" />
      </div>

      <section aria-label="Conversations">
        <h3 class="px-4 pt-4 pb-2 text-sm font-medium text-(--ui-text-highlighted) sm:px-5">
          Conversations <span v-if="conversations" class="ml-1 font-mono font-normal tabular-nums text-(--ui-text-dimmed)">{{ conversations.length }}</span>
        </h3>
        <p v-if="conversationsFailed" class="px-4 pb-4 text-sm text-(--ui-error) sm:px-5">{{ conversationsFailed }}</p>
        <div v-else-if="!conversations" class="flex flex-col gap-2 px-4 pb-4 sm:px-5"><USkeleton v-for="n in 4" :key="n" class="h-9 w-full" /></div>
        <p v-else-if="!conversations.length" class="px-4 pb-4 text-sm text-(--ui-text-muted) sm:px-5">None in this range.</p>
        <ul v-else class="divide-y divide-(--ui-border) border-t border-(--ui-border)">
          <li v-for="item in conversations.slice(0, shown)" :key="item.conversationId ?? item.traceId ?? ''">
            <NuxtLink :to="wp(threadPath(item))" class="flex h-11 min-w-0 items-center gap-3 px-4 text-sm hover:bg-(--ui-bg-hover) focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary sm:px-5">
              <span class="min-w-0 flex-1 truncate font-medium text-(--ui-text-highlighted)" :title="conversationTitle(item)">{{ conversationTitle(item) }}</span>
              <span v-if="reasonOf(item)" class="flex min-w-0 max-w-[45%] items-center gap-1.5 text-(--ui-text-muted)" :title="reasonOf(item)?.text">
                <Icon v-if="reasonOf(item)?.bad" :icon="AlertCircleIcon" class="size-3.5 shrink-0 text-(--ui-error)" /><span class="truncate">{{ reasonOf(item)?.text }}</span>
              </span>
              <Timestamp :date="item.lastAt" format="relative" class="shrink-0 text-(--ui-text-muted)" />
            </NuxtLink>
          </li>
        </ul>
        <button v-if="conversations && conversations.length > shown" type="button" class="w-full border-t border-(--ui-border) px-4 py-2.5 text-left text-sm text-(--ui-text-muted) hover:text-(--ui-text) sm:px-5" @click="shown += STEP">Show more</button>
      </section>
    </div>
  </ResizableSlideover>
</template>
