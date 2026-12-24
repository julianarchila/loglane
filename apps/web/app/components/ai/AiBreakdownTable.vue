<script setup lang="ts">
import type { TableColumn } from "@nuxt/ui";
import AiBreakdownSlideover from "~/components/ai/AiBreakdownSlideover.vue";
import ModelLogo from "~/components/ai/ModelLogo.vue";
import ToolLogo from "~/components/ai/ToolLogo.vue";
import HighlightedText from "~/components/tables/HighlightedText.vue";
import ListEmptyState from "~/components/tables/ListEmptyState.vue";
import ListHeader from "~/components/tables/ListHeader.vue";
import TablePagination from "~/components/tables/TablePagination.vue";
import TableToolbar from "~/components/tables/TableToolbar.vue";
import { Button } from "~/components/ui/button";
import { NuxtLink } from "#components";
import { IconGlyph } from "~/components/ui/icon";
import { useNewAlert } from "~/composables/useNewAlert";
import { useAiApi } from "~/composables/api/ai";
import { useListQuery } from "~/composables/useListQuery";
import { useListEmpty } from "~/composables/useListEmpty";
import { useRecordList } from "~/composables/useRecordList";
import { type AiBreakdown, type AiBreakdownRow, aiRowQuery, costText, rowAlert } from "~/utils/ai";
import { getApiError } from "~/utils/api-types";
import { BellIcon, ChartLineIcon, CpuIcon, BotIcon, UsersIcon, WrenchIcon } from "~/utils/icons";
import { formatMs, formatPercent } from "~/utils/services-types";
import { LIST_TABLE_UI, TABLE_GUTTER } from "~/utils/table-rows";
import { listSorting, sortHeader } from "~/utils/table-sort";
import { encodeExplorerQuery, type TimeRange } from "~/utils/telemetry/query";

// Every model, tool, user or agent of the window. A row opens beside the table, with the conversations that used it;
// its button opens the calls themselves in the Explorer.
const props = defineProps<{ by: AiBreakdown; range: TimeRange }>();
const KINDS: Record<AiBreakdown, { one: string; many: string; label: string; icon: string; hint: string }> = {
  model: { one: "model", many: "models", label: "Model", icon: CpuIcon, hint: "Models appear when your app sends OpenTelemetry spans for its model calls." },
  agent: { one: "agent", many: "agents", label: "Agent", icon: BotIcon, hint: "Agents come from gen_ai.agent.name." },
  user: { one: "user", many: "users", label: "User", icon: UsersIcon, hint: "Users come from user.id. Set it on any span of a run." },
  tool: { one: "tool", many: "tools", label: "Tool", icon: WrenchIcon, hint: "Tools appear when your agent's spans include the tools it runs." },
};
const kind = computed(() => KINDS[props.by]);
const { createAlert } = useNewAlert();
const isTool = props.by === "tool";
const wp = useWorkspacePath();
const api = useAiApi();
const found = ref<AiBreakdownRow[] | null>(null);
const failed = ref<string | null>(null);
let runId = 0;
async function load() {
  const id = ++runId;
  try {
    const next = await api.breakdown(props.range, props.by, 200);
    if (id !== runId) return;
    found.value = next;
    failed.value = null;
  } catch (error) {
    if (id !== runId) return;
    failed.value = getApiError(`Loglane could not load the ${kind.value.many}.`, error).message;
    found.value ??= [];
  }
}
watch(() => props.range, load, { immediate: true, deep: true });

const { query, sort, customSort, setSort, page, perPage, totalPages, rows, allRows, filteredRows, loading } = useRecordList<AiBreakdownRow, never>({
  rows: found,
  filterKeys: [],
  getId: (row) => row.name,
  defaultSort: { key: isTool ? "calls" : "cost", direction: "desc" },
  searchFields: (row) => [row.name, row.provider],
});
const empty = useListEmpty({
  allRows,
  rows,
  loading,
  query,
  filtersOn: computed(() => false),
  none: { title: `No ${kind.value.many} in this range`, description: kind.value.hint },
});
const LABELS: Record<string, string> = { name: kind.value.label, cost: "Cost", calls: isTool ? "Runs" : "Model calls", errorRate: "Errors", p95Ms: "Response time (p95)" };
const label = (id: string) => LABELS[id] ?? id;
const SORTS = ["cost", "calls", "errorRate", "p95Ms", "name"].filter((key) => !isTool || key !== "cost").map((key) => ({ key, label: label(key) }));

const number = (id: string, text: (row: AiBreakdownRow) => string): TableColumn<AiBreakdownRow> => ({
  id,
  header: sortHeader(label(id), "right"),
  cell: ({ row }) => h("div", { class: "text-right tabular-nums" }, text(row.original)),
});
const columns: TableColumn<AiBreakdownRow>[] = [
  {
    id: "name",
    header: sortHeader(kind.value.label),
    meta: { class: { td: "max-w-[28rem]" } },
    cell: ({ row }) =>
      h("div", { class: "flex min-w-0 items-center gap-2.5" }, [
        props.by === "model"
          ? h(ModelLogo, { model: row.original.name, provider: row.original.provider, class: "size-4 shrink-0" })
          : props.by === "tool"
            ? h(ToolLogo, { tool: row.original.name, class: "size-4 shrink-0" })
            : h(IconGlyph, { icon: kind.value.icon, class: "size-4 shrink-0 text-(--ui-text-dimmed)" }),
        h(
          "div",
          { class: "min-w-0 truncate text-sm font-medium text-(--ui-text-highlighted)", title: row.original.name },
          h(HighlightedText, { text: row.original.name, query: query.value }),
        ),
      ]),
  },
  ...(isTool
    ? []
    : [
        {
          ...number("cost", costText),
          // A price is set per model, so only a model's row offers it.
          cell: ({ row }: { row: { original: AiBreakdownRow } }) =>
            h("div", { class: "flex justify-end gap-3 text-right tabular-nums" }, [
              props.by === "model" && row.original.unpricedCalls
                ? h(NuxtLink, { to: wp("/settings/model-prices"), class: "text-primary hover:underline", onClick: (event: Event) => event.stopPropagation() }, () => "Set a price")
                : null,
              costText(row.original),
            ]),
        },
      ]),
  number("calls", (row) => row.calls.toLocaleString("en-US")),
  number("errorRate", (row) => formatPercent(row.errorRate)),
  number("p95Ms", (row) => formatMs(row.p95Ms)),
  {
    id: "actions",
    header: "",
    meta: { class: { td: "w-20" } },
    cell: ({ row }) => {
      const { name } = row.original;
      const button = (icon: string, title: string, attrs: Record<string, unknown>) =>
        h(Button, { variant: "ghost", size: "icon-sm", class: "text-(--ui-text-dimmed)", title, "aria-label": `${title}: ${name}`, ...attrs }, () => h(IconGlyph, { icon }));
      return h("div", { class: "-my-1 flex justify-end", onClick: (event: Event) => event.stopPropagation() }, [
        button(ChartLineIcon, "Open the calls in the Explorer", { to: wp({ path: "/explore", query: { q: encodeExplorerQuery(aiRowQuery(props.by, name, props.range)) } }) }),
        button(BellIcon, "Create an alert", { onClick: () => createAlert(rowAlert(props.by, name)) }),
      ]);
    },
  },
];
const sorting = listSorting({ sort, customSort, setSort });
const ui = {
  ...LIST_TABLE_UI,
  tr: LIST_TABLE_UI.tr.replace("data-[selectable=true]:cursor-default", "data-[selectable=true]:cursor-pointer"),
};
// In the URL, so going back from a conversation finds the row still open. A prefix of its own keeps the table on its page.
const opened = useListQuery({ prefix: "open" }).text("name");
const open = (_event: Event, row: { original: AiBreakdownRow }) => {
  opened.value = row.original.name;
};
</script>

<template>
  <div class="flex min-w-0 flex-col">
    <ListHeader>
      <TableToolbar v-model:query="query" :search-label="`Search ${kind.many}`" :sort-options="SORTS" :sort="sort" :custom-sort="customSort" @sort="setSort">
        <template #start>
          <span v-if="found" class="pl-2.5 text-sm text-(--ui-text-muted)">{{ filteredRows.length }} {{ filteredRows.length === 1 ? kind.one : kind.many }}</span>
        </template>
      </TableToolbar>
    </ListHeader>
    <p v-if="failed" class="border-t border-(--ui-border) px-3 py-6 text-sm text-(--ui-error) sm:px-6">{{ failed }}</p>
    <UTable v-model:sorting="sorting" :class="{ hidden: !!empty || (failed && !rows.length) }" :sorting-options="{ manualSorting: true }" :data="rows" :columns="columns" :ui="ui" :loading="loading" @select="open">
      <template #empty>
        <div class="flex flex-col gap-4 py-3"><USkeleton v-for="n in 5" :key="n" class="h-9 w-full" /></div>
      </template>
    </UTable>
    <ListEmptyState v-if="empty && !failed" :empty="empty" :count="0" :query="query" :one="kind.one" :many="kind.many" :icon="kind.icon" class="border-y border-(--ui-border)" @clear-search="query = ''" />
    <TablePagination v-if="!empty && totalPages > 1" v-model:page="page" v-model:per-page="perPage" :total-pages="totalPages" :total="filteredRows.length" :one="kind.one" :many="kind.many" :class="[TABLE_GUTTER.bandStart, TABLE_GUTTER.iconGhostEnd]" />
    <AiBreakdownSlideover v-model:name="opened" :by="by" :rows="rows" :found="found ?? []" :range="range" />
  </div>
</template>
