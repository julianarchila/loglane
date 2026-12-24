<script setup lang="ts">
import type { TableColumn } from "@nuxt/ui";
import AgentsFrame from "~/components/ai/AgentsFrame.vue";
import PersonName from "~/components/PersonName.vue";
import FilterBar from "~/components/tables/FilterBar.vue";
import HiddenByFilters from "~/components/tables/HiddenByFilters.vue";
import HighlightedText from "~/components/tables/HighlightedText.vue";
import ListEmptyState from "~/components/tables/ListEmptyState.vue";
import ListHeader from "~/components/tables/ListHeader.vue";
import TablePagination from "~/components/tables/TablePagination.vue";
import TableToolbar from "~/components/tables/TableToolbar.vue";
import Timestamp from "~/components/Timestamp.vue";
import { Button } from "~/components/ui/button";
import { Icon } from "~/components/ui/icon";
import { useAiApi } from "~/composables/api/ai";
import { useAgentsPage } from "~/composables/useAgentsPage";
import { useListEmpty } from "~/composables/useListEmpty";
import { useListFilters } from "~/composables/useListFilters";
import { useRecordList } from "~/composables/useRecordList";
import { type AiScore, type AiScoreSummary, scoreText, summarizeScores, summaryText, threadPath, thumbsSplit } from "~/utils/ai";
import { getApiError } from "~/utils/api-types";
import { AlertCircleIcon, MessageSquareTextIcon, StarIcon, ThumbsUpIcon, UserIcon } from "~/utils/icons";
import { type ListFilterProperty, type ListFilters, matchesListFilter, valuesInRows } from "~/utils/list-filters";
import { LIST_TABLE_UI, rowLinkOptions, TABLE_GUTTER } from "~/utils/table-rows";
import { listSorting, sortHeader } from "~/utils/table-sort";

// The scores given in the range: each name with its average, then the scores, which open their conversation. The
// filters narrow both.
definePageMeta({ layout: "app", middleware: ["auth"] });
useSeoMeta({ title: "Scores · Loglane" });
const wp = useWorkspacePath();
const api = useAiApi();
const page = useAgentsPage();
const { range, reloads } = page;
// The most the API lists.
const MAX_SCORES = 500;
const found = ref<{ scores: AiScore[]; summary: AiScoreSummary[] } | null>(null);
const failed = ref<string | null>(null);
let runId = 0;
watch(
  [range, reloads],
  async () => {
    const id = ++runId;
    try {
      const next = await api.scores.list(range.value);
      if (id !== runId) return;
      found.value = next;
      failed.value = null;
    } catch (error) {
      if (id === runId) failed.value = getApiError("Loglane could not load the scores.", error).message;
    }
  },
  { immediate: true, deep: true },
);

const isPerson = (id: string) => id.startsWith("user_");
const FILTER_KEYS = ["score", "rating", "by", "comment"] as const;
type FilterKey = (typeof FILTER_KEYS)[number];
const FIELDS: Record<FilterKey, (row: AiScore) => string | null> = {
  score: (row) => row.name,
  rating: (row) => ({ Up: "up", Down: "down" })[scoreText(row)] ?? null,
  by: (row) => row.user ?? (isPerson(row.createdBy) ? "team" : "api"),
  comment: (row) => (row.comment ? "yes" : "no"),
};
const matches = (row: AiScore, filters: ListFilters<FilterKey>) => FILTER_KEYS.every((key) => !filters[key] || matchesListFilter(FIELDS[key](row), filters[key]));
const {
  query,
  filters,
  setFilter,
  setFilters,
  sort,
  customSort,
  setSort,
  page: listPage,
  perPage,
  totalPages,
  rows,
  allRows,
  searchedRows,
  filteredRows,
  loading,
} = useRecordList<AiScore, FilterKey>({
  rows: () => found.value?.scores,
  filterKeys: FILTER_KEYS,
  matches,
  defaultSort: { key: "when", direction: "desc" },
  searchFields: (row) => [row.name, row.comment, row.user, row.conversationId],
  sortValue: (row, key) => (key === "score" ? `${row.name} ${scoreText(row)}` : key === "comment" ? row.comment : key === "by" ? FIELDS.by(row) : row.createdAt),
});
const BY: Record<string, string> = { team: "Your team", api: "API" };
const options = (key: FilterKey) =>
  valuesInRows(found.value?.scores ?? [], FIELDS[key], filters.value[key]).map((value) => ({ value, label: key === "by" ? (BY[value] ?? value) : value }));
const filterProperties = computed<ListFilterProperty[]>(() => [
  {
    key: "rating",
    label: "Rating",
    icon: ThumbsUpIcon,
    plural: "ratings",
    options: [
      { value: "up", label: "Thumbs up" },
      { value: "down", label: "Thumbs down" },
    ],
  },
  { key: "score", label: "Score", icon: StarIcon, plural: "scores", options: options("score") },
  { key: "by", label: "By", icon: UserIcon, plural: "people", options: options("by") },
  {
    key: "comment",
    label: "Comment",
    icon: MessageSquareTextIcon,
    plural: "choices",
    multiple: false,
    negatable: false,
    options: [
      { value: "yes", label: "With a comment" },
      { value: "no", label: "Without a comment" },
    ],
  },
]);
const { filtersOn, counts, hiddenCount } = useListFilters({ properties: filterProperties, filters, rows: searchedRows, matches });
const empty = useListEmpty({
  allRows,
  rows,
  loading,
  query,
  filtersOn,
  none: { title: "No scores in this range", description: "Rate a conversation from its page, or send the ratings of your own users through the API." },
});
// The API sums up every score of the range; under a filter or a search, the listed ones are summed up here.
const summary = computed(() => {
  if (!found.value) return null;
  const scores = filtersOn.value || query.value.trim() ? summarizeScores(filteredRows.value) : found.value.summary;
  return scores.map((score) => ({ ...score, thumbs: thumbsSplit(score) }));
});

const columns: TableColumn<AiScore>[] = [
  {
    id: "score",
    header: sortHeader("Score"),
    cell: ({ row }) => h("span", { class: "text-(--ui-text-highlighted)" }, [h("span", { class: "font-medium" }, row.original.name), ` ${scoreText(row.original)}`]),
  },
  {
    id: "comment",
    header: sortHeader("Comment"),
    meta: { class: { td: "w-full max-w-0" } },
    cell: ({ row }) =>
      h(
        "div",
        { class: "truncate", title: row.original.comment ?? undefined },
        row.original.comment ? h(HighlightedText, { text: row.original.comment, query: query.value }) : "–",
      ),
  },
  { id: "by", header: sortHeader("By") },
  {
    id: "when",
    header: sortHeader("When", "right"),
    cell: ({ row }) => h("div", { class: "text-right" }, h(Timestamp, { date: row.original.createdAt, format: "relative" })),
  },
];
const sorting = listSorting({ sort, customSort, setSort });
const ui = { ...LIST_TABLE_UI, tr: LIST_TABLE_UI.tr.replace("data-[selectable=true]:cursor-default", "data-[selectable=true]:cursor-pointer") };
const open = (event: Event, row: { original: AiScore }) => void navigateTo(wp(threadPath(row.original)), rowLinkOptions(event));
const many = (count: number) => `${count.toLocaleString("en-US")} ${count === 1 ? "score" : "scores"}`;
</script>

<template>
  <AgentsFrame title="Scores" :page="page">
    <p v-if="failed" class="flex items-center gap-2 px-3 py-6 text-sm text-(--ui-text) sm:px-6"><Icon :icon="AlertCircleIcon" class="size-4 text-(--ui-error)" />{{ failed }}</p>
    <template v-else>
      <PanelGrid v-if="!summary || summary.length" :cols="4" class="-mb-px">
        <template v-if="summary">
          <div v-for="score in summary" :key="score.name" class="min-w-0 px-3 py-5 sm:px-6">
            <p class="truncate text-sm text-(--ui-text-muted)" :title="score.name">{{ score.name }}</p>
            <template v-if="score.thumbs">
              <p class="mt-1.5 flex flex-wrap items-baseline gap-x-4 text-3xl font-semibold tabular-nums text-(--ui-text-highlighted)">
                <span>{{ score.thumbs.up }} up</span><span class="text-(--ui-text-muted)">{{ score.thumbs.down }} down</span>
              </p>
              <p class="mt-1.5 text-sm text-(--ui-text-muted)">{{ score.thumbs.ups.toLocaleString("en-US") }} up and {{ score.thumbs.downs.toLocaleString("en-US") }} down, of {{ many(score.count) }}</p>
            </template>
            <template v-else>
              <p class="mt-1.5 text-3xl font-semibold tabular-nums text-(--ui-text-highlighted)">{{ summaryText(score) }}</p>
              <p class="mt-1.5 text-sm text-(--ui-text-muted)">Average of {{ many(score.count) }}</p>
            </template>
          </div>
        </template>
        <div v-else class="px-3 py-5 sm:px-6"><USkeleton class="h-20 w-full" /></div>
      </PanelGrid>
      <ListHeader v-if="empty?.kind !== 'none'" class="border-t border-(--ui-border)">
        <TableToolbar
          v-model:query="query"
          search-label="Search scores"
          :filters-active="filtersOn"
          :filter-properties="filterProperties"
          :filter-values="filters"
          :filter-counts="counts"
          @filter="setFilter"
        />
        <FilterBar :properties="filterProperties" :filters="filters" :counts="counts" @update="setFilter" @clear="setFilters({})" />
      </ListHeader>
      <p v-if="found && found.scores.length >= MAX_SCORES" class="border-t border-(--ui-border) px-3 py-3 text-sm text-(--ui-text-muted) sm:px-6">Listing the latest {{ MAX_SCORES }} scores, and filters look only at those. Pick a shorter range to see them all.</p>
      <UTable v-model:sorting="sorting" :class="{ hidden: !!empty }" :sorting-options="{ manualSorting: true }" :data="rows" :columns="columns" :get-row-id="(row: AiScore) => row.id" :loading="loading" :ui="ui" @select="open">
        <template #by-cell="{ row }">
          <template v-if="row.original.user">{{ row.original.user }}</template><PersonName v-else-if="isPerson(row.original.createdBy)" :user-id="row.original.createdBy" :avatar="false" /><template v-else>API</template>
        </template>
        <template #empty><div class="flex flex-col gap-3 py-2"><USkeleton v-for="n in 6" :key="n" class="h-5 w-full" /></div></template>
      </UTable>
      <ListEmptyState v-if="empty" :empty="empty" :count="hiddenCount" :query="query" one="score" many="scores" :icon="StarIcon" class="border-y border-(--ui-border)" @clear="setFilters({})" @clear-search="query = ''">
        <Button variant="secondary" size="sm" :to="docsUrl('/monitor/agents')" target="_blank">Send scores</Button>
      </ListEmptyState>
      <HiddenByFilters v-if="rows.length && hiddenCount && listPage === totalPages" :count="hiddenCount" one="score" many="scores" @clear="setFilters({})" />
      <TablePagination v-if="!empty" v-model:page="listPage" v-model:per-page="perPage" :total-pages="totalPages" :total="filteredRows.length" one="score" many="scores" :class="[TABLE_GUTTER.bandStart, TABLE_GUTTER.iconGhostEnd]" />
    </template>
  </AgentsFrame>
</template>
