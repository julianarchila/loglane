<script setup lang="ts">
import AgentsFrame from "~/components/ai/AgentsFrame.vue";
import AiBreakdownTable from "~/components/ai/AiBreakdownTable.vue";
import { useAgentsPage } from "~/composables/useAgentsPage";
import { aiTableQuery } from "~/utils/ai";

definePageMeta({ layout: "app", middleware: ["auth"] });
useSeoMeta({ title: "Users · Loglane" });
const page = useAgentsPage();
const { range, reloads } = page;
</script>

<template>
  <AgentsFrame title="Users" :page="page" :explore="aiTableQuery('user', range)"><AiBreakdownTable :key="reloads" by="user" :range="range" /></AgentsFrame>
</template>
