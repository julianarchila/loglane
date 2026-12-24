<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
import { IconGlyph } from "~/components/ui/icon";
import { CopyIcon, EllipsisIcon, FilterIcon, FilterXIcon } from "~/utils/icons";
import { excludeListFilterValue, formatListFilter } from "~/utils/list-filters";

// The menu of a value in a list's row, as the Explorer's tables have: show only the rows with it, leave them out,
// or copy it. It shows on the row's hover (the row carries `group/row`) and never opens the row itself.
const props = defineProps<{ value: string; label: string /** The filter on this column, as it stands. */; filter?: string }>();
const emit = defineEmits<{ update: [raw: string] }>();
const open = ref(false);
const toast = useToast();
const { copy } = useClipboard();
async function copyLabel() {
  await copy(props.label);
  toast.add({ title: "Copied" });
}
const items = computed<DropdownMenuItem[][]>(() => [
  [
    { label: `Only ${props.label}`, icon: FilterIcon, onSelect: () => emit("update", formatListFilter({ values: [props.value], negated: false })) },
    { label: `Exclude ${props.label}`, icon: FilterXIcon, onSelect: () => emit("update", excludeListFilterValue(props.filter, props.value)) },
  ],
  [{ label: "Copy", icon: CopyIcon, onSelect: () => void copyLabel() }],
]);
</script>

<template>
  <UDropdownMenu v-model:open="open" :items="items" :content="{ align: 'start', side: 'bottom', sideOffset: 4 }" :ui="{ content: 'min-w-44 max-w-80', itemLabel: 'truncate' }">
    <button
      type="button"
      class="inline-flex size-5 shrink-0 items-center justify-center rounded text-(--ui-text-muted) opacity-0 group-hover/row:opacity-100 hover:bg-(--ui-bg-accented) hover:text-(--ui-text) focus-visible:opacity-100 pointer-coarse:opacity-100"
      :class="open && 'bg-(--ui-bg-accented) opacity-100'"
      :aria-label="`Filter by ${label}`"
      @click.stop
    >
      <IconGlyph :icon="EllipsisIcon" class="size-3.5" />
    </button>
  </UDropdownMenu>
</template>
