<script setup lang="ts">
import AiAlertHost from "~/components/ai/AiAlertHost.vue";
import TimeframePicker from "~/components/telemetry/TimeframePicker.vue";
import { Button } from "~/components/ui/button";
import { Icon } from "~/components/ui/icon";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { provideChartZoom } from "~/composables/useChartZoom";
import { useNewAlert } from "~/composables/useNewAlert";
import type { AgentsPage } from "~/composables/useAgentsPage";
import { AI_ALERT_TEMPLATES } from "~/utils/ai";
import { BellIcon, ChartLineIcon, CpuIcon, MessageSquareTextIcon, RefreshIcon, BotIcon, StarIcon, UsersIcon, WrenchIcon } from "~/utils/icons";
import { exploreLink } from "~/utils/services-types";
import { encodeExplorerQuery, type ExplorerQuery } from "~/utils/telemetry/query";
import { pathInWorkspace } from "~/utils/workspaces";

// The frame of a page of the Agents section: its title and time range, the same data in the Explorer (`explore`), new alerts, and the way to the section's other pages.
const props = defineProps<{ title: string; page: AgentsPage; explore?: ExplorerQuery }>();
const { createAlert } = useNewAlert();
// A span dragged on a chart becomes the page's range.
provideChartZoom((from, to) => props.page.applyRange({ kind: "absolute", from, to }));
const route = useRoute();
const wp = useWorkspacePath();
const here = computed(() => pathInWorkspace(route.path).replace(/\/$/, ""));
const range = computed(() => props.page.range.value);
const maxDays = computed(() => props.page.maxDays.value);

const PAGES = [
  { label: "Conversations", icon: MessageSquareTextIcon, path: "/agents/conversations" },
  { label: "Agents", icon: BotIcon, path: "/agents/agents" },
  { label: "Models", icon: CpuIcon, path: "/agents/models" },
  { label: "Tools", icon: WrenchIcon, path: "/agents/tools" },
  { label: "Users", icon: UsersIcon, path: "/agents/users" },
  { label: "Scores", icon: StarIcon, path: "/agents/scores" },
];
const alertItems = [
  AI_ALERT_TEMPLATES.map(({ label, description, draft }) => ({
    label,
    description,
    onSelect: () => createAlert(draft()),
  })),
];
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
    <PageHeader :title="title">
      <template #actions>
        <TimeframePicker :range="range" :max-days="maxDays" @apply="page.applyRange" />
        <UTooltip text="Refresh">
          <Button variant="ghost" size="icon-sm" aria-label="Refresh" @click="page.refresh"><Icon :icon="RefreshIcon" /></Button>
        </UTooltip>
        <Button v-if="explore" variant="secondary" size="sm" :to="wp(exploreLink(explore, encodeExplorerQuery))"><Icon :icon="ChartLineIcon" />Explore</Button>
        <UDropdownMenu :items="alertItems" :content="{ align: 'end' }">
          <Button variant="secondary" size="sm"><Icon :icon="BellIcon" />Create alert</Button>
        </UDropdownMenu>
      </template>
    </PageHeader>
    <div class="tabs-scroll shrink-0 border-b border-(--ui-border) px-3 py-2 sm:px-6">
      <Tabs :model-value="here" @update:model-value="(path) => navigateTo(wp(String(path)))">
        <TabsList aria-label="Agents">
          <TabsTrigger v-for="item in PAGES" :key="item.path" :value="item.path"><Icon :icon="item.icon" />{{ item.label }}</TabsTrigger>
        </TabsList>
      </Tabs>
    </div>
    <slot />
    <AiAlertHost />
  </div>
</template>
