<script setup lang="ts">
import type { TableColumn } from "@nuxt/ui";
import type { VNode } from "vue";
import ModelLogo from "~/components/ai/ModelLogo.vue";
import CellFilterMenu from "~/components/tables/CellFilterMenu.vue";
import FilterBar from "~/components/tables/FilterBar.vue";
import HiddenByFilters from "~/components/tables/HiddenByFilters.vue";
import HighlightedText from "~/components/tables/HighlightedText.vue";
import ListEmptyState from "~/components/tables/ListEmptyState.vue";
import ListHeader from "~/components/tables/ListHeader.vue";
import TablePagination from "~/components/tables/TablePagination.vue";
import TableToolbar from "~/components/tables/TableToolbar.vue";
import Timestamp from "~/components/Timestamp.vue";
import { MAX_CONVERSATIONS, useAiApi } from "~/composables/api/ai";
import { useListEmpty } from "~/composables/useListEmpty";
import { useListFilters } from "~/composables/useListFilters";
import { useRecordList } from "~/composables/useRecordList";
import { type AiConversation, causeOf, conversationTitle, costText, formatTokens, outcomesOf, reasonOf, threadPath } from "~/utils/ai";
import { getApiError } from "~/utils/api-types";
import { AlertCircleIcon, CpuIcon, MessageSquareTextIcon, BotIcon, TriangleAlertIcon, UserIcon, WrenchIcon } from "~/utils/icons";
import { type ListFilterProperty, type ListFilters, matchesListFilter } from "~/utils/list-filters";
import { Button } from "~/components/ui/button";
import { IconGlyph } from "~/components/ui/icon";
import { LIST_TABLE_UI, rowLinkOptions, TABLE_GUTTER } from "~/utils/table-rows";
import { listSorting, sortHeader } from "~/utils/table-sort";
import type { TimeRange } from "~/utils/telemetry/query";

// Every conversation of the window, the ones worth reading first. Other pages narrow it through the URL.
const props = defineProps<{ range: TimeRange /** How many failed against the period before, in the toolbar. */; failures?: string | null }>();
const wp = useWorkspacePath();
const api = useAiApi();
const conversations = ref<AiConversation[] | null>(null);
const failed = ref<string | null>(null);
const reloading = ref(false);
let runId = 0;
async function load() {
  const id = ++runId;
  reloading.value = true;
  try {
    const next = await api.conversations(props.range);
    if (id !== runId) return;
    conversations.value = next;
    failed.value = null;
  } catch (error) {
    if (id !== runId) return;
    failed.value = getApiError("Loglane could not load the conversations.", error).message;
    conversations.value ??= [];
  } finally {
    if (id === runId) reloading.value = false;
  }
}
watch(() => props.range, load, { immediate: true, deep: true });

const FILTER_KEYS = ["outcome", "cause", "tool", "agent", "model", "user"] as const;
type FilterKey = (typeof FILTER_KEYS)[number];
const FIELDS: Record<FilterKey, (row: AiConversation) => string | string[] | null> = {
  outcome: outcomesOf,
  cause: causeOf,
  tool: (row) => row.tools,
  agent: (row) => row.agents,
  model: (row) => row.models,
  user: (row) => row.user,
};
const matches = (row: AiConversation, filters: ListFilters<FilterKey>) => FILTER_KEYS.every((key) => !filters[key] || matchesListFilter(FIELDS[key](row), filters[key]));
const places = computed(() => new Map((conversations.value ?? []).map((row, index) => [row, index])));
const tokens = (row: AiConversation) => row.inputTokens + row.outputTokens;

const { query, filters, setFilter, setFilters, sort, customSort, setSort, page, perPage, totalPages, rows, allRows, searchedRows, filteredRows, loading } = useRecordList<
  AiConversation,
  FilterKey
>({
  rows: conversations,
  filterKeys: FILTER_KEYS,
  matches,
  getId: (row) => row.conversationId ?? row.traceId ?? "",
  defaultSort: { key: "worst", direction: "desc" },
  searchFields: (row) => [row.preview, row.conversationId, row.traceId, row.user, row.agent, row.model, reasonOf(row)?.text],
  sortValue: (row, key) => {
    // The API lists the worst first.
    if (key === "worst") return -(places.value.get(row) ?? 0);
    if (key === "title") return conversationTitle(row);
    if (key === "outcome") return reasonOf(row)?.text ?? null;
    if (key === "cost") return row.cost;
    if (key === "tokens") return tokens(row);
    if (key === "calls") return row.calls;
    if (key === "user") return row.user;
    if (key === "agent") return row.agent;
    if (key === "model") return row.model;
    return row.lastAt;
  },
});
const options = (key: Exclude<FilterKey, "outcome">, label = (value: string) => value) =>
  [...new Set((conversations.value ?? []).flatMap((row) => FIELDS[key](row) ?? []))].sort().map((value) => ({ value, label: label(value) }));
const OUTCOMES = [
  { value: "failed", label: "Failed", description: "Something never succeeded, or it was rated down" },
  { value: "down", label: "Rated down" },
  { value: "stuck", label: "Stuck", description: "One run made more than 50 model calls" },
  { value: "expensive", label: "Expensive", description: "Cost far more than the others" },
  { value: "recovered", label: "Recovered", description: "A retry made up for a failure" },
  { value: "ok", label: "Nothing failed" },
];
const filterProperties = computed<ListFilterProperty[]>(() => [
  {
    key: "outcome",
    label: "Outcome",
    icon: AlertCircleIcon,
    plural: "outcomes",
    options: OUTCOMES,
  },
  { key: "cause", label: "Failed on", icon: TriangleAlertIcon, plural: "causes", options: options("cause", (value) => value.slice(value.indexOf(":") + 1)) },
  { key: "tool", label: "Tool", icon: WrenchIcon, plural: "tools", options: options("tool") },
  { key: "agent", label: "Agent", icon: BotIcon, plural: "agents", options: options("agent") },
  { key: "model", label: "Model", icon: CpuIcon, plural: "models", options: options("model") },
  { key: "user", label: "User", icon: UserIcon, plural: "users", options: options("user") },
]);
const { filtersOn, counts, hiddenCount } = useListFilters({ properties: filterProperties, filters, rows: searchedRows, matches });
const empty = useListEmpty({
  allRows,
  rows,
  loading,
  query,
  filtersOn,
  none: {
    title: "No agents in this range",
    description: "Send OpenTelemetry traces from the Vercel AI SDK, OpenLLMetry, OpenInference or any SDK that follows the gen_ai conventions. Loglane works out the cost.",
  },
});

const LABELS: Record<string, string> = {
  title: "Conversation",
  outcome: "What happened",
  user: "User",
  agent: "Agent",
  model: "Model",
  calls: "Calls",
  tokens: "Tokens",
  cost: "Cost",
  worst: "Worst first",
  last: "Last message",
};
const label = (id: string) => LABELS[id] ?? id;
const number = (text: string, tone = "") => h("div", { class: `text-right tabular-nums ${tone}` }, text);
const muted = (text: string | null) =>
  h("div", { class: "max-w-48 truncate text-sm text-(--ui-text-muted)", title: text ?? undefined }, text ? h(HighlightedText, { text, query: query.value }) : "–");
// A value with its filter menu.
const filterable = (key: FilterKey, value: string | null, text: string, content: VNode) =>
  value === null
    ? content
    : h("div", { class: "flex min-w-0 items-center gap-1.5" }, [
        content,
        h(CellFilterMenu, { value, label: text, filter: filters.value[key], onUpdate: (raw: string) => setFilter(key, raw) }),
      ]);
const plain = (key: "user" | "agent", value: string | null) => filterable(key, value, value ?? "", muted(value));
const href = (row: AiConversation) => wp(threadPath(row));
const columns: TableColumn<AiConversation>[] = [
  {
    id: "title",
    header: sortHeader("Conversation"),
    enableHiding: false,
    meta: { class: { td: "max-w-[19rem] 2xl:max-w-[28rem]" } },
    cell: ({ row }) =>
      h(
        "div",
        { class: "truncate font-medium text-(--ui-text-highlighted)", title: conversationTitle(row.original) },
        h(HighlightedText, { text: conversationTitle(row.original), query: query.value }),
      ),
  },
  {
    id: "outcome",
    header: sortHeader("What happened"),
    meta: { class: { td: "max-w-[16rem] 2xl:max-w-[26rem]" } },
    cell: ({ row }) => {
      const reason = reasonOf(row.original);
      if (!reason) return h("span", { class: "text-(--ui-text-dimmed)" }, "–");
      // What failed says more than that something did.
      const { failure } = row.original;
      const [outcome] = outcomesOf(row.original).filter((value) => value !== "failed");
      const content = h("div", { class: "flex min-w-0 items-center gap-1.5 text-(--ui-text-muted)", title: reason.text }, [
        reason.bad ? h(IconGlyph, { icon: AlertCircleIcon, class: "size-3.5 shrink-0 text-(--ui-error)" }) : null,
        h("span", { class: "truncate" }, h(HighlightedText, { text: reason.text, query: query.value })),
      ]);
      return failure
        ? filterable("cause", causeOf(row.original), failure.name, content)
        : filterable("outcome", outcome ?? null, OUTCOMES.find(({ value }) => value === outcome)?.label ?? "", content);
    },
  },
  { id: "user", header: sortHeader("User"), cell: ({ row }) => plain("user", row.original.user) },
  { id: "agent", header: sortHeader("Agent"), cell: ({ row }) => plain("agent", row.original.agent) },
  {
    id: "model",
    header: sortHeader("Model"),
    cell: ({ row }) =>
      row.original.model
        ? filterable(
            "model",
            row.original.model,
            row.original.model,
            h("div", { class: "flex min-w-0 items-center gap-2.5" }, [h(ModelLogo, { model: row.original.model, class: "size-4 shrink-0" }), muted(row.original.model)]),
          )
        : muted(null),
  },
  { id: "calls", header: sortHeader("Calls", "right"), cell: ({ row }) => number(row.original.calls.toLocaleString("en-US")) },
  { id: "tokens", header: sortHeader("Tokens", "right"), cell: ({ row }) => number(formatTokens(tokens(row.original))) },
  { id: "cost", header: sortHeader("Cost", "right"), cell: ({ row }) => number(costText(row.original), row.original.unpricedCalls ? "text-(--ui-text-muted)" : "") },
  {
    id: "last",
    header: sortHeader("Last message", "right"),
    cell: ({ row }) => h("div", { class: "text-right" }, h(Timestamp, { date: row.original.lastAt, format: "relative" })),
  },
];
const sorting = listSorting({ sort, customSort, setSort });
const SORT_OPTIONS = ["worst", "last", "cost", "tokens", "calls", "title", "outcome", "user", "agent", "model"].map((key) => ({ key, label: label(key) }));
const columnVisibility = ref<Record<string, boolean>>({ agent: false, calls: false, tokens: false });
const table = useTemplateRef("table");
const ui = {
  ...LIST_TABLE_UI,
  tr: LIST_TABLE_UI.tr.replace("data-[selectable=true]:cursor-default", "data-[selectable=true]:cursor-pointer group/row"),
};

const open = (event: Event, row: { original: AiConversation }) => void navigateTo(href(row.original), rowLinkOptions(event));
</script>

<template>
  <div class="flex min-w-0 flex-col">
    <ListHeader>
      <TableToolbar
        v-model:query="query"
        search-label="Search conversations"
        :filters-active="filtersOn"
        :filter-properties="filterProperties"
        :filter-values="filters"
        :filter-counts="counts"
        :sort-options="SORT_OPTIONS"
        :sort="sort"
        :custom-sort="customSort"
        :columns="table?.tableApi"
        :column-label="label"
        reload
        :reloading="reloading"
        @filter="setFilter"
        @sort="setSort"
        @refresh="load"
      >
        <template #start><span v-if="failures" class="truncate pl-2.5 text-sm text-(--ui-text-muted)">{{ failures }}</span></template>
      </TableToolbar>
      <FilterBar :properties="filterProperties" :filters="filters" :counts="counts" @update="setFilter" @clear="setFilters({})" />
    </ListHeader>
    <p v-if="conversations && conversations.length >= MAX_CONVERSATIONS" class="border-t border-(--ui-border) px-3 py-3 text-sm text-(--ui-text-muted) sm:px-6">Showing the most recent conversations, and the older ones that failed or got stuck. Pick a shorter range to see them all.</p>
    <p v-if="failed" class="border-t border-(--ui-border) bg-(--ui-error)/5 px-3 py-3 text-sm text-(--ui-error) sm:px-6">{{ failed }}</p>
    <!-- A class, not v-show: UTable does not pass v-show to its root. -->
    <UTable ref="table" :class="{ hidden: !!empty || (failed && !rows.length) }" v-model:column-visibility="columnVisibility" v-model:sorting="sorting" :sorting-options="{ manualSorting: true }" :data="rows" :columns="columns" :ui="ui" :loading="loading" @select="open">
      <template #empty>
        <div class="flex flex-col gap-3 py-2"><USkeleton v-for="n in 6" :key="n" class="h-9 w-full" /></div>
      </template>
    </UTable>
    <ListEmptyState
      v-if="empty && !failed"
      :empty="empty"
      :count="hiddenCount"
      :query="query"
      one="conversation"
      many="conversations"
      :icon="MessageSquareTextIcon"
      class="border-y border-(--ui-border)"
      @clear="setFilters({})"
      @clear-search="query = ''"
    >
      <Button variant="secondary" size="sm" :to="docsUrl('/monitor/agents')" target="_blank">Set it up</Button>
    </ListEmptyState>
    <HiddenByFilters v-if="rows.length && hiddenCount && page === totalPages" :count="hiddenCount" one="conversation" many="conversations" @clear="setFilters({})" />
    <TablePagination v-if="!empty" v-model:page="page" v-model:per-page="perPage" :total-pages="totalPages" :total="filteredRows.length" one="conversation" many="conversations" :class="[TABLE_GUTTER.bandStart, TABLE_GUTTER.iconGhostEnd]" />
  </div>
</template>
