<script setup lang="ts">
import SuggestedQueryCard from "~/components/telemetry/SuggestedQueryCard.vue";
import { Logo } from "@loglane/logos";
import { Icon } from "~/components/ui/icon";
import { Input } from "~/components/ui/input";
import { SearchIcon } from "~/utils/icons";
import type { ExplorerQuery, TimeRange } from "~/utils/telemetry/query";
import { CATALOG_GROUPS, QUERY_CATALOG, searchCatalog, SQL_CATALOG, type SqlCatalogService } from "~/utils/telemetry/query-catalog";
import { suggestionSql } from "~/utils/telemetry/suggestion-sql";

// Every suggested query, by what it looks at: the services on the left (Redis, DynamoDB, Cloudflare Workers…),
// the selected one's queries on the right. Picking one runs it over the page's range and closes the modal.
// With `sql` it runs as SQL, for the Explorer's SQL mode.
const props = defineProps<{ range: TimeRange; sql?: boolean }>();
const emit = defineEmits<{ run: [query: ExplorerQuery]; runSql: [sql: string] }>();
const open = defineModel<boolean>("open", { default: false });

const search = ref("");
const searchBox = ref<HTMLElement | null>(null);
// The dialog hands focus to its close button; the search is what one opens it to use.
const focusSearch = (event: Event) => {
  event.preventDefault();
  searchBox.value?.querySelector("input")?.focus();
};
const selectedId = ref(QUERY_CATALOG[0]?.id ?? "");
const services = computed(() => searchCatalog(search.value, props.sql ? SQL_CATALOG : QUERY_CATALOG));
// The list under its headings: databases, queues, AI… The overview, first, needs none.
const sections = computed(() =>
  CATALOG_GROUPS.map((group) => ({ group, services: services.value.filter((service) => service.group === group) })).filter((section) => section.services.length),
);
// The selection follows the search: when it filters out the selected service, the first match is shown.
const selected = computed(() => services.value.find((service) => service.id === selectedId.value) ?? services.value[0] ?? null);

watch(open, (isOpen) => {
  if (!isOpen) return;
  search.value = "";
  selectedId.value = QUERY_CATALOG[0]?.id ?? "";
});

function run(suggestion: SqlCatalogService["queries"][number]) {
  if (props.sql) emit("runSql", suggestionSql(suggestion, props.range));
  else if ("query" in suggestion) emit("run", suggestion.query(props.range));
  open.value = false;
}
</script>

<template>
  <UModal v-model:open="open" title="Suggested queries" :ui="{ content: 'sm:max-w-6xl h-[min(48rem,calc(100dvh-4rem))]', body: 'p-0 sm:p-0 flex min-h-0 flex-1' }" :content="{ onOpenAutoFocus: focusSearch }">
    <template #body>
      <div class="flex min-h-0 w-64 shrink-0 flex-col border-r border-(--ui-border)">
        <div ref="searchBox" class="relative p-3">
          <Icon :icon="SearchIcon" class="pointer-events-none absolute top-1/2 left-5.5 size-3.5 -translate-y-1/2 text-(--ui-text-dimmed)" />
          <Input v-model="search" placeholder="Search services" aria-label="Search services" class="pl-8" />
        </div>
        <nav aria-label="Services" class="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          <div v-for="section in sections" :key="section.group" role="group" :aria-label="section.group">
            <p v-if="section.group !== 'Overview'" class="px-2.5 pt-4 pb-1 text-xs font-medium text-(--ui-text-dimmed)">{{ section.group }}</p>
            <button
              v-for="service in section.services"
              :key="service.id"
              type="button"
              class="flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-sm transition-colors"
              :class="
                selected?.id === service.id
                  ? 'bg-(--ui-bg-elevated) text-(--ui-text-highlighted)'
                  : 'text-(--ui-text-toned) hover:bg-(--ui-bg-elevated)/60 hover:text-(--ui-text-highlighted)'
              "
              :aria-current="selected?.id === service.id ? 'true' : undefined"
              @click="selectedId = service.id"
            >
              <template v-if="service.logo">
                <Logo :name="service.logo" class="size-4 shrink-0" :class="service.darkLogo && 'dark:hidden'" />
                <Logo v-if="service.darkLogo" :name="service.darkLogo" class="hidden size-4 shrink-0 dark:block" />
              </template>
              <Icon v-else :icon="service.icon" class="size-4 shrink-0 text-(--ui-text-muted)" />
              <span class="min-w-0 flex-1 truncate">{{ service.name }}</span>
              <span class="text-xs tabular-nums text-(--ui-text-dimmed)">{{ service.queries.length }}</span>
            </button>
          </div>
          <p v-if="!services.length" class="px-2.5 py-1.5 text-sm text-(--ui-text-muted)">No service matches "{{ search }}"</p>
        </nav>
      </div>

      <section v-if="selected" :key="selected.id" :aria-label="selected.name" class="min-h-0 flex-1 overflow-y-auto p-5">
        <h3 class="flex items-center gap-2 text-sm font-medium text-(--ui-text-highlighted)">
          <template v-if="selected.logo">
            <Logo :name="selected.logo" class="size-4 shrink-0" :class="selected.darkLogo && 'dark:hidden'" />
            <Logo v-if="selected.darkLogo" :name="selected.darkLogo" class="hidden size-4 shrink-0 dark:block" />
          </template>
          <Icon v-else :icon="selected.icon" class="size-4 text-(--ui-text-muted)" />
          {{ selected.name }}
        </h3>
        <ul class="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          <li v-for="suggestion in selected.queries" :key="suggestion.id">
            <SuggestedQueryCard :suggestion="suggestion" @select="run(suggestion)" />
          </li>
        </ul>
      </section>
    </template>
  </UModal>
</template>
