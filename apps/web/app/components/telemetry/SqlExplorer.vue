<script setup lang="ts">
import { Button } from "~/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "~/components/ui/dropdown-menu";
import { Icon } from "~/components/ui/icon";
import SqlResults from "~/components/telemetry/results/SqlResults.vue";
import { useApi } from "~/composables/useApi";
import { useSqlDraft } from "~/composables/telemetry/useSqlDraft";
import { useTelemetryLookup } from "~/composables/telemetry/useTelemetryLookup";
import { usePageTimeRange } from "~/composables/useGlobalTimeframe";
import { type ApiError, getApiError } from "~/utils/api-types";
import { docsUrl } from "~/utils/docs";
import { withRouteRange } from "~/utils/global-timeframe";
import { DownloadIcon, EraserIcon, FileCsvIcon, FileJsonIcon, RefreshCwIcon } from "~/utils/icons";
import { TABLE_GUTTER } from "~/utils/table-rows";
import { DEFAULT_RANGE, defaultExplorerQuery, type TimeRange } from "~/utils/telemetry/query";
import { buildSqlRequest, routeSql, SQL_COLUMN_HINTS, type SqlFileFormat, type SqlResult, sqlFile } from "~/utils/telemetry/sql";
import type { AttributeLookup } from "~/utils/telemetry/sql-editor";
import QueryCatalogModal from "./QueryCatalogModal.vue";
import SuggestedQueries from "./SuggestedQueries.vue";
import TimeframePicker from "./TimeframePicker.vue";

// The Explorer's SQL mode: an editor over a table of rows. As in the builder, the query that ran is in the URL and
// the editor holds a draft, which stays while the person looks at the builder.
const props = defineProps<{ maxDays?: number }>();

const route = useRoute();
const router = useRouter();
const api = useApi();

const { range } = usePageTimeRange({ fallback: DEFAULT_RANGE, maxDays: () => props.maxDays });
const applied = computed(() => routeSql(route.query));
const { draft, load } = useSqlDraft();
watch(applied, load, { immediate: true });

const result = shallowRef<SqlResult | null>(null);
const error = ref<ApiError | null>(null);
const loading = ref(false);
let sequence = 0;

async function execute() {
  const sql = applied.value;
  const run = ++sequence;
  error.value = null;
  if (!sql) {
    result.value = null;
    loading.value = false;
    return;
  }
  loading.value = true;
  try {
    const next = await api.telemetry.sql(buildSqlRequest(sql, range.value, Date.now()));
    if (run === sequence) result.value = next;
  } catch (failure) {
    if (run !== sequence) return;
    result.value = null;
    error.value = getApiError("Loglane could not run the query.", failure);
  } finally {
    if (run === sequence) loading.value = false;
  }
}

async function run() {
  const sql = draft.value.trim();
  if (!sql) return;
  if (sql === applied.value) await execute();
  else await router.push({ query: { ...route.query, sql } });
}

// A range picked with an edited query runs the query as it stands in the editor, as the builder does. Both go into
// the URL at once, so the query runs once.
function setRange(next: TimeRange) {
  void router.replace({ query: withRouteRange({ ...route.query, sql: draft.value.trim() || applied.value }, next) });
}

// Back to an empty editor and the suggested queries. The browser's Back, or undo in the editor, brings the query back.
function clear() {
  draft.value = "";
  const { sql, ...rest } = route.query;
  if (sql !== undefined) void router.push({ query: rest });
}

const catalogOpen = ref(false);
function runSuggestion(sql: string) {
  draft.value = sql;
  void run();
}

onMounted(() => watch([applied, range], () => void execute(), { immediate: true }));
// A result that arrives after the person has left the mode is nobody's.
onBeforeUnmount(() => sequence++);

// The editor is a chunk of its own, loaded when someone opens SQL.
const SqlEditor = defineAsyncComponent(() => import("./SqlEditor.vue"));
const editor = useTemplateRef<{ insert(text: string): void }>("editor");

// Attribute names for attr('…') and attr_num('…'), from the events in the page's range.
const { keys } = useTelemetryLookup();
const attributes: AttributeLookup = async (search) => keys({ ...defaultExplorerQuery(), range: range.value }, search);

function download(format: SqlFileFormat) {
  if (!result.value) return;
  const { body, type } = sqlFile(result.value, format);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([body], { type }));
  link.download = `loglane-sql-${new Date().toISOString().slice(0, 19).replaceAll(":", "-")}.${format}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}

defineShortcuts({ meta_enter: { usingInput: true, handler: () => void run() } });
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col border-t border-(--ui-border)">
    <section class="shrink-0 border-b border-(--ui-border)" aria-label="SQL query">
      <div class="h-48 max-h-[60vh] min-h-24 resize-y overflow-hidden">
        <SqlEditor ref="editor" v-model="draft" :attributes="attributes" class="h-full" />
      </div>
      <div class="flex flex-wrap items-center gap-1 pb-2" :class="TABLE_GUTTER.band" role="group" aria-label="Insert a column">
        <button
          v-for="column in SQL_COLUMN_HINTS"
          :key="column"
          type="button"
          class="rounded-sm bg-(--ui-bg-elevated) px-1.5 py-0.5 font-mono text-[11px] text-(--ui-text-muted) transition-colors hover:text-(--ui-text-highlighted)"
          @click="editor?.insert(column)"
        >
          {{ column }}
        </button>
        <a :href="docsUrl('/query/sql')" target="_blank" rel="noopener" class="ml-1 text-xs text-(--ui-text-muted) underline underline-offset-2 hover:text-(--ui-text-highlighted)">All columns and syntax</a>
      </div>
    </section>

    <section class="flex min-h-0 min-w-0 flex-1 flex-col" aria-label="Query results">
      <div class="flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-(--ui-border) py-2" :class="TABLE_GUTTER.band">
        <div class="flex items-center gap-1">
          <Button size="sm" class="mr-1" :loading="loading" :disabled="!draft.trim()" @click="run">Run query</Button>
          <Button variant="ghost" size="sm" @click="catalogOpen = true">Suggested queries</Button>
          <UTooltip text="Clear the query">
            <Button variant="ghost" size="icon-sm" aria-label="Clear the query" :disabled="!draft && !applied" @click="clear"><Icon :icon="EraserIcon" /></Button>
          </UTooltip>
        </div>
        <div class="flex items-center gap-1">
          <DropdownMenu v-if="result?.rows.length">
            <DropdownMenuTrigger as-child>
              <Button variant="ghost" size="sm"><Icon :icon="DownloadIcon" />Download</Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem @select="download('csv')"><Icon :icon="FileCsvIcon" />CSV</DropdownMenuItem>
              <DropdownMenuItem @select="download('json')"><Icon :icon="FileJsonIcon" />JSON</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <TimeframePicker :range="range" :max-days="maxDays" hide-granularity @apply="setRange" />
          <UTooltip text="Run the query again">
            <Button variant="ghost" size="icon-sm" aria-label="Run the query again" :disabled="loading || !applied" @click="execute">
              <Icon :icon="RefreshCwIcon" :class="{ 'animate-spin': loading }" />
            </Button>
          </UTooltip>
        </div>
      </div>
      <div class="min-h-0 flex-1 overflow-y-auto transition-opacity" :class="{ 'opacity-60': loading && !!result }" :aria-busy="loading">
        <div v-if="error" role="alert" class="flex min-h-60 flex-col items-center justify-center gap-2 px-6 text-center">
          <p class="text-sm font-medium text-(--ui-text-highlighted)">Loglane could not run this query</p>
          <p class="max-w-xl text-sm break-words text-(--ui-text-muted)">{{ error.message }}</p>
          <p v-if="error.guidance" class="max-w-xl text-sm break-words text-(--ui-text-muted)">{{ error.guidance }}</p>
        </div>
        <SqlResults v-else-if="result" :result="result" />
        <div v-else-if="loading || applied" class="flex flex-col gap-3 py-4" :class="TABLE_GUTTER.band">
          <USkeleton v-for="n in 6" :key="n" class="h-4 w-full" />
        </div>
        <SuggestedQueries v-else sql :range="range" @run-sql="runSuggestion" />
      </div>
    </section>
    <QueryCatalogModal v-model:open="catalogOpen" sql :range="range" @run-sql="runSuggestion" />
  </div>
</template>
