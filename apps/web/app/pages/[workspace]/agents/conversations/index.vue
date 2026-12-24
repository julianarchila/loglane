<script setup lang="ts">
import AgentsFrame from "~/components/ai/AgentsFrame.vue";
import AiConversations from "~/components/ai/AiConversations.vue";
import { useAgentsPage } from "~/composables/useAgentsPage";
import { useAiOverview } from "~/composables/useAiOverview";
import { aiEventsQuery, failureChange } from "~/utils/ai";

// Where Agents opens: every conversation, the ones worth reading first.
definePageMeta({ layout: "app", middleware: ["auth"] });
useSeoMeta({ title: "Conversations · Loglane" });
const page = useAgentsPage();
const { range, reloads } = page;
const { overview } = useAiOverview(page);
const failures = computed(() => (overview.value ? failureChange(overview.value.totals, overview.value.previous) : null));
</script>

<template>
  <AgentsFrame title="Conversations" :page="page" :explore="aiEventsQuery(range)">
    <AiConversations :key="reloads" :range="range" :failures="failures" />
  </AgentsFrame>
</template>
