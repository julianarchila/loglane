<script setup lang="ts">
import QueryCatalogModal from "~/components/telemetry/QueryCatalogModal.vue";
import SuggestedQueryCard from "~/components/telemetry/SuggestedQueryCard.vue";
import { Button } from "~/components/ui/button";
import type { ExplorerQuery, TimeRange } from "~/utils/telemetry/query";
import { CATALOG_QUERY_COUNT, FEATURED_QUERIES, FEATURED_SQL_QUERIES } from "~/utils/telemetry/query-catalog";
import { SQL_SUGGESTIONS } from "~/utils/telemetry/sql";
import type { SuggestedQuery } from "~/utils/telemetry/suggested-queries";
import { suggestionSql } from "~/utils/telemetry/suggestion-sql";

// A fresh Explorer page's results pane: starting points instead of a query nobody asked for. The six most
// useful run on any telemetry; the rest, by service (Redis, DynamoDB, Cloudflare Workers…), are a click away.
// With `sql`, for SQL mode, a query runs as SQL.
const props = defineProps<{ range: TimeRange; sql?: boolean }>();
const emit = defineEmits<{ run: [query: ExplorerQuery]; runSql: [sql: string] }>();

function run(suggestion: SuggestedQuery) {
  if (props.sql) emit("runSql", suggestionSql(suggestion, props.range));
  else emit("run", suggestion.query(props.range));
}

const catalogOpen = ref(false);
</script>

<template>
  <section aria-labelledby="suggested-queries" class="mx-auto w-full max-w-5xl px-4 py-8 sm:px-8 sm:py-12">
    <h2 id="suggested-queries" class="text-sm font-medium text-(--ui-text-highlighted)">Start with a suggested query</h2>
    <p class="mt-0.5 text-xs text-(--ui-text-muted)">{{ sql ? "Or write your own SELECT over the events in the time range." : "Or build your own in the query builder." }}</p>

    <ul class="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
      <li v-for="suggestion in sql ? FEATURED_SQL_QUERIES : FEATURED_QUERIES" :key="suggestion.id">
        <SuggestedQueryCard :suggestion="suggestion" @select="run(suggestion)" />
      </li>
    </ul>

    <div class="mt-4 flex justify-center">
      <Button variant="secondary" size="sm" @click="catalogOpen = true">See all {{ CATALOG_QUERY_COUNT + (sql ? SQL_SUGGESTIONS.length : 0) }} queries</Button>
    </div>

    <QueryCatalogModal v-model:open="catalogOpen" :range="range" :sql="sql" @run="emit('run', $event)" @run-sql="emit('runSql', $event)" />
  </section>
</template>
