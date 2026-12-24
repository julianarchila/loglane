<script setup lang="ts">
import type { TableColumn } from "@nuxt/ui";
import { Button } from "~/components/ui/button";
import { LIST_TABLE_UI, TABLE_GUTTER } from "~/utils/table-rows";
import { formatDuration } from "~/utils/telemetry/results";
import { isNumericColumn, sqlCell, type SqlResult } from "~/utils/telemetry/sql";

// The rows of a SQL query, in the order the query gave them. A result can hold 10,000 rows, so they are drawn a
// page at a time.
const props = defineProps<{ result: SqlResult }>();

const PAGE = 200;
const shown = ref(PAGE);
watch(
  () => props.result,
  () => (shown.value = PAGE),
);

type Row = Record<string, unknown>;
const rows = computed(() => props.result.rows.slice(0, shown.value));
// By position: a column's name can be anything, "count(*)" or "a.b", which the table would read as a path.
const columns = computed<TableColumn<Row>[]>(() =>
  props.result.columns.map((column, index) => {
    const align = isNumericColumn(column) ? "text-right" : "";
    return { id: `c${index}`, header: column.name, accessorFn: (row) => row[column.name], meta: { class: { th: `${align} font-mono`, td: align } } };
  }),
);
const count = (value: number, noun: string) => `${value.toLocaleString("en-US")} ${noun}${value === 1 ? "" : "s"}`;
</script>

<template>
  <div>
    <p class="py-2 text-xs text-(--ui-text-muted)" :class="TABLE_GUTTER.band" role="status">
      {{ count(result.rowCount, "row") }} in {{ formatDuration(result.statistics.elapsed) }}.
      <template v-if="result.limitReached">The limit of {{ result.limit.toLocaleString("en-US") }} was reached, so there may be more.</template>
    </p>
    <UTable v-if="result.rows.length" :data="rows" :columns="columns" :ui="LIST_TABLE_UI">
      <template v-for="(_, index) in result.columns" :key="index" #[`c${index}-cell`]="{ getValue }">
        <span v-if="sqlCell(getValue()) === null" class="font-mono text-(--ui-text-dimmed)">NULL</span>
        <span v-else class="block max-w-xl truncate font-mono tabular-nums" :title="sqlCell(getValue()) ?? undefined">{{ sqlCell(getValue()) }}</span>
      </template>
    </UTable>
    <div v-else class="flex min-h-60 flex-col items-center justify-center gap-1 px-6 text-center">
      <p class="text-sm font-medium text-(--ui-text-highlighted)">The query returned no rows</p>
      <p class="text-sm text-(--ui-text-muted)">Select a longer time range, or loosen its conditions. New events take a few minutes to show up in SQL.</p>
    </div>
    <div v-if="shown < result.rows.length" class="flex justify-center py-3">
      <Button variant="secondary" size="sm" @click="shown += PAGE">Show {{ Math.min(PAGE, result.rows.length - shown) }} more</Button>
    </div>
  </div>
</template>
