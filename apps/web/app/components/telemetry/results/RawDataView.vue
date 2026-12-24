<script setup lang="ts">
import { zoneLabel } from "~/utils/timezone";
import type { TableColumn, TableRow } from "@nuxt/ui";
import { Button } from "~/components/ui/button";
import { Icon } from "~/components/ui/icon";
import { ChevronDownIcon, ChevronRightIcon, TextAlignLeftIcon } from "~/utils/icons";
import OpenConversation from "~/components/ai/OpenConversation.vue";
import EventSummary from "./EventSummary.vue";
import JsonObject from "~/components/JsonObject.vue";
import StackedBar from "~/components/charts/StackedBar.vue";
import { useMarkers } from "~/composables/useMarkers";
import { useFrozenTraces, useReadOnly } from "~/composables/useReadOnly";
import { useTracePanel } from "~/composables/useTracePanel";
import { eventTraceRef, traceRefPath } from "~/utils/trace-panel";
import { LIST_TABLE_UI } from "~/utils/table-rows";
import { sortHeader, type SortingState } from "~/utils/table-sort";
import type { ExplorerQuery } from "~/utils/telemetry/query";
import { countSeries, eventDocument, eventSummary, formatRows, type TelemetryEvent, type TelemetrySeriesPoint } from "~/utils/telemetry/results";
const wp = useWorkspacePath();

// `query` is the query that found these events: the histogram's Share menu links back to it.
const props = defineProps<{
  query?: ExplorerQuery;
  events: TelemetryEvent[];
  series: TelemetrySeriesPoint[];
  total: number;
  spanMs: number;
  hasMore: boolean;
  loadingMore: boolean;
  // A dashboard's list widget: no histogram and no paging.
  bare?: boolean;
}>();
defineEmits<{ loadMore: [] }>();

const expanded = ref<Record<string, boolean>>({});
const sorting = ref<SortingState>([]);
// A snapshot page: no links into the app (an issue, a trace) and no more pages to load.
const readOnly = useReadOnly();
// A snapshot opens the traces it froze in its own panel.
const frozen = useFrozenTraces();
const { onTraceLinkClick } = useTracePanel();
const histogram = computed(() => countSeries(props.series, props.spanMs));
// Each bar's bucket, so a drag across the histogram zooms to the buckets it covers.
const histogramTimes = computed(() => props.series.map((point) => new Date(point.time).getTime()));
const histogramBucketMs = computed(() => {
  const [first, second] = histogramTimes.value;
  return first !== undefined && second !== undefined ? second - first : props.spanMs;
});

// The markers of the span the histogram covers, drawn over its bars.
const { markers } = useMarkers(() => {
  if (props.bare) return null;
  const times = histogramTimes.value;
  const first = times[0];
  const last = times.at(-1);
  return first !== undefined && last !== undefined ? { from: first, to: last + histogramBucketMs.value } : null;
});

const columns: TableColumn<TelemetryEvent>[] = [
  { id: "expand", header: "", meta: { class: { th: "w-8 pr-0", td: "w-8 pr-0" } } },
  {
    id: "timestamp",
    header: sortHeader(() => `Timestamp (${zoneLabel()})`),
    accessorFn: (event) => event.timestamp,
    sortUndefined: "last",
    meta: { class: { th: "w-48 whitespace-nowrap", td: "w-48" } },
  },
  { id: "summary", header: sortHeader("Summary"), accessorFn: (event) => eventSummary(event).text || undefined, sortUndefined: "last", meta: { class: { td: "max-w-0 w-full" } } },
];

function toggle(_event: Event, row: TableRow<TelemetryEvent>) {
  row.toggleExpanded();
}
</script>

<template>
  <div class="flex flex-col">
    <div v-if="!bare" class="px-3 py-4 sm:px-6">
      <StackedBar
        title="Count"
        y-axis-label="Events"
        :series="histogram"
        :times="histogramTimes"
        :bucket-ms="histogramBucketMs"
        :markers="markers"
        :height="200"
        :expandable="false"
        bare
        :share-query="query"
        share-title="Events over time"
      />
    </div>
    <div class="flex flex-col">
      <UTable
        v-model:expanded="expanded"
        v-model:sorting="sorting"
        :data="events"
        :columns="columns"
        :get-row-id="(event: TelemetryEvent) => event.$metadata.id"
        :ui="{ ...LIST_TABLE_UI, td: `${LIST_TABLE_UI.td} py-2.5` }"
        @select="toggle"
      >
        <template #expand-cell="{ row }">
          <Icon :icon="row.getIsExpanded() ? ChevronDownIcon : ChevronRightIcon" class="size-4 text-(--ui-text-muted)" />
        </template>
        <template #timestamp-cell="{ row }">
          <Timestamp :date="row.original.timestamp" class="font-mono text-(--ui-text-muted)" />
        </template>
        <template #summary-cell="{ row }">
          <EventSummary :event="row.original" />
        </template>
        <template #expanded="{ row }">
          <div class="px-3">
            <!-- An error grouped into an issue (packages/receptors/processor/issues.ts) links to it. -->
            <NuxtLink v-if="!readOnly && row.original.$metadata.issueId" :to="wp(`/issues/${row.original.$metadata.issueId}`)" class="mb-2 inline-flex text-xs text-(--ui-text-muted) hover:text-(--ui-text-highlighted)">View issue</NuxtLink>
            <JsonObject :data="eventDocument(row.original)">
              <!-- An event in a trace opens it in the app's trace panel, on the event's span (cmd or ctrl click: its page in a new tab). -->
              <template v-if="!readOnly && eventTraceRef(row.original)" #actions>
                <OpenConversation :events="[row.original]" />
                <Button variant="ghost" size="sm" class="text-(--ui-text-muted) hover:text-(--ui-text)" as-child>
                  <a :href="wp(traceRefPath(eventTraceRef(row.original)!))" @click="onTraceLinkClick($event, eventTraceRef(row.original)!)"><Icon :icon="TextAlignLeftIcon" />View trace</a>
                </Button>
              </template>
              <template v-else-if="readOnly && frozen && eventTraceRef(row.original) && frozen.can(eventTraceRef(row.original)!.traceId)" #actions>
                <Button variant="ghost" size="sm" class="text-(--ui-text-muted) hover:text-(--ui-text)" @click="frozen?.open(eventTraceRef(row.original)!.traceId)"><Icon :icon="TextAlignLeftIcon" />View trace</Button>
              </template>
            </JsonObject>
          </div>
        </template>
      </UTable>
      <div v-if="!bare" class="flex min-h-12 items-center justify-between gap-3 px-3 py-2 text-xs text-(--ui-text-muted) sm:px-6">
        <span>Showing <span class="font-mono tabular-nums">{{ formatRows(events.length) }}</span> of <span class="font-mono tabular-nums">{{ formatRows(total) }}</span> events</span>
        <Button v-if="hasMore && !readOnly" variant="secondary" size="sm" :loading="loadingMore" @click="$emit('loadMore')">Load more</Button>
      </div>
    </div>
  </div>
</template>
