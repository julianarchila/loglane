<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
import ConfirmModal from "~/components/alerts/ConfirmModal.vue";
import ResizableSlideover from "~/components/ResizableSlideover.vue";
import StatusText from "~/components/StatusText.vue";
import EndpointCard from "~/components/status/EndpointCard.vue";
import EndpointDetails from "~/components/status/EndpointDetails.vue";
import EndpointModal from "~/components/status/EndpointModal.vue";
import FilterBar from "~/components/tables/FilterBar.vue";
import HiddenByFilters from "~/components/tables/HiddenByFilters.vue";
import ListEmptyState from "~/components/tables/ListEmptyState.vue";
import ListHeader from "~/components/tables/ListHeader.vue";
import TablePagination from "~/components/tables/TablePagination.vue";
import TableToolbar from "~/components/tables/TableToolbar.vue";
import { Button } from "~/components/ui/button";
import { Icon } from "~/components/ui/icon";
import { useAlertsApi } from "~/composables/api/alerts";
import { useListEmpty } from "~/composables/useListEmpty";
import { useListFilters } from "~/composables/useListFilters";
import { useRecordList } from "~/composables/useRecordList";
import { type Destination, type Endpoint, ENDPOINT_STATUS_META, type EndpointDraft, endpointState } from "~/utils/alerts-types";
import { getApiError } from "~/utils/api-types";
import { AlertCircleIcon, CircleIcon, HeartPulseIcon, LayersIcon, PanelRightOpenIcon, PencilIcon, PlusIcon, RadarIcon, TrashIcon } from "~/utils/icons";
import { type ListFilterProperty, type ListFilters, matchesListFilter } from "~/utils/list-filters";
import { siblingIds } from "~/utils/panel-links";
import { TABLE_GUTTER } from "~/utils/table-rows";

definePageMeta({ layout: "app", middleware: ["auth"] });
useSeoMeta({ title: "Status · Loglane" });

const api = useAlertsApi();
const toast = useToast();
const route = useRoute();
const router = useRouter();
const wp = useWorkspacePath();

const endpoints = ref<Endpoint[] | null>(null);
const destinations = ref<Destination[] | null>(null);
const failed = ref<string | null>(null);
const reloading = ref(false);
const now = ref(Date.now());

async function load() {
  reloading.value = true;
  try {
    endpoints.value = await api.endpoints.list();
    failed.value = null;
  } catch (error) {
    failed.value = getApiError("Loglane could not load the endpoints.", error).message;
    if (endpoints.value) toast.add({ title: failed.value, color: "error" });
  } finally {
    now.value = Date.now();
    reloading.value = false;
  }
}

let timer: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
  void load();
  api.destinations
    .list()
    .then((result) => {
      destinations.value = result.destinations;
    })
    .catch(() => {
      destinations.value = [];
    });
  timer = setInterval(() => void load(), 30_000);
});
onBeforeUnmount(() => clearInterval(timer));

// ---------- search, filter, sort, groups ----------

const FILTER_KEYS = ["status", "group"] as const;
type FilterKey = (typeof FILTER_KEYS)[number];
const NO_GROUP = "none";
const groupOf = (endpoint: Endpoint) => endpoint.group || NO_GROUP;
const matches = (endpoint: Endpoint, { status, group }: ListFilters<FilterKey>) =>
  (!status || matchesListFilter(endpointState(endpoint), status)) && (!group || matchesListFilter(groupOf(endpoint), group));

// Unhealthy first, when sorted by status.
const RANK = { down: 0, pending: 1, up: 2, disabled: 3 };
const {
  query: search,
  filters,
  setFilter,
  setFilters,
  sort,
  customSort,
  setSort,
  page,
  perPage,
  totalPages,
  rows,
  allRows,
  searchedRows,
  filteredRows,
  loading,
} = useRecordList<Endpoint, FilterKey>({
  rows: endpoints,
  filterKeys: FILTER_KEYS,
  matches,
  defaultSort: { key: "name", direction: "asc" },
  searchFields: (endpoint) => [endpoint.name, endpoint.group, endpoint.url],
  sortValue: (endpoint, key) => {
    if (key === "status") return RANK[endpointState(endpoint)];
    if (key === "response") return endpoint.results.at(-1)?.responseTimeMs ?? null;
    if (key === "uptime") return endpoint.uptime.day;
    return endpoint.name;
  },
});
const SORT_OPTIONS = [
  { key: "name", label: "Name" },
  { key: "status", label: "Status" },
  { key: "response", label: "Response time" },
  { key: "uptime", label: "Uptime (24 h)" },
];

const groupNames = computed(() => [...new Set((endpoints.value ?? []).map((endpoint) => endpoint.group).filter(Boolean))].sort());
const filterProperties = computed<ListFilterProperty[]>(() => [
  {
    key: "status",
    label: "Status",
    icon: HeartPulseIcon,
    plural: "statuses",
    options: (["up", "down", "pending", "disabled"] as const).map((value) => ({ value, label: ENDPOINT_STATUS_META[value].label })),
  },
  {
    key: "group",
    label: "Group",
    icon: LayersIcon,
    plural: "groups",
    options: [...groupNames.value.map((value) => ({ value, label: value })), { value: NO_GROUP, label: "No group" }],
  },
]);
const { filtersOn, counts: filterCounts, hiddenCount } = useListFilters({ properties: filterProperties, filters, rows: searchedRows, matches });
const empty = useListEmpty({
  allRows,
  rows,
  loading,
  query: search,
  filtersOn,
  none: { title: "No endpoints yet", description: "Add a URL and Loglane calls it on a schedule. An incident opens when it stops answering as it should." },
});

// By group, those without one last. A heading shows only once something has a group.
const groups = computed(() => {
  const byName = Map.groupBy(rows.value, (endpoint) => endpoint.group);
  return [...byName].map(([name, items]) => ({ name, items })).sort((a, b) => Number(!a.name) - Number(!b.name) || a.name.localeCompare(b.name));
});
const ordered = computed(() => groups.value.flatMap((group) => group.items));
const down = computed(() => (endpoints.value ?? []).filter((endpoint) => endpointState(endpoint) === "down").length);

// ---------- the panel, in the URL so an incident or a notification can link to it ----------

const openId = computed({
  get: () => (typeof route.query.endpoint === "string" ? route.query.endpoint : null),
  set: (id: string | null) => void router.replace({ query: { ...route.query, endpoint: id ?? undefined } }),
});
const opened = computed(() => endpoints.value?.find((endpoint) => endpoint.id === openId.value) ?? null);
const panelOpen = computed({
  get: () => opened.value !== null,
  set: (open: boolean) => {
    if (!open) openId.value = null;
  },
});
const neighbours = computed(() => siblingIds(ordered.value, openId.value ?? undefined, (endpoint) => endpoint.id));

// ---------- check, create, edit, delete ----------

const replace = (next: Endpoint) => {
  now.value = Date.now();
  endpoints.value = (endpoints.value ?? []).map((endpoint) => (endpoint.id === next.id ? next : endpoint));
};

const checking = ref(false);
async function checkNow(endpoint: Endpoint) {
  checking.value = true;
  try {
    replace(await api.endpoints.check(endpoint.id));
  } catch (error) {
    toast.add({ title: getApiError("Loglane could not check the endpoint.", error).message, color: "error" });
  } finally {
    checking.value = false;
  }
}

const editing = ref<Endpoint | null>(null);
const modalOpen = ref(false);
const busy = ref(false);
function edit(endpoint: Endpoint | null) {
  editing.value = endpoint;
  modalOpen.value = true;
}
async function submit(draft: EndpointDraft) {
  busy.value = true;
  try {
    const saved = editing.value ? await api.endpoints.update(editing.value.id, { ...draft, version: editing.value.version }) : await api.endpoints.create(draft);
    modalOpen.value = false;
    await load();
    openId.value = saved.id;
    // Its first check runs straight away: show it once it is in.
    setTimeout(() => void load(), 3_000);
  } catch (error) {
    toast.add({ title: getApiError("Loglane could not save the endpoint.", error).message, color: "error" });
  } finally {
    busy.value = false;
  }
}
async function setEnabled(endpoint: Endpoint, enabled: boolean) {
  try {
    replace(await api.endpoints.update(endpoint.id, { enabled, version: endpoint.version }));
  } catch (error) {
    toast.add({ title: getApiError("Loglane could not change the endpoint.", error).message, color: "error" });
  }
}

const deleting = ref<Endpoint | null>(null);
const deleteOpen = computed({
  get: () => deleting.value !== null,
  set: (value) => {
    if (!value) deleting.value = null;
  },
});
const deleteBusy = ref(false);
async function remove() {
  if (!deleting.value) return;
  deleteBusy.value = true;
  try {
    await api.endpoints.remove(deleting.value.id);
    if (openId.value === deleting.value.id) openId.value = null;
    deleting.value = null;
    await load();
  } catch (error) {
    toast.add({ title: getApiError("Loglane could not delete the endpoint.", error).message, color: "error" });
  } finally {
    deleteBusy.value = false;
  }
}

const actionsFor = (endpoint: Endpoint): DropdownMenuItem[][] => [
  [
    { label: "Edit…", icon: PencilIcon, onSelect: () => edit(endpoint) },
    { label: endpoint.enabled ? "Disable" : "Enable", icon: CircleIcon, onSelect: () => void setEnabled(endpoint, !endpoint.enabled) },
  ],
  [{ label: "Delete…", icon: TrashIcon, color: "error" as const, onSelect: () => (deleting.value = endpoint) }],
];
const cardItems = (endpoint: Endpoint): DropdownMenuItem[][] => [
  [{ label: "Open", icon: PanelRightOpenIcon, onSelect: () => (openId.value = endpoint.id) }],
  ...actionsFor(endpoint),
];
const menu = computed(() => (opened.value ? actionsFor(opened.value) : []));
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
    <PageHeader title="Status" description="HTTP endpoints called on a schedule, and how they answered.">
      <template #actions>
        <Button size="sm" @click="edit(null)"><Icon :icon="PlusIcon" />New endpoint</Button>
      </template>
    </PageHeader>

    <div v-if="failed && !endpoints" class="flex flex-col items-center gap-3 border-y border-(--ui-border) px-6 py-16 text-center">
      <Icon :icon="AlertCircleIcon" class="size-6 text-(--ui-error)" />
      <p class="text-sm text-(--ui-text-highlighted)">{{ failed }}</p>
      <Button variant="secondary" size="sm" :loading="reloading" @click="load">Try again</Button>
    </div>

    <template v-else>
      <ListHeader>
        <TableToolbar
          v-model:query="search"
          search-label="Search endpoints"
          :filters-active="filtersOn"
          :filter-properties="filterProperties"
          :filter-values="filters"
          :filter-counts="filterCounts"
          :sort-options="SORT_OPTIONS"
          :sort="sort"
          :custom-sort="customSort"
          reload
          :reloading="reloading"
          @filter="setFilter"
          @sort="setSort"
          @refresh="load"
        >
          <template #start>
            <span class="pl-2.5 text-xs text-(--ui-text-muted)">
              <template v-if="endpoints">
                <span class="font-mono tabular-nums">{{ filteredRows.length }}</span> {{ filteredRows.length === 1 ? "endpoint" : "endpoints"
                }}<span v-if="down" class="text-(--ui-error)">, <span class="font-mono tabular-nums">{{ down }}</span> unhealthy</span>
              </template>
            </span>
          </template>
        </TableToolbar>
        <FilterBar :properties="filterProperties" :filters="filters" :counts="filterCounts" @update="setFilter" @clear="setFilters({})" />
      </ListHeader>

      <div v-if="!empty" class="flex flex-col gap-6 border-t border-(--ui-border) px-3 py-4 sm:px-6">
        <div v-if="loading && !rows.length" class="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          <USkeleton v-for="n in 6" :key="n" class="h-32 rounded-lg" />
        </div>
        <section v-for="group in groups" :key="group.name" class="flex flex-col gap-3" :aria-label="group.name || 'No group'">
          <h2 v-if="groupNames.length" class="text-xs font-medium text-(--ui-text-muted)">{{ group.name || "No group" }}</h2>
          <div class="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            <EndpointCard v-for="endpoint in group.items" :key="endpoint.id" :endpoint="endpoint" :now="now" :query="search" :items="cardItems(endpoint)" @open="openId = endpoint.id" />
          </div>
        </section>
      </div>

      <ListEmptyState v-if="empty" :empty="empty" :count="hiddenCount" :query="search" one="endpoint" many="endpoints" :icon="RadarIcon" class="border-y border-(--ui-border)" @clear="setFilters({})" @clear-search="search = ''">
        <Button size="sm" variant="secondary" @click="edit(null)"><Icon :icon="PlusIcon" />New endpoint</Button>
      </ListEmptyState>
      <HiddenByFilters v-if="rows.length && hiddenCount && page === totalPages" :count="hiddenCount" one="endpoint" many="endpoints" @clear="setFilters({})" />
      <TablePagination v-if="!empty" v-model:page="page" v-model:per-page="perPage" :total-pages="totalPages" :total="filteredRows.length" one="endpoint" many="endpoints" :class="[TABLE_GUTTER.bandStart, TABLE_GUTTER.iconGhostEnd]" />
    </template>

    <ResizableSlideover
      v-model:open="panelOpen"
      storage-key="endpoint"
      :title="opened?.name ?? 'Endpoint'"
      :default-width="680"
      :can-previous="!!neighbours.previous"
      :can-next="!!neighbours.next"
      previous-label="Previous endpoint"
      next-label="Next endpoint"
      :share-path="opened ? wp(`/status?endpoint=${opened.id}`) : null"
      :menu="menu"
      @previous="openId = neighbours.previous ?? openId"
      @next="openId = neighbours.next ?? openId"
    >
      <template v-if="opened" #subtitle>
        <span class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
          <StatusText :meta="ENDPOINT_STATUS_META[endpointState(opened)]" />
          <a :href="opened.url" target="_blank" rel="noreferrer" class="min-w-0 truncate underline-offset-2 hover:underline">{{ opened.url }}</a>
        </span>
      </template>
      <template v-if="opened?.enabled" #actions>
        <Button size="xs" variant="secondary" :loading="checking" @click="checkNow(opened)">Check now</Button>
      </template>
      <EndpointDetails v-if="opened" :endpoint="opened" />
    </ResizableSlideover>

    <EndpointModal v-model:open="modalOpen" :endpoint="editing" :groups="groupNames" :destinations="destinations" :busy="busy" @submit="submit" />
    <ConfirmModal
      v-model:open="deleteOpen"
      :title="`Delete “${deleting?.name ?? ''}”?`"
      description="Its check history goes too. Past incidents stay."
      confirm-label="Delete"
      :busy="deleteBusy"
      @confirm="remove"
    />
  </div>
</template>
