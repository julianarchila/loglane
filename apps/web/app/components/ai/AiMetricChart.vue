<script setup lang="ts">
import TimeSeriesChart from "~/components/charts/TimeSeriesChart.vue";
import { Button } from "~/components/ui/button";
import { Icon } from "~/components/ui/icon";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { useMarkers } from "~/composables/useMarkers";
import { useNewAlert } from "~/composables/useNewAlert";
import { AI_METRICS, type AiMetric, type AiSeries, aiChart, aiMetricQuery, metricAlert } from "~/utils/ai";
import { BellIcon, ChartLineIcon } from "~/utils/icons";
import { exploreLink } from "~/utils/services-types";
import { encodeExplorerQuery, resolveTimeframe, type TimeRange } from "~/utils/telemetry/query";

// One number of the model calls over time, with the deploys and other markers of the range: a line per model. A click on it finds the trace or the events behind a point, as on any chart with a query.
const props = defineProps<{ series: AiSeries[] | null; range: TimeRange }>();
const wp = useWorkspacePath();
const { createAlert } = useNewAlert();
const metric = ref<AiMetric>("cost");
const chart = computed(() => {
  const { value, title, yLabel } = AI_METRICS[metric.value];
  return { title, yLabel, data: aiChart(props.series ?? [], title, value) };
});
const query = computed(() => aiMetricQuery(metric.value, props.range, "$ai.model"));
const { markers } = useMarkers(() => resolveTimeframe(props.range, Date.now()));
function alert() {
  const draft = metricAlert(metric.value);
  if (draft) createAlert(draft);
}
</script>

<template>
  <Panel>
    <template #header>
      <Tabs v-model="metric">
        <TabsList><TabsTrigger v-for="(item, key) in AI_METRICS" :key="key" :value="key">{{ item.title }}</TabsTrigger></TabsList>
      </Tabs>
    </template>
    <template #actions>
      <Button variant="ghost" size="sm" :to="wp(exploreLink(query, encodeExplorerQuery))"><Icon :icon="ChartLineIcon" />Explore</Button>
      <Button variant="ghost" size="sm" @click="alert"><Icon :icon="BellIcon" />Alert</Button>
    </template>
    <TimeSeriesChart v-if="series" bare :share-title="chart.title" :share-query="query" :data="chart.data" :y-label="chart.yLabel" :markers="markers" :height="240" />
    <USkeleton v-else class="h-[280px] w-full" />
  </Panel>
</template>
