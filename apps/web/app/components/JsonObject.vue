<script lang="ts" setup>
import { Button } from "~/components/ui/button";
import * as flat from "flat";
import { CopyIcon, Search01Icon, XIcon } from "~/utils/icons";
import { Icon } from "~/components/ui/icon";
import VueJsonPretty from "vue-json-pretty";
import JsonRowMenu from "~/components/JsonRowMenu.vue";
import { useEventFieldActions } from "~/composables/useEventFieldActions";
import { fieldRow } from "~/utils/telemetry/field-actions";

interface Props {
  data: Record<string, any>;
  /** Keys are shown as they are: a dot in one is part of its name, and values are not fields of an event to filter by. */
  literal?: boolean;
}

const props = defineProps<Props>();
// On the Explorer page each value gets a menu that filters, groups or charts by it.
const eventActions = useEventFieldActions();
const fieldActions = computed(() => (props.literal ? null : eventActions));
// What joins the keys of a path while searching. Never part of a literal key.
const delimiter = computed(() => (props.literal ? "\u0000" : "."));
const source = ref("");
const { copy } = useClipboard({ source });
const toast = useToast();

const searchQuery = ref("");
const flattened = ref({} as Record<string, any> | string);
const originalData = ref({} as Record<string, any>);

function init() {
  originalData.value = props.literal ? props.data : flat.unflatten<Props["data"], Record<string, unknown>>(props.data);
  flattened.value = originalData.value;
}

const filteredData = computed(() => {
  if (!searchQuery.value.trim()) {
    return originalData.value;
  }

  const query = searchQuery.value.toLowerCase();
  const flatData = flat.flatten(originalData.value, { delimiter: delimiter.value }) as Record<string, any>;
  const filtered: Record<string, any> = {};

  for (const [key, value] of Object.entries(flatData)) {
    const keyMatch = key.replaceAll("\u0000", ".").toLowerCase().includes(query);
    const valueMatch = String(value).toLowerCase().includes(query);

    if (keyMatch || valueMatch) {
      filtered[key] = value;
    }
  }

  return flat.unflatten<Record<string, unknown>, Record<string, unknown>>(filtered, { delimiter: delimiter.value });
});

watch(filteredData, (newData) => {
  flattened.value = newData;
});

const json = computed(() => {
  return JSON.stringify(flattened.value, null, 2);
});

function copyJSON() {
  copyToClipboard(json.value);
}

function copyToClipboard(s: string) {
  copy(s);
  toast.add({ title: "Copied to clipboard" });
}

function cleanPath(path: string): string {
  // The replace all are to sanitize paths such as a.b["key-with-special char"]
  return path
    .replaceAll('["', ".")
    .replaceAll('"]', "")
    .replace(/^\.+|\.+$/g, "");
}

watch(
  () => props.data,
  () => {
    init();
  },
  { deep: true },
);

onMounted(() => {
  init();
  setTimeout(() => {
    const elts = document.querySelectorAll(".vjs-menu");
    elts.forEach((node) => {
      (node as any).style.display = "none";
    });
  }, 500);
});
</script>

<template>

  <div class="bg-(--ui-bg-muted) rounded-xl border border-(--ui-border) json-container">
    <div class="bg-(--ui-bg)/75 p-4 rounded-xl">
      <div class="flex items-center gap-2 justify-between">
        <UInput
          v-model="searchQuery"
          placeholder="Search keys or values..."
          :icon="Search01Icon"
          size="sm"
          class="max-w-xs"
        >
          <template #trailing>
            <Button v-if="searchQuery" variant="ghost" size="icon-xs" aria-label="Clear search" @click="searchQuery = ''"><Icon :icon="XIcon" /></Button>
            <div v-else></div>
          </template>
        </UInput>
        <div class="flex items-center gap-1">
          <slot name="actions" />
          <Button variant="ghost" size="sm" class="text-(--ui-text-muted) hover:text-(--ui-text)" @click="copyJSON"><Icon :icon="CopyIcon" />Copy to clipboard</Button>
        </div>
      </div>
      <VueJsonPretty :data="flattened" :showLength="true" :showLine="true" :showDoubleQuotes="false" class="mt-1">
        <template v-if="fieldActions" #renderNodeValue="{ node, defaultValue }">
          {{ defaultValue }}<JsonRowMenu v-if="fieldRow(node.path, node.content)" :row="fieldRow(node.path, node.content)!" :actions="fieldActions" />
        </template>
      </VueJsonPretty>
    </div>
  </div>
</template>


<style scoped>
.json-container {
  padding: 0;
}

.json-container :deep(.vjs-tree-node) {
  font-family: "DM Mono", monospace;
  padding: 0px 5px 0px 0px;
  border-radius: 4px;
  width: 100%;
  color: var(--ui-text);
  font-size: 12px;
}

.json-container :deep(.vjs-tree-node) .vjs-indent-unit.has-line {
  border-color: #47484d !important;
}

.json-container :deep(.vjs-tree-node).is-highlight {
  background: none;
}

.json-container :deep(.vjs-tree-node):hover {
  background: var(--ui-bg-muted);
}

.json-container :deep(.vjs-tree-node):hover .json-row-menu {
  opacity: 1;
}


.json-container :deep(.vjs-tree-node) .vjs-tree-node-actions {
  background: none;
}

.json-container :deep(.vjs-tree-node) .vjs-key {
  margin-right: 15px;
  color: var(--ui-text);
}

.json-container :deep(.vjs-tree-node) .vjs-tree-brackets,
.json-container :deep(.vjs-tree-node) .vjs-key,
.json-container :deep(.vjs-tree-node) .vjs-value {
  padding: 2px 4px;
  display: inline-block;
}

.json-container :deep(.vjs-tree-node) .vjs-key,
.json-container :deep(.vjs-tree-node) .vjs-value {
  border-radius: 4px;
}


.json-container :deep(.vjs-tree-node) .vjs-value-string {
  color: var(--ui-primary);
}


.json-container :deep(.vjs-tree-node) .vjs-value-boolean {
  color: var(--ui-secondary);
}


.json-container :deep(.vjs-tree-node) .vjs-value-number {
  color: var(--ui-warning);
}


.json-container :deep(.vjs-tree-node) .vjs-value-null {
  color: var(--ui-error);
}
</style>
