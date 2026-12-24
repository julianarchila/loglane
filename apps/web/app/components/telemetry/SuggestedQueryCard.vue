<script setup lang="ts">
import { Icon } from "~/components/ui/icon";
import { useChartPalette } from "~/composables/useChartPalette";
import { ArrowRightIcon } from "~/utils/icons";
import { cardSketch, HEATMAP_COLUMNS as COLUMNS, HEATMAP_ROWS as ROWS, suggestionSeed } from "~/utils/telemetry/card-sketch";
import type { SqlSuggestion } from "~/utils/telemetry/sql";
import type { SuggestedQuery } from "~/utils/telemetry/suggested-queries";

// One suggested query: a small drawing of what its result looks like (one colour and grey, like a dashboard's
// tiles), its name in a few words, and what it shows. Clicking it runs it. The drawing is seeded with the query's
// hash, so each card has its own and keeps it on every visit.
const props = defineProps<{ suggestion: SuggestedQuery | SqlSuggestion }>();
const emit = defineEmits<{ select: [] }>();

const { color } = useChartPalette();
const ACCENT = computed(() => color(0));
const MUTED = "color-mix(in oklab, var(--ui-text-dimmed) 45%, transparent)";

const sketch = computed(() => cardSketch(suggestionSeed(props.suggestion)));
const heatmap = computed(() => sketch.value.heatmap);
const ranked = computed(() => sketch.value.ranked);
const spikes = computed(() => sketch.value.spikes);
const table = computed(() => sketch.value.table);
const patterns = computed(() => sketch.value.patterns);
const waterfall = computed(() => sketch.value.waterfall);
const stacked = computed(() => sketch.value.stacked);
const lines = computed(() => sketch.value.lines);
const common = computed(() => sketch.value.common);
</script>

<template>
  <button
    type="button"
    class="group flex h-full w-full flex-col overflow-hidden rounded-lg border border-(--ui-border) bg-(--ui-bg) text-left transition-colors hover:border-(--ui-border-accented) focus-visible:border-(--ui-border-accented) focus-visible:outline-none"
    @click="emit('select')"
  >
    <span class="block h-24 w-full shrink-0 border-b border-(--ui-border) bg-(--ui-bg-muted) px-4 py-3.5" aria-hidden="true">
      <svg v-if="suggestion.sketch === 'heatmap'" :viewBox="`0 0 ${COLUMNS} ${ROWS}`" preserveAspectRatio="none" class="size-full">
        <rect
          v-for="cell in heatmap"
          :key="`${cell.x}:${cell.y}`"
          :x="cell.x + 0.08"
          :y="ROWS - 1 - cell.y + 0.08"
          width="0.84"
          height="0.84"
          :fill="ACCENT"
          :fill-opacity="0.12 + cell.strength * 0.88"
        />
      </svg>

      <span v-else-if="suggestion.sketch === 'ranked'" class="flex size-full flex-col justify-between">
        <span v-for="(width, index) in ranked" :key="index" class="flex items-center gap-2">
          <span class="h-[3px] w-10 shrink-0 rounded-full bg-(--ui-text-dimmed)/35" />
          <span class="h-1.5 rounded-[2px]" :style="{ width: `${width * 0.75}%`, background: index === 0 ? ACCENT : MUTED }" />
        </span>
      </span>

      <span v-else-if="suggestion.sketch === 'spikes'" class="flex size-full items-end gap-[3px]">
        <span v-for="(bar, index) in spikes" :key="index" class="flex-1 rounded-t-[1px]" :style="{ height: `${bar.height * 100}%`, background: bar.accent ? ACCENT : MUTED }" />
      </span>

      <span v-else-if="suggestion.sketch === 'table'" class="flex size-full flex-col justify-between">
        <span v-for="(row, index) in table" :key="index" class="flex items-center gap-3">
          <span class="h-[3px] rounded-full bg-(--ui-text-dimmed)/45" :style="{ width: `${row.label * 0.5}%` }" />
          <span class="ml-auto flex w-1/2 items-center gap-2">
            <span v-for="(value, column) in row.values" :key="column" class="h-[3px] flex-1 overflow-hidden rounded-full bg-(--ui-bg-accented)">
              <span class="block h-full rounded-full" :style="{ width: `${value}%`, background: column === 0 ? ACCENT : MUTED }" />
            </span>
          </span>
        </span>
      </span>

      <span v-else-if="suggestion.sketch === 'patterns'" class="flex size-full flex-col justify-between">
        <span v-for="(row, index) in patterns" :key="index" class="flex items-center gap-2">
          <span class="h-2.5 w-[2px] shrink-0 rounded-full" :style="{ background: row.accent ? ACCENT : MUTED }" />
          <span class="h-[3px] rounded-full bg-(--ui-text-dimmed)/45" :style="{ width: `${row.text * 0.7}%` }" />
          <span class="ml-auto flex h-2.5 w-10 shrink-0 items-end gap-px">
            <span v-for="(value, column) in row.trend" :key="column" class="flex-1" :style="{ height: `${value * 12.5}%`, background: row.accent ? ACCENT : MUTED }" />
          </span>
        </span>
      </span>

      <span v-else-if="suggestion.sketch === 'stacked'" class="flex size-full items-end gap-[3px]">
        <span v-for="(bar, index) in stacked" :key="index" class="flex h-full flex-1 flex-col-reverse gap-px">
          <span class="rounded-b-[1px]" :style="{ height: `${bar.ok * 100}%`, background: MUTED }" />
          <span :style="{ height: `${bar.client * 100}%`, background: MUTED, opacity: 0.6 }" />
          <span class="rounded-t-[1px]" :style="{ height: `${bar.server * 100}%`, background: ACCENT }" />
        </span>
      </span>

      <svg v-else-if="suggestion.sketch === 'lines'" viewBox="0 0 100 40" preserveAspectRatio="none" class="size-full">
        <path
          v-for="(line, index) in [...lines].reverse()"
          :key="index"
          :d="line.d"
          fill="none"
          :stroke="line.accent ? ACCENT : MUTED"
          stroke-width="1.5"
          vector-effect="non-scaling-stroke"
          stroke-linejoin="round"
        />
      </svg>

      <span v-else-if="suggestion.sketch === 'common'" class="flex size-full flex-col justify-between">
        <span v-for="(row, index) in common" :key="index" class="flex items-center gap-3">
          <span class="h-[3px] rounded-full bg-(--ui-text-dimmed)/45" :style="{ width: `${row.text * 0.55}%` }" />
          <span class="ml-auto flex w-1/4 shrink-0 justify-end">
            <span class="h-1.5 rounded-[2px]" :style="{ width: `${row.count}%`, background: index === 0 ? ACCENT : MUTED }" />
          </span>
        </span>
      </span>

      <span v-else class="flex size-full flex-col justify-between">
        <span v-for="(span, index) in waterfall" :key="index" class="relative block h-2">
          <span class="absolute inset-y-0 rounded-[2px]" :style="{ left: `${span.left}%`, width: `${span.width}%`, background: index === 0 ? ACCENT : MUTED }" />
        </span>
      </span>
    </span>

    <span class="flex flex-1 flex-col gap-0.5 px-3.5 py-3">
      <span class="flex items-center gap-1.5 text-sm font-medium text-(--ui-text-highlighted)">
        {{ suggestion.title }}
        <Icon :icon="ArrowRightIcon" class="size-3.5 -translate-x-1 text-(--ui-text-muted) opacity-0 transition group-hover:translate-x-0 group-hover:opacity-100 group-focus-visible:translate-x-0 group-focus-visible:opacity-100" />
      </span>
      <span class="line-clamp-2 text-xs text-(--ui-text-muted)">{{ suggestion.description }}</span>
    </span>
  </button>
</template>
