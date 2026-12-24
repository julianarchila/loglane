<script setup lang="ts">
import AiContent from "~/components/ai/AiContent.vue";
import AiToolDetails from "~/components/ai/AiToolDetails.vue";
import ToolLogo from "~/components/ai/ToolLogo.vue";
import { Icon } from "~/components/ui/icon";
import { argumentsText, parseJson, type PartView, type ToolCallView } from "~/utils/ai";
import { AlertCircleIcon, BrainIcon, ChevronRightIcon, WrenchIcon } from "~/utils/icons";
import { formatMs } from "~/utils/services-types";

// What one message holds: its text as sent, and its reasoning, tool calls and results folded away. All of it was written
// by a model or a person outside Loglane, so it is only ever drawn as text.
defineProps<{ parts: PartView[] }>();
const LONG = 4_000;
const opened = ref(new Set<number>());
const isLong = (text: string) => text.length > LONG;
const toggle = (index: number) => {
  const next = new Set(opened.value);
  if (!next.delete(index)) next.add(index);
  opened.value = next;
};
</script>

<template>
  <div class="flex min-w-0 flex-col gap-3">
    <template v-for="(part, index) in parts" :key="index">
      <!-- A reply can be JSON itself: a structured output. -->
      <AiContent v-if="part.type === 'text' && parseJson(part.text)" :text="part.text" />
      <div v-else-if="part.type === 'text'" class="min-w-0">
        <p class="whitespace-pre-wrap break-words text-sm leading-6 text-(--ui-text)">{{ isLong(part.text) && !opened.has(index) ? `${part.text.slice(0, LONG)}…` : part.text }}</p>
        <button v-if="isLong(part.text)" type="button" class="mt-1 text-xs text-(--ui-text-muted) underline-offset-2 hover:underline" @click="toggle(index)">
          {{ opened.has(index) ? "Show less" : `Show all ${part.text.length.toLocaleString("en-US")} characters` }}
        </button>
      </div>
      <details v-else-if="part.type === 'reasoning'" class="group">
        <summary class="flex cursor-default list-none items-center gap-1.5 text-xs text-(--ui-text-muted) hover:text-(--ui-text)">
          <Icon :icon="ChevronRightIcon" class="size-3.5 transition-transform group-open:rotate-90" /><Icon :icon="BrainIcon" class="size-3.5" />Reasoning
        </summary>
        <p class="mt-2 border-l border-(--ui-border) pl-3 text-sm leading-6 whitespace-pre-wrap break-words text-(--ui-text-muted)">{{ part.text }}</p>
      </details>
      <div v-else-if="part.type === 'tool_call'" class="min-w-0 overflow-hidden rounded-lg border border-(--ui-border)">
        <button type="button" class="flex h-9 w-full min-w-0 items-center gap-2.5 px-3 text-left text-sm hover:bg-(--ui-bg-hover)" :aria-expanded="opened.has(index)" @click="toggle(index)">
          <ToolLogo :tool="part.name" class="size-3.5 shrink-0" />
          <span class="shrink-0 font-medium text-(--ui-text-highlighted)">{{ part.name }}</span>
          <span class="min-w-0 flex-1 truncate text-(--ui-text-muted)">{{ opened.has(index) ? "" : argumentsText(part.arguments) }}</span>
          <span v-if="part.span?.error" class="flex shrink-0 items-center gap-1.5 text-(--ui-text)"><Icon :icon="AlertCircleIcon" class="size-4 text-(--ui-error)" />Failed</span>
          <span v-if="part.span" class="shrink-0 tabular-nums text-(--ui-text-muted)">{{ formatMs(part.span.durationMs) }}</span>
          <Icon :icon="ChevronRightIcon" class="size-4 shrink-0 text-(--ui-text-dimmed) transition-transform" :class="opened.has(index) && 'rotate-90'" />
        </button>
        <!-- Drawn once opened: a long run holds many of them. -->
        <div v-if="opened.has(index)" class="border-t border-(--ui-border) p-3"><AiToolDetails :call="part" /></div>
      </div>
      <div v-else-if="part.type === 'tool_result'" class="min-w-0">
        <button type="button" class="flex items-center gap-2 text-sm text-(--ui-text-muted) hover:text-(--ui-text)" :aria-expanded="opened.has(index)" @click="toggle(index)">
          <Icon :icon="ChevronRightIcon" class="size-4 transition-transform" :class="opened.has(index) && 'rotate-90'" /><Icon :icon="WrenchIcon" class="size-4" />Result<span v-if="part.name">{{ part.name }}</span>
        </button>
        <AiContent v-if="opened.has(index)" class="mt-3" :text="part.result" />
      </div>
      <p v-else class="text-xs text-(--ui-text-muted) italic">{{ part.label }}</p>
    </template>
  </div>
</template>
