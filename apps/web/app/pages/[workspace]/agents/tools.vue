<script setup lang="ts">
import AgentsFrame from "~/components/ai/AgentsFrame.vue";
import AiBreakdownTable from "~/components/ai/AiBreakdownTable.vue";
import { useAgentsPage } from "~/composables/useAgentsPage";
import { aiTableQuery } from "~/utils/ai";

definePageMeta({ layout: "app", middleware: ["auth"] });
useSeoMeta({ title: "Tools · Loglane" });
const page = useAgentsPage();
const { range, reloads } = page;
</script>

<template>
  <AgentsFrame title="Tools" :page="page" :explore="aiTableQuery('tool', range)"><AiBreakdownTable :key="reloads" by="tool" :range="range" /></AgentsFrame>
</template>
