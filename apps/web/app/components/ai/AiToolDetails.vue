<script setup lang="ts">
import AiContent from "~/components/ai/AiContent.vue";
import type { ToolCallView } from "~/utils/ai";

// One tool run in full: why it failed, what it was given and what it answered.
defineProps<{ call: ToolCallView }>();
</script>

<template>
  <div class="flex flex-col gap-4">
    <section v-if="call.span?.error"><h4 class="mb-1.5 text-xs text-(--ui-text-muted)">Error</h4><AiContent :text="call.span.error" /></section>
    <section><h4 class="mb-1.5 text-xs text-(--ui-text-muted)">Arguments</h4><AiContent :text="call.arguments" empty="None" /></section>
    <section v-if="call.output !== undefined"><h4 class="mb-1.5 text-xs text-(--ui-text-muted)">Result</h4><AiContent :text="call.output" /></section>
  </div>
</template>
