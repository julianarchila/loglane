<script setup lang="ts">
import QuickOpenQueries from "~/components/library/QuickOpenQueries.vue";
import { Button } from "~/components/ui/button";
import { Icon } from "~/components/ui/icon";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import ExploreMenu from "~/components/telemetry/ExploreMenu.vue";
import SqlExplorer from "~/components/telemetry/SqlExplorer.vue";
import TelemetryExplorer from "~/components/telemetry/TelemetryExplorer.vue";
import AddToDashboardModal from "~/components/library/AddToDashboardModal.vue";
import NameModal from "~/components/library/NameModal.vue";
import ShareModal from "~/components/snapshots/ShareModal.vue";
import { provideShownResults } from "~/composables/useResultsSnapshot";
import { useApi } from "~/composables/useApi";
import { useBreadcrumbs } from "~/composables/useBreadcrumbs";
import { useGlobalTimeframe } from "~/composables/useGlobalTimeframe";
import { useSqlDraft } from "~/composables/telemetry/useSqlDraft";
import { useSettings } from "~/composables/useSettings";
import { agentsPath } from "~/utils/ai";
import { getApiError, type SavedQuery } from "~/utils/api-types";
import { canPinToDashboard } from "~/utils/dashboards";
import { BookmarkIcon, ChartLineIcon, ChevronDownIcon, BotIcon, SaveIcon, Share08Icon } from "~/utils/icons";
import { copyName, matchingSavedQuery } from "~/utils/saved-queries";
import { type ExplorerMode, explorerMode, modeRoute } from "~/utils/telemetry/sql";
import { decodeExplorerQuery, encodeExplorerQuery, sameExplorerQuery } from "~/utils/telemetry/query";
const wp = useWorkspacePath();

definePageMeta({ layout: "app", middleware: ["auth"] });

const toast = useToast();
const route = useRoute();
const router = useRouter();
const api = useApi();
const sendDataOpen = useState("send-data-open", () => false);
const { settings, load } = useSettings();

// ---------- the builder or SQL ----------

const globalTimeframe = useGlobalTimeframe();
const { draft: sqlDraft } = useSqlDraft();
const mode = computed<ExplorerMode>({
  get: () => explorerMode(route.query),
  set: (next) => {
    if (next === mode.value) return;
    // SQL opens on the range of the builder's query, or on the one picked last when there is none.
    const range = route.query.q ? decodeExplorerQuery(route.query.q).range : (globalTimeframe.range.value ?? undefined);
    void router.push({ query: modeRoute(route.query, next, { range, draft: sqlDraft.value }) as typeof route.query });
  },
});

// A workspace that has never received an event and has no ingest token starts at the first-run page, once per page
// load: the settings are cached from before that page made its token, so they would send the person back to it.
const onboardingSeen = useState("onboarding-seen", () => false);
onMounted(async () => {
  if (onboardingSeen.value) return void load();
  const current = await load();
  if (current && current.lastIngestedAt === null && current.counts.ingestTokens === 0 && !route.query.q && mode.value !== "sql") await navigateTo(wp("/onboarding"));
});

const current = computed(() => decodeExplorerQuery(route.query.q));
// A query about AI spans has a page in Agents that says the same in fewer clicks.
const agents = computed(() => agentsPath(current.value));
const pinnable = computed(() => canPinToDashboard(current.value));

// ---------- the saved queries, for the menu and to recognise the one the page is on ----------

const library = ref<SavedQuery[] | null>(null);
const libraryFailed = ref(false);

async function loadLibrary() {
  libraryFailed.value = false;
  try {
    library.value = await api.queries.list();
  } catch {
    libraryFailed.value = true;
  }
}
onMounted(loadLibrary);

function remember(query: SavedQuery) {
  library.value = [query, ...(library.value ?? []).filter((entry) => entry.id !== query.id)];
}

// ---------- the saved query this page is on (?saved=qry_…) ----------

const savedId = computed(() => (typeof route.query.saved === "string" ? route.query.saved : null));
const saved = ref<SavedQuery | null>(null);

watch(
  savedId,
  async (id) => {
    if (!id) {
      saved.value = null;
      return;
    }
    if (saved.value?.id === id) return;
    saved.value = library.value?.find((query) => query.id === id) ?? (await api.queries.get(id).catch(() => null));
    if (!saved.value) {
      toast.add({ title: "That saved query no longer exists.", color: "warning" });
      await router.replace({ query: { ...route.query, saved: undefined } });
    }
  },
  { immediate: true },
);

// A page that holds exactly a saved query is on that query, however it got here. Marking it in the URL
// keeps it as the page's query once a field is changed, so Save updates it.
watch(
  [current, library, savedId, mode],
  () => {
    if (savedId.value || !library.value || mode.value === "sql") return;
    const match = matchingSavedQuery(library.value, current.value);
    if (match) void router.replace({ query: { ...route.query, saved: match.id } });
  },
  { immediate: true },
);

const modified = computed(() => !!saved.value && !sameExplorerQuery(saved.value.query, current.value));

// ---------- saving ----------

const busy = ref(false);
const saveAsOpen = ref(false);
const renameOpen = ref(false);
const addOpen = ref(false);

async function attempt<T>(fallback: string, task: () => Promise<T>, onConflict?: () => void): Promise<T | null> {
  busy.value = true;
  try {
    return await task();
  } catch (error) {
    const { message, code } = getApiError(fallback, error);
    toast.add({ title: message, color: "error", actions: code === "version_conflict" && onConflict ? [{ label: "Reload", onClick: onConflict }] : undefined });
    return null;
  } finally {
    busy.value = false;
  }
}

function openQuery(query: SavedQuery) {
  saved.value = query;
  void router.push(wp({ path: "/explore", query: { q: encodeExplorerQuery(query.query), saved: query.id } }));
}

async function saveNew(value: { name: string; description: string | null }) {
  const created = await attempt("Loglane could not save the query.", () => api.queries.create({ ...value, query: current.value }));
  if (!created) return;
  saveAsOpen.value = false;
  saved.value = created;
  remember(created);
  await router.replace({ query: { ...route.query, saved: created.id } });
  toast.add({ title: `Saved “${created.name}”` });
}

async function update() {
  const base = saved.value;
  if (!base) return;
  const next = await attempt("Loglane could not save the query.", () => api.queries.update(base.id, { version: base.version, query: current.value }), reloadSaved);
  if (next) {
    saved.value = next;
    remember(next);
    toast.add({ title: `Saved “${next.name}”` });
  }
}

async function rename(value: { name: string; description: string | null }) {
  const base = saved.value;
  if (!base) return;
  const next = await attempt("Loglane could not rename the query.", () => api.queries.update(base.id, { version: base.version, ...value }), reloadSaved);
  if (next) {
    saved.value = next;
    remember(next);
    renameOpen.value = false;
  }
}

// After a conflict: load the latest version and show it, dropping the local changes.
async function reloadSaved() {
  if (!savedId.value) return;
  const latest = await api.queries.get(savedId.value).catch(() => null);
  if (!latest) return;
  saved.value = latest;
  remember(latest);
  await router.replace({ query: { ...route.query, q: encodeExplorerQuery(latest.query) } });
}

function discard() {
  if (saved.value) void router.replace({ query: { ...route.query, q: encodeExplorerQuery(saved.value.query) } });
}

function save() {
  if (saved.value) void update();
  else saveAsOpen.value = true;
}

const saveAsName = computed(() =>
  saved.value
    ? copyName(
        saved.value.name,
        (library.value ?? []).map((query) => query.name),
      )
    : undefined,
);

// The URL holds the whole query (and the saved query it came from), so sharing it shares the query.
// Share opens one window: the query's link, and the results frozen behind a link of their own.
const shownResults = provideShownResults();
const shareOpen = ref(false);
// A snapshot freezes the builder's results. For SQL, Share copies the page's link, which runs the query again.
async function share() {
  if (mode.value !== "sql") {
    shareOpen.value = true;
    return;
  }
  await navigator.clipboard.writeText(window.location.href);
  toast.add({ title: "Link copied" });
}

const title = computed(() => saved.value?.name ?? "Explorer");
const description = computed(() => saved.value?.description ?? undefined);
useSeoMeta({ title: () => `${title.value} · Loglane` });

// A saved query is named in the trail under the list it lives in, which is where Queries links to it from.
useBreadcrumbs(() => (saved.value ? [{ label: "Queries", icon: BookmarkIcon, to: "/queries" }, { label: saved.value.name }] : [{ label: "Explorer", icon: ChartLineIcon }]));
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col overflow-y-auto lg:overflow-hidden">
    <PageHeader :title="title" :description="description">
      <template v-if="modified" #meta>
        <span class="inline-flex items-center gap-1.5"><span class="size-1.5 rounded-full bg-(--ui-warning)" />Changed since it was saved</span>
      </template>
      <template v-else-if="saved" #meta>
        <span v-if="saved" class="inline-flex items-center gap-1">
          Saved <Timestamp :date="saved.updatedAt" format="relative" action="Saved" /> by
          <PersonName :user-id="saved.lastEditedBy ?? saved.createdBy" :avatar="false" />
        </span>
      </template>
      <template #actions>
        <Button v-if="agents && mode === 'builder'" variant="ghost" size="sm" :to="wp(agents)"><Icon :icon="BotIcon" />Open in Agents</Button>
        <ExploreMenu
          v-if="mode === 'builder'"
          :active="saved"
          :modified="modified"
          :busy="busy"
          :pinnable="pinnable"
          @save="save"
          @save-as="saveAsOpen = true"
          @rename="renameOpen = true"
          @discard="discard"
          @add-to-dashboard="addOpen = true"
          @send-data="sendDataOpen = true"
        />
      </template>
    </PageHeader>
    <!-- Share sits in the top bar beside the breadcrumb: the link is to the page as a whole. -->
    <Teleport to="#breadcrumb-actions" defer>
      <Tabs v-model="mode">
        <TabsList aria-label="How to write the query">
          <TabsTrigger value="builder">Builder</TabsTrigger>
          <TabsTrigger value="sql">SQL</TabsTrigger>
        </TabsList>
      </Tabs>
      <Button variant="ghost" size="sm" @click="share"><Icon :icon="Share08Icon" />Share</Button>
    </Teleport>
    <SqlExplorer v-if="mode === 'sql'" :max-days="settings?.maxQueryDays" />
    <TelemetryExplorer v-else :max-days="settings?.maxQueryDays" field-actions @send-data="sendDataOpen = true">
      <template #builder-title>
        <QuickOpenQueries :queries="library" :failed="libraryFailed" :active="saved" @open="openQuery" @retry="loadLibrary" />
      </template>
    </TelemetryExplorer>

    <ShareModal v-model:open="shareOpen" :target="{ kind: 'results', results: shownResults }" :default-title="title" :retention-days="settings?.retention.days" />
    <NameModal
      v-model:open="saveAsOpen"
      title="Save query"
      submit-label="Save"
      :busy="busy"
      :initial-name="saveAsName"
      :initial-description="saved?.description"
      placeholder="Errors by service"
      @submit="saveNew"
    />
    <NameModal
      v-model:open="renameOpen"
      title="Rename query"
      submit-label="Rename"
      :busy="busy"
      :initial-name="saved?.name"
      :initial-description="saved?.description"
      @submit="rename"
    />
    <AddToDashboardModal
      v-model:open="addOpen"
      :query="current"
      :saved-name="saved?.name"
    />
  </div>
</template>
