<script setup lang="ts">
import { Button } from "~/components/ui/button";
import { Icon } from "~/components/ui/icon";
import { Input } from "~/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { ChevronDownIcon, Clock01Icon } from "~/utils/icons";
import { detailBucketGrainMs } from "@loglane/core/bucketing";
import { useTimezone } from "~/composables/useTimezone";
import { zonedDay, zonedTime } from "~/utils/telemetry/results";
import { fromZonedInput, toZonedInput, zoneLabel } from "~/utils/timezone";
import { bucketWidthLabel, granularityOptionsFor, MAX_QUERY_DAYS, rangeShortLabel, RELATIVE_PRESETS, resolveTimeframe, type TimeRange } from "~/utils/telemetry/query";

const props = defineProps<{ range: TimeRange; bucketMs?: number; maxDays?: number; hideGranularity?: boolean }>();
const emit = defineEmits<{ apply: [range: TimeRange, bucketMs: number | undefined] }>();

const AUTO = "auto";
// The API caps one query at maxQueryDays (31); the settings carry the deployment's value.
const maxDays = computed(() => props.maxDays ?? MAX_QUERY_DAYS);
const presets = computed(() => RELATIVE_PRESETS.filter((preset) => preset.ms <= maxDays.value * 86_400_000));

const open = ref(false);
const mode = ref<"relative" | "absolute">(props.range.kind);
const from = ref("");
const to = ref("");
const absoluteError = ref("");

// datetime-local inputs carry no zone; the picker reads and writes them in the zone the page shows.
const toInput = (ms: number) => toZonedInput(ms);
const fromInput = (value: string) => (value ? fromZonedInput(value) : Number.NaN);
// The button names a relative range by its preset ("1d") and an absolute one by its ends, in the zone
// the page shows.
const buttonLabel = computed(() => {
  const range = props.range;
  if (range.kind === "relative") return rangeShortLabel(range);
  const format = (ms: number) => `${zonedDay(ms)}, ${zonedTime(ms).slice(0, 5)}`;
  return `${format(range.from)} to ${format(range.to)} ${zoneLabel(range.from)}`;
});
// The zone every time on the page is shown in, chosen here as on Cloudflare's dashboard.
const { zone, options: zoneOptions } = useTimezone();

watch(open, (isOpen) => {
  if (!isOpen) return;
  mode.value = props.range.kind;
  const window = resolveTimeframe(props.range, Date.now());
  from.value = toInput(window.from);
  to.value = toInput(window.to);
  absoluteError.value = "";
});

const span = computed(() => {
  const window = resolveTimeframe(props.range, Date.now());
  return window.to - window.from;
});
const granularityItems = computed(() => [
  { label: `Auto (${bucketWidthLabel(detailBucketGrainMs(span.value))})`, value: AUTO },
  ...granularityOptionsFor(span.value).map((option) => ({ label: option.label, value: String(option.ms) })),
]);
const granularity = computed({
  get: () => (props.bucketMs && granularityItems.value.some((item) => item.value === String(props.bucketMs)) ? String(props.bucketMs) : AUTO),
  set: (value: string) => emit("apply", props.range, value === AUTO ? undefined : Number(value)),
});

// A bucket width chosen for a short window can draw thousands of buckets over a long one, so a new range resets it.
function pickRelative(ms: number) {
  emit("apply", { kind: "relative", ms }, undefined);
  open.value = false;
}

function applyAbsolute() {
  const start = fromInput(from.value);
  const end = fromInput(to.value);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
    absoluteError.value = "Enter a start time before the end time.";
    return;
  }
  if (end - start > maxDays.value * 86_400_000) {
    absoluteError.value = `A query reads at most ${maxDays.value} days. Select a range of ${maxDays.value} days or less.`;
    return;
  }
  emit("apply", { kind: "absolute", from: start, to: end }, undefined);
  open.value = false;
}
</script>

<template>
  <UPopover v-model:open="open" :content="{ align: 'end', sideOffset: 6 }">
    <Button variant="secondary" size="sm" aria-label="Time range">
      <Icon :icon="Clock01Icon" />
      <span class="max-w-72 truncate">{{ buttonLabel }}</span>
      <Icon :icon="ChevronDownIcon" />
    </Button>
    <template #content>
      <div class="flex w-76 flex-col gap-3 p-3">
        <p class="text-[11px] font-medium uppercase tracking-wide text-(--ui-text-muted)">Time range</p>
        <Tabs v-model="mode">
          <TabsList class="w-full">
            <TabsTrigger value="relative">Relative</TabsTrigger>
            <TabsTrigger value="absolute">Absolute</TabsTrigger>
          </TabsList>
        </Tabs>
        <div v-if="mode === 'relative'" class="grid grid-cols-3 gap-1.5">
          <Button
            v-for="preset in presets"
            :key="preset.ms"
            :variant="range.kind === 'relative' && range.ms === preset.ms ? 'secondary' : 'ghost'"
            size="sm"
            class="justify-center"
            :class="range.kind === 'relative' && range.ms === preset.ms ? 'text-(--ui-text-highlighted)' : 'text-(--ui-text-muted)'"
            @click="pickRelative(preset.ms)"
          >
            {{ preset.label }}
          </Button>
        </div>
        <form v-else class="flex flex-col gap-2" @submit.prevent="applyAbsolute">
          <label class="flex flex-col gap-1 text-xs text-(--ui-text-muted)">
            From
            <Input v-model="from" type="datetime-local" size="sm" />
          </label>
          <label class="flex flex-col gap-1 text-xs text-(--ui-text-muted)">
            To
            <Input v-model="to" type="datetime-local" size="sm" />
          </label>
          <p class="text-xs text-(--ui-text-dimmed)">Times are in {{ zoneLabel() }}.</p>
          <p v-if="absoluteError" class="text-xs text-(--ui-error)">{{ absoluteError }}</p>
          <Button type="submit" variant="secondary" size="sm" class="justify-center">Apply</Button>
        </form>
        <div v-if="!hideGranularity" class="flex flex-col gap-1.5 border-t border-(--ui-border) pt-3">
          <p class="text-[11px] font-medium uppercase tracking-wide text-(--ui-text-muted)">Granularity</p>
          <USelect v-model="granularity" :items="granularityItems" size="sm" class="w-full" aria-label="Granularity" />
        </div>
        <div v-if="zoneOptions.length > 1" class="flex flex-col gap-1.5">
          <p class="text-[11px] font-medium uppercase tracking-wide text-(--ui-text-muted)">Time zone</p>
          <USelect v-model="zone" :items="zoneOptions" size="sm" class="w-full" aria-label="Time zone" />
        </div>
      </div>
    </template>
  </UPopover>
</template>
