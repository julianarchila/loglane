<script setup lang="ts">
import Quantity from "~/components/Quantity.vue";
import { Icon } from "~/components/ui/icon";
import { AlertCircleIcon, ArrowDown01Icon, ArrowRight01Icon, Cancel01Icon } from "~/utils/icons";
import { useLocalStorage } from "@vueuse/core";
import SpanSidePanel from "./SpanSidePanel.vue";
import SpanLogo from "./SpanLogo.vue";
import TraceColumnPicker from "./TraceColumnPicker.vue";
import { useLogoColors } from "~/composables/useLogoColors";
import { useLinkedSpan } from "~/composables/telemetry/useLinkedSpan";
import { siblingIds } from "~/utils/panel-links";
import { formatTokens } from "~/utils/ai";
import { formatDuration } from "~/utils/telemetry/results";
import { columnLabel, isBuiltInColumn, spanAttributeKeys, spanColumnValue } from "~/utils/telemetry/trace-columns";
import { axisTicks, selfTimes, type Waterfall, type WaterfallSpan, visibleSpans } from "~/utils/telemetry/trace-waterfall";

const props = defineProps<{ waterfall: Waterfall }>();

const shown = useLocalStorage<string[]>("trace-timeline-columns", []);
const keys = computed(() => spanAttributeKeys(props.waterfall.spans.map((span) => span.event)));
const gridStyle = computed(() => ({
  gridTemplateColumns: ["minmax(0,2fr)", ...shown.value.map((id) => (id === "duration" || id === "self" ? "76px" : "minmax(0,140px)")), "minmax(0,3fr)"].join(" "),
}));

const table = ref<HTMLElement | null>(null);
const collapsed = ref(new Set<string>());
const selectedId = ref<string | null>(null);
const rows = computed(() => visibleSpans(props.waterfall.spans, collapsed.value));
const ticks = computed(() => axisTicks(props.waterfall.durationMs));
const self = computed(() => selfTimes(props.waterfall));
// A bar is the colour of the logo on its row, and red when the span failed.
const logoColor = useLogoColors(() => props.waterfall.spans.map((span) => span.identity.logo));
const color = (span: WaterfallSpan): string => (span.error ? "var(--ui-error)" : logoColor(span.identity.logo));

function cell(span: WaterfallSpan, id: string): string {
  if (id === "service") return span.service;
  if (id === "duration") return formatDuration(span.durationMs);
  if (id === "self") return formatDuration(self.value.get(span.id)?.ms ?? span.durationMs);
  return spanColumnValue(span.event, id);
}

// A model call's bar also says how many tokens it used, and the slowest step of an agent's run is marked.
const tokens = (span: WaterfallSpan): string => {
  const count = Number(span.event.source["$ai.totalTokens"]);
  return span.event.source["$ai.kind"] === "model" && count > 0 ? `${formatTokens(count)} tokens` : "";
};
const slowest = computed(() => {
  const steps = props.waterfall.spans.filter((span) => ["model", "tool"].includes(String(span.event.source["$ai.kind"])));
  const [first, second, third] = steps.sort((a, b) => b.durationMs - a.durationMs);
  // Steps that took about as long have no slowest one.
  return first && second && third && first.durationMs > second.durationMs * 1.2 ? first.id : null;
});

function toggleCollapse(id: string) {
  const next = new Set(collapsed.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  collapsed.value = next;
}

function select(id: string) {
  selectedId.value = selectedId.value === id ? null : id;
}
const selectedSpan = computed(() => props.waterfall.spans.find((span) => span.id === selectedId.value) ?? null);
// The span panel steps through the rows as shown; a link to a span (?span= on the trace page, or the span
// the trace panel was opened on) opens that span's panel.
const neighbours = computed(() => siblingIds(rows.value, selectedId.value, (span) => span.id));
const linkedSpan = useLinkedSpan();
watch(
  [() => props.waterfall.spans.length, linkedSpan] as const,
  async ([, linked], [, before] = [0, null]) => {
    if (!linked || (selectedId.value !== null && linked === before) || !props.waterfall.spans.some((span) => span.id === linked)) return;
    selectedId.value = linked;
    await nextTick();
    table.value?.querySelector(`[data-span="${CSS.escape(linked)}"]`)?.scrollIntoView({ block: "nearest" });
  },
  { immediate: true },
);

// The cursor line follows the pointer over the timeline column and reads the time under it.
const axis = ref<HTMLElement | null>(null);
const cursor = ref<{ x: number; ms: number } | null>(null);
function trackCursor(event: MouseEvent) {
  const lane = axis.value?.getBoundingClientRect();
  const box = table.value?.getBoundingClientRect();
  if (!lane?.width || !box || event.clientX < lane.left || event.clientX > lane.right) {
    cursor.value = null;
    return;
  }
  cursor.value = { x: event.clientX - box.left, ms: ((event.clientX - lane.left) / lane.width) * props.waterfall.durationMs };
}

// The duration sits after the bar, or before it when the bar ends late. A bar that fills the timeline has
// no room on either side, so its label goes inside, over the bar's end.
function labelPlacement(span: WaterfallSpan): { class: string; style: Record<string, string> } {
  const end = span.offsetPercent + span.widthPercent;
  if (end <= 82) return { class: "pl-1.5", style: { left: `${end}%` } };
  if (span.offsetPercent >= 12) return { class: "pr-1.5", style: { right: `${100 - span.offsetPercent}%` } };
  return { class: "mr-1 rounded bg-(--ui-bg) px-1", style: { right: `${100 - end}%` } };
}
</script>

<template>
  <div class="flex items-start">
    <div ref="table" data-trace-frame class="relative min-w-0 flex-1 border border-(--ui-border) text-xs" @mousemove="trackCursor" @mouseleave="cursor = null">
      <template v-if="cursor">
        <span class="pointer-events-none absolute inset-y-0 z-10 w-px bg-(--ui-text-highlighted)" :style="{ left: `${cursor.x}px` }" />
        <span
          class="pointer-events-none absolute top-1 z-20 -translate-x-1/2 rounded bg-(--ui-text-highlighted) px-1.5 py-0.5 font-mono tabular-nums text-(--ui-bg)"
          :style="{ left: `${cursor.x}px` }"
        >{{ formatDuration(cursor.ms) }}</span>
      </template>
      <div class="grid h-8 items-center gap-4 border-b border-(--ui-border) px-3 text-(--ui-text-dimmed)" :style="gridStyle">
        <div class="flex items-center justify-between gap-2">
          <span>Span</span>
          <TraceColumnPicker v-model="shown" :keys="keys" />
        </div>
        <div v-for="id in shown" :key="id" class="group flex min-w-0 items-center gap-1" :class="{ 'justify-end': id === 'duration' || id === 'self' }">
          <span class="truncate" :class="{ 'font-mono text-[11px]': !isBuiltInColumn(id) }" :title="columnLabel(id)">{{ columnLabel(id) }}</span>
          <button
            type="button"
            class="shrink-0 rounded opacity-0 transition-opacity group-hover:opacity-100 hover:text-(--ui-text-highlighted) focus-visible:opacity-100"
            :aria-label="`Remove the ${columnLabel(id)} column`"
            @click="shown = shown.filter((item) => item !== id)"
          >
            <Icon :icon="Cancel01Icon" class="size-3" />
          </button>
        </div>
        <div ref="axis" class="relative h-full">
          <span
            v-for="(tick, index) in ticks"
            :key="tick.percent"
            class="absolute top-1/2 -translate-y-1/2 whitespace-nowrap font-mono tabular-nums"
            :class="index === 0 ? '' : index === ticks.length - 1 ? '-translate-x-full' : '-translate-x-1/2'"
            :style="{ left: `${tick.percent}%` }"
          ><Quantity :text="formatDuration(tick.ms)" /></span>
        </div>
      </div>
      <ul>
        <li v-for="span in rows" :key="span.id" :data-span="span.id" class="border-b border-(--ui-border) last:border-b-0">
          <div
            role="button"
            tabindex="0"
            :class="selectedId === span.id ? 'bg-(--ui-bg-elevated)' : 'hover:bg-(--ui-bg-elevated)/60'"
            class="grid h-9 cursor-default items-center gap-4 px-3"
            :style="gridStyle"
            @click="select(span.id)"
            @keydown.enter="select(span.id)"
          >
            <div class="flex h-full min-w-0 items-center gap-1.5">
              <span v-for="level in span.depth" :key="level" class="relative h-full w-3 shrink-0">
                <span class="absolute inset-y-0 left-1.5 w-px bg-(--ui-border)" />
              </span>
              <button
                v-if="span.childCount"
                type="button"
                class="flex size-4 shrink-0 items-center justify-center rounded text-(--ui-text-dimmed) hover:text-(--ui-text-highlighted)"
                :aria-label="collapsed.has(span.id) ? 'Show the child spans' : 'Hide the child spans'"
                @click.stop="toggleCollapse(span.id)"
              >
                <Icon :icon="collapsed.has(span.id) ? ArrowRight01Icon : ArrowDown01Icon" class="size-3" />
              </button>
              <span v-else class="size-4 shrink-0" />
              <SpanLogo :logo="span.identity.logo" size="xs" />
              <span v-if="span.identity.prefix" class="shrink-0 font-mono text-[11px] text-(--ui-text-muted)">{{ span.identity.prefix }}</span>
              <span class="max-w-[75%] shrink-0 truncate text-(--ui-text-highlighted)" :title="span.identity.name">{{ span.identity.name }}</span>
              <span v-if="span.identity.detail" class="min-w-0 flex-1 basis-0 truncate text-(--ui-text-dimmed)" :title="span.identity.detail">{{ span.identity.detail }}</span>
              <span v-if="collapsed.has(span.id)" class="shrink-0 font-mono tabular-nums text-(--ui-text-dimmed)">+{{ span.childCount }}</span>
              <Icon v-if="span.error" :icon="AlertCircleIcon" class="size-3.5 shrink-0 text-(--ui-error)" />
            </div>
            <span
              v-for="id in shown"
              :key="id"
              class="truncate"
              :class="{
                'text-right font-mono tabular-nums': id === 'duration' || id === 'self',
                'text-(--ui-error)': id === 'duration' && span.error,
                'text-(--ui-text-highlighted)': id === 'duration' && !span.error,
                'text-(--ui-text-muted)': id !== 'duration',
              }"
              :title="cell(span, id) ? `${columnLabel(id)}: ${cell(span, id)}` : undefined"
            ><Quantity v-if="id === 'duration' || id === 'self'" :text="cell(span, id)" /><template v-else>{{ cell(span, id) || "-" }}</template></span>
            <div class="relative h-full">
              <span
                class="absolute top-1/2 h-2 -translate-y-1/2 rounded-sm opacity-30"
                :style="{ left: `${span.offsetPercent}%`, width: `${span.widthPercent}%`, backgroundColor: color(span) }"
              />
              <span
                v-for="(segment, index) in self.get(span.id)?.segments ?? []"
                :key="index"
                class="absolute top-1/2 h-2 -translate-y-1/2 rounded-sm"
                :style="{ left: `${segment.left}%`, width: `max(${segment.width}%, 2px)`, backgroundColor: color(span) }"
              />
              <span
                v-if="!shown.includes('duration')"
                class="absolute top-1/2 -translate-y-1/2 whitespace-nowrap font-mono tabular-nums"
                :class="[labelPlacement(span).class, span.error ? 'text-(--ui-error)' : 'text-(--ui-text-muted)']"
                :style="labelPlacement(span).style"
              ><Quantity :text="formatDuration(span.durationMs)" /><template v-if="tokens(span)">{{ ` · ${tokens(span)}` }}</template><span v-if="slowest === span.id" class="ml-1.5 rounded border border-(--ui-border-accented) px-1 font-sans text-[11px] text-(--ui-text)">Slowest</span></span>
            </div>
          </div>
        </li>
      </ul>
    </div>
    <SpanSidePanel
      v-if="selectedSpan"
      :calls="[selectedSpan]"
      :trace-start-ms="waterfall.startMs"
      :trace-end-ms="waterfall.endMs"
      :can-previous="!!neighbours.previous"
      :can-next="!!neighbours.next"
      class="sticky top-4 max-h-[calc(100vh-2rem)]"
      @previous="selectedId = neighbours.previous ?? selectedId"
      @next="selectedId = neighbours.next ?? selectedId"
      @close="selectedId = null"
    />
  </div>
</template>
