<script setup lang="ts">
import AgentsFrame from "~/components/ai/AgentsFrame.vue";
import AiBreakdownTable from "~/components/ai/AiBreakdownTable.vue";
import AiMetricChart from "~/components/ai/AiMetricChart.vue";
import { useAgentsPage } from "~/composables/useAgentsPage";
import { useAiOverview } from "~/composables/useAiOverview";
import { aiStats, aiTableQuery } from "~/utils/ai";

definePageMeta({ layout: "app", middleware: ["auth"] });
useSeoMeta({ title: "Models · Loglane" });
const page = useAgentsPage();
const { range, reloads } = page;
const { overview, loading } = useAiOverview(page);
const stats = computed(() => (overview.value ? aiStats(overview.value.totals, overview.value.previous) : []));
</script>

<template>
  <AgentsFrame title="Models" :page="page" :explore="aiTableQuery('model', range)">
    <template v-if="loading || overview?.series.length">
      <PanelGrid :cols="2" grid-class="grid-cols-1 md:grid-cols-2">
        <template v-if="overview">
          <div v-for="stat in stats" :key="stat.key" class="min-w-0 px-3 py-5 sm:px-6">
            <p class="text-sm text-(--ui-text-muted)">{{ stat.label }}</p>
            <p class="mt-1.5 text-3xl font-semibold tabular-nums text-(--ui-text-highlighted)">{{ stat.value }}</p>
            <p class="mt-1.5 text-sm text-(--ui-text-muted)">{{ [stat.detail, stat.change].filter(Boolean).join(". ") }}</p>
          </div>
        </template>
        <template v-else>
          <div v-for="n in 2" :key="n" class="px-3 py-5 sm:px-6"><USkeleton class="h-20 w-full" /></div>
        </template>
      </PanelGrid>
      <AiMetricChart :series="overview?.series ?? null" :range="range" class="border-b border-(--ui-border)" />
    </template>
    <AiBreakdownTable :key="reloads" by="model" :range="range" />
  </AgentsFrame>
</template>
