<script setup lang="ts">
import JsonObject from "~/components/JsonObject.vue";
import { parseJson } from "~/utils/ai";

// What a model or a tool sent: JSON in the app's JSON viewer (search, copy, fold), anything else as plain text.
const props = withDefaults(defineProps<{ text: string; empty?: string }>(), { empty: "Empty" });
const json = computed(() => parseJson(props.text));
</script>

<template>
  <JsonObject v-if="json" :data="json" literal />
  <pre v-else class="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-xl border border-(--ui-border) bg-(--ui-bg-muted) p-4 font-mono text-xs leading-5 text-(--ui-text)">{{ text || empty }}</pre>
</template>
