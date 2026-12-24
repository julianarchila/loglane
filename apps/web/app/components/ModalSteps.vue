<script setup lang="ts" generic="Step extends { id: string; label: string; hint: string }">
import { Icon } from "~/components/ui/icon";
import { CheckIcon } from "~/utils/icons";

// The header of a modal that is filled in one step at a time: its title, and the steps to go back and forth
// between. Done ones carry a check, the current one is filled, later ones open as the earlier complete.
defineProps<{ title: string; steps: readonly Step[]; index: number; reachable: (at: number) => boolean }>();
defineEmits<{ go: [at: number]; close: [] }>();
</script>

<template>
  <div class="flex w-full min-w-0 flex-col gap-4">
    <div class="flex items-center justify-between gap-3">
      <h2 class="min-w-0 truncate text-base font-semibold text-(--ui-text-highlighted)">{{ title }}</h2>
      <UButton color="neutral" variant="ghost" size="sm" icon="i-lucide-x" aria-label="Close" @click="$emit('close')" />
    </div>
    <ol class="grid auto-cols-fr grid-flow-col gap-2" aria-label="Steps">
      <li v-for="(item, at) in steps" :key="item.id" class="min-w-0">
        <button
          type="button"
          class="group flex w-full min-w-0 flex-col gap-2 text-left disabled:cursor-not-allowed"
          :disabled="!reachable(at)"
          :aria-current="at === index ? 'step' : undefined"
          @click="$emit('go', at)"
        >
          <span class="h-1 w-full rounded-full transition-colors" :class="at <= index ? 'bg-(--ui-primary)' : 'bg-(--ui-border-accented)'" />
          <span class="flex min-w-0 items-center gap-2">
            <span
              class="flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums"
              :class="
                at < index
                  ? 'bg-(--ui-primary) text-(--ui-bg)'
                  : at === index
                    ? 'bg-(--ui-text-highlighted) text-(--ui-bg)'
                    : 'text-(--ui-text-dimmed) shadow-hairline'
              "
            >
              <Icon v-if="at < index" :icon="CheckIcon" class="size-3" />
              <template v-else>{{ at + 1 }}</template>
            </span>
            <span class="flex min-w-0 flex-col">
              <span class="truncate text-sm" :class="at === index ? 'font-medium text-(--ui-text-highlighted)' : 'text-(--ui-text-muted) group-enabled:group-hover:text-(--ui-text)'">{{ item.label }}</span>
              <span class="hidden truncate text-xs text-(--ui-text-dimmed) sm:block">{{ item.hint }}</span>
            </span>
          </span>
        </button>
      </li>
    </ol>
  </div>
</template>
