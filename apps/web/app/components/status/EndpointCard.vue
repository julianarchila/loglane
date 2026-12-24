<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
import CheckBars from "~/components/status/CheckBars.vue";
import StatusText from "~/components/StatusText.vue";
import HighlightedText from "~/components/tables/HighlightedText.vue";
import { Button } from "~/components/ui/button";
import { IconGlyph } from "~/components/ui/icon";
import { type Endpoint, ENDPOINT_STATUS_META, endpointState, formatUptime } from "~/utils/alerts-types";
import { ROW_ACTIONS_BUTTON, ROW_ACTIONS_ICON } from "~/utils/table-rows";
import { relativeTime } from "~/utils/time";

// One endpoint on the Status page. The whole card opens it.
const props = defineProps<{ endpoint: Endpoint; now: number; query: string; items: DropdownMenuItem[][] }>();
defineEmits<{ open: [] }>();

const host = computed(() => {
  try {
    return new URL(props.endpoint.url).host;
  } catch {
    return props.endpoint.url;
  }
});
const average = computed(() => {
  const answered = props.endpoint.results.filter((result) => result.status > 0);
  return answered.length ? Math.round(answered.reduce((sum, result) => sum + result.responseTimeMs, 0) / answered.length) : null;
});
</script>

<template>
  <article
    class="group relative flex min-w-0 flex-col gap-3 rounded-lg border border-(--ui-border) bg-(--ui-bg) px-4 py-3 transition-colors hover:border-(--ui-border-accented)"
    :class="!endpoint.enabled && 'opacity-60'"
  >
    <header class="flex min-w-0 items-center gap-2">
      <h3 class="min-w-0 truncate text-sm font-medium text-(--ui-text-highlighted)">
        <button type="button" class="max-w-full truncate outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:outline-2" @click="$emit('open')"><HighlightedText :text="endpoint.name" :query="query" /></button>
      </h3>
      <span class="min-w-0 flex-1 truncate text-xs text-(--ui-text-dimmed)">{{ host }}</span>
      <!-- Shown on hover or focus where there is a mouse, always on a touch screen. -->
      <div class="relative z-10 shrink-0 transition-opacity pointer-fine:opacity-0 group-hover:opacity-100 focus-within:opacity-100 has-data-[state=open]:opacity-100">
        <UDropdownMenu :items="items" :content="{ align: 'end' }">
          <Button v-bind="ROW_ACTIONS_BUTTON" size="icon-sm" :aria-label="`Actions for ${endpoint.name}`"><IconGlyph :icon="ROW_ACTIONS_ICON" /></Button>
        </UDropdownMenu>
      </div>
      <StatusText :meta="ENDPOINT_STATUS_META[endpointState(endpoint)]" class="relative z-10 shrink-0" />
    </header>
    <CheckBars :results="endpoint.results" class="relative z-10 cursor-pointer" @click="$emit('open')" />
    <p class="flex flex-wrap items-baseline gap-x-5 gap-y-1 text-xs text-(--ui-text-dimmed)">
      <span><span class="font-mono text-(--ui-text) tabular-nums">{{ formatUptime(endpoint.uptime.day) }}</span> 24 h uptime</span>
      <span v-if="average !== null"><span class="font-mono text-(--ui-text) tabular-nums">{{ average }} ms</span> average</span>
      <span class="ml-auto">{{ endpoint.lastCheckedAt ? relativeTime(endpoint.lastCheckedAt, now) : "No checks yet" }}</span>
    </p>
  </article>
</template>
