<script setup lang="ts">
import TraceBody from "~/components/telemetry/results/trace/TraceBody.vue";
import { Button } from "~/components/ui/button";
import { Icon } from "~/components/ui/icon";
import { provideLinkedSpan } from "~/composables/telemetry/useLinkedSpan";
import { useTraceSpans } from "~/composables/telemetry/useTraceSpans";
import { useTraceSummary } from "~/composables/telemetry/useTraceSummary";
import { useTracePanel } from "~/composables/useTracePanel";
import { ArrowUpRightIcon, ChevronRightIcon } from "~/utils/icons";
import { traceRefPath } from "~/utils/trace-panel";
import { formatDuration } from "~/utils/telemetry/results";

// One run of a conversation as its whole trace, database and HTTP calls included. It is read once it is opened.
const props = defineProps<{ traceId: string; at: number | null; title: string; initiallyOpen: boolean; spanId: string | null }>();
const wp = useWorkspacePath();
const { onTraceLinkClick } = useTracePanel();
const open = ref(props.initiallyOpen || !!props.spanId);
watch(
  () => props.spanId,
  (span) => {
    if (span) open.value = true;
  },
);
const seen = ref(open.value);
watch(open, (now) => {
  if (now) seen.value = true;
});
provideLinkedSpan(computed(() => props.spanId));
const summary = useTraceSummary(
  computed(() => (seen.value ? props.traceId : "")),
  computed(() => props.at),
);
const spans = useTraceSpans(computed(() => summary.trace.value ?? { traceId: "", traceStartMs: 0, traceEndMs: 0 }));
const failed = computed(() => summary.failed.value || spans.failed.value);
const loading = computed(() => summary.loading.value || (!!summary.trace.value && spans.loading.value));
const reference = computed(() => ({ traceId: props.traceId, at: props.at }));
const retry = () => void (summary.trace.value ? spans.reload() : summary.reload());
</script>

<template>
  <section class="border-b border-(--ui-border)">
    <div class="flex h-11 min-w-0 items-center gap-2 pr-1.5 pl-3 sm:pr-4.5 sm:pl-6">
      <button type="button" class="flex h-full min-w-0 flex-1 items-center gap-2.5 text-left text-sm" :aria-expanded="open" @click="open = !open">
        <Icon :icon="ChevronRightIcon" class="size-3.5 shrink-0 text-(--ui-text-muted) transition-transform" :class="open && 'rotate-90'" />
        <span class="truncate font-medium text-(--ui-text-highlighted)">{{ title }}</span>
        <Timestamp v-if="at" :date="at" format="precise" class="shrink-0 text-(--ui-text-muted)" />
        <span v-if="summary.trace.value" class="shrink-0 tabular-nums text-(--ui-text-muted)">{{ summary.trace.value.spans }} spans, {{ formatDuration(summary.trace.value.traceDurationMs) }}</span>
      </button>
      <Button variant="ghost" size="sm" class="text-(--ui-text-muted)" as-child>
        <a :href="wp(traceRefPath(reference))" @click="onTraceLinkClick($event, reference)"><Icon :icon="ArrowUpRightIcon" />Open trace</a>
      </Button>
    </div>
    <div v-if="seen" v-show="open" class="border-t border-(--ui-border) [&_[data-span-panel]]:border-y-0 [&_[data-span-panel]]:border-r-0 [&_[data-span-panel]]:border-l [&_[data-trace-frame]]:border-0">
      <TraceBody :events="spans.events.value" :loading="loading" :failed="failed" :truncated="spans.truncated.value" view="timeline" @retry="retry" />
    </div>
  </section>
</template>
