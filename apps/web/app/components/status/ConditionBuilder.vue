<script setup lang="ts">
import {
  CONDITION_FIELD_LABELS,
  CONDITION_FIELDS,
  CONDITION_OPERATION_LABELS,
  CONDITION_OPERATIONS,
  type ConditionField,
  type ConditionOperation,
  type ConditionParts,
  conditionTakesPath,
  conditionTakesValue,
} from "@loglane/core/endpoint-condition-builder";
import { type ConditionCombination, MAX_CONDITIONS } from "@loglane/core/endpoint-conditions";
import type { DropdownMenuItem } from "@nuxt/ui";
import { Button } from "~/components/ui/button";
import { Icon } from "~/components/ui/icon";
import { Input } from "~/components/ui/input";
import { type ConditionRow, newRow } from "~/utils/endpoint-form";
import { PlusIcon, TrashIcon } from "~/utils/icons";

// What a good answer is, one line per condition: a field, an operation and a value, joined by "and" or by "or".
const rows = defineModel<ConditionRow[]>({ required: true });
const combination = defineModel<ConditionCombination>("combination", { required: true });

const fieldItems = CONDITION_FIELDS.map((value) => ({ label: CONDITION_FIELD_LABELS[value], value }));
const combinationItems = [
  { label: "and", value: "and" as const },
  { label: "or", value: "or" as const },
];
// A saved condition may use an operation its field does not offer: it is listed for that line only.
function operationItems({ field, operation }: ConditionParts) {
  const offered = CONDITION_OPERATIONS[field];
  return (offered.includes(operation) ? offered : [...offered, operation]).map((value) => ({ label: CONDITION_OPERATION_LABELS[value], value }));
}

const change = (at: number, next: ConditionRow) => {
  rows.value = rows.value.map((row, index) => (index === at ? next : row));
};
const patch = (at: number, parts: ConditionParts, next: Partial<ConditionParts>) => change(at, { ...(rows.value[at] as ConditionRow), text: null, parts: { ...parts, ...next } });
const remove = (at: number) => {
  rows.value = rows.value.filter((_, index) => index !== at);
};

const start = (field: ConditionField): ConditionParts => ({
  field,
  path: "",
  operation: CONDITION_OPERATIONS[field][0] as ConditionOperation,
  value: field === "connected" ? "true" : "",
});
function changeField(at: number, parts: ConditionParts, field: ConditionField) {
  const fresh = start(field);
  // Going between a JSON field and its length keeps the path.
  patch(at, parts, {
    ...fresh,
    path: conditionTakesPath(field) ? parts.path : "",
    operation: CONDITION_OPERATIONS[field].includes(parts.operation) ? parts.operation : fresh.operation,
  });
}

const addItems = computed<DropdownMenuItem[]>(() => fieldItems.map(({ label, value }) => ({ label, onSelect: () => (rows.value = [...rows.value, newRow(start(value))]) })));

const PLACEHOLDERS: Record<ConditionField, string> = { status: "200", response_time: "500", body: "Welcome", json: "ok", json_length: "0", connected: "" };
function placeholder({ field, operation }: ConditionParts) {
  if (operation === "in" || operation === "not_in") return field === "status" ? "200, 204" : "ok, degraded";
  if (operation === "matches" || operation === "not_matches") return "v1.*";
  return PLACEHOLDERS[field];
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <div v-for="(row, at) in rows" :key="row.key" class="flex items-start gap-2" role="group" :aria-label="`Condition ${at + 1}`">
      <div class="flex h-8 w-20 shrink-0 sm:w-16 items-center text-sm text-(--ui-text-muted)">
        <USelect v-if="at === 1" v-model="combination" :items="combinationItems" size="sm" class="w-full" aria-label="Join the conditions with" />
        <span v-else class="px-2.5">{{ at === 0 ? "When" : combination }}</span>
      </div>
      <div class="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <template v-if="row.parts">
          <USelect :model-value="row.parts.field" :items="fieldItems" size="sm" class="w-full sm:w-44" aria-label="Field" @update:model-value="(field: ConditionField) => changeField(at, row.parts!, field)" />
          <Input
            v-if="conditionTakesPath(row.parts.field)"
            :model-value="row.parts.path"
            placeholder="data.status"
            class="h-8 w-full font-mono sm:w-40"
            aria-label="JSON field"
            spellcheck="false"
            @update:model-value="(path) => patch(at, row.parts!, { path: String(path ?? '') })"
          />
          <template v-if="row.parts.field !== 'connected' || row.parts.operation !== 'eq' || row.parts.value !== 'true'">
            <USelect
              :model-value="row.parts.operation"
              :items="operationItems(row.parts)"
              size="sm"
              class="w-full sm:w-44"
              aria-label="Operation"
              @update:model-value="(operation: ConditionOperation) => patch(at, row.parts!, { operation })"
            />
            <Input
              v-if="conditionTakesValue(row.parts.operation)"
              :model-value="row.parts.value"
              :placeholder="placeholder(row.parts)"
              class="h-8 min-w-28 flex-1 font-mono max-sm:basis-full"
              aria-label="Value"
              spellcheck="false"
              @update:model-value="(value) => patch(at, row.parts!, { value: String(value ?? '') })"
            />
          </template>
        </template>
        <!-- Written through the API, and more than the fields above can say. -->
        <Input
          v-else
          :model-value="row.text ?? ''"
          class="h-8 min-w-40 flex-1 font-mono"
          aria-label="Condition"
          spellcheck="false"
          @update:model-value="(text) => change(at, { ...row, text: String(text ?? '') })"
        />
      </div>
      <Button type="button" variant="ghost" size="icon-sm" class="mt-0.5" aria-label="Remove condition" @click="remove(at)"><Icon :icon="TrashIcon" /></Button>
    </div>
    <UDropdownMenu :items="addItems" :content="{ align: 'start' }">
      <Button type="button" variant="secondary" size="sm" class="self-start" :disabled="rows.length >= MAX_CONDITIONS"><Icon :icon="PlusIcon" />Add condition</Button>
    </UDropdownMenu>
  </div>
</template>
