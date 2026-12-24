<script setup lang="ts">
import AgentsFrame from "~/components/ai/AgentsFrame.vue";
import AiBreakdownTable from "~/components/ai/AiBreakdownTable.vue";
import { useAgentsPage } from "~/composables/useAgentsPage";
import { aiTableQuery } from "~/utils/ai";

definePageMeta({ layout: "app", middleware: ["auth"] });
useSeoMeta({ title: "Agents · Loglane" });
const page = useAgentsPage();
const { range, reloads } = page;
</script>

<template>
  <AgentsFrame title="Agents" :page="page" :explore="aiTableQuery('agent', range)"><AiBreakdownTable :key="reloads" by="agent" :range="range" /></AgentsFrame>
</template>
