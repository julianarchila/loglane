<script setup lang="ts">
import { Button } from "~/components/ui/button";
import { Icon } from "~/components/ui/icon";
import { Input } from "~/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import RuleEditor from "~/components/datasets/RuleEditor.vue";
import { useDatasetsApi } from "~/composables/api/datasets";
import { useBreadcrumbLabel } from "~/composables/useBreadcrumbs";
import { useConfirm } from "~/composables/useConfirm";
import { MAX_SCRUB_KEY_LENGTH, MAX_SCRUB_KEYS, ruleProblems, SCRUB_DETECTOR_LABELS, SCRUB_DETECTORS } from "@loglane/telemetry/datasets";
import { getApiError } from "~/utils/api-types";
import type { Dataset, DatasetDraft, DatasetRule, RulesPreview, ScrubDetector } from "~/utils/datasets-types";
import { encodeExplorerQuery } from "~/utils/telemetry/query";
import {
  MessageSquareTextIcon,
  AlertCircleIcon,
  ArrowUpRight01Icon,
  ChartLineIcon,
  CircleIcon,
  EllipsisIcon,
  FlaskIcon,
  InfoIcon,
  KeyIcon,
  ListFilterIcon,
  PlusIcon,
  ShieldCheckIcon,
  TrashIcon,
  XIcon,
} from "~/utils/icons";
const wp = useWorkspacePath();

definePageMeta({ layout: "app", middleware: ["auth"] });

const route = useRoute();
const api = useDatasetsApi();
const toast = useToast();

const slug = computed(() => String(route.params.slug));
useSeoMeta({ title: () => `${slug.value} · Datasets · Loglane` });

const dataset = ref<Dataset | null>(null);
const failed = ref<string | null>(null);
const draft = ref<DatasetDraft | null>(null);
// Settings › Datasets › <name>: the dataset's stored name (lower case) once it loads.
useBreadcrumbLabel(() => dataset.value?.slug);

const toDraft = (from: Dataset): DatasetDraft =>
  JSON.parse(
    JSON.stringify({
      description: from.description,
      enabled: from.enabled,
      scrub: from.scrub,
      scrubDetectors: from.scrubDetectors,
      scrubKeys: from.scrubKeys ?? [],
      aiContent: from.aiContent,
      rules: from.rules,
    }),
  );

async function load() {
  try {
    dataset.value = await api.get(slug.value);
    draft.value = toDraft(dataset.value);
    failed.value = null;
  } catch (error) {
    failed.value = getApiError("Loglane could not load the dataset.", error).message;
  }
}
onMounted(load);

const changed = computed(() => !!dataset.value && !!draft.value && JSON.stringify(draft.value) !== JSON.stringify(toDraft(dataset.value)));
const problems = computed(() => (draft.value ? ruleProblems(draft.value.rules) : []));

// ---------- tabs ----------

// One concern per tab, kept in the URL so a link can open the rules or the tester directly. Save in the
// header covers every tab; a dot marks a tab whose settings differ from the saved ones.
const TABS = ["overview", "scrubbing", "rules", "test"] as const;
type Tab = (typeof TABS)[number];
const router = useRouter();
// Links from before the tab was renamed still open it.
const TAB_ALIASES: Record<string, Tab> = { secrets: "scrubbing" };
const tab = computed<Tab>({
  get: () => {
    const asked = String(route.query.tab);
    if ((TABS as readonly string[]).includes(asked)) return asked as Tab;
    return TAB_ALIASES[asked] ?? "overview";
  },
  set: (value) => void router.replace({ query: { ...route.query, tab: value === "overview" ? undefined : value } }),
});
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const tabChanged = computed<Record<Tab, boolean>>(() => {
  const saved = dataset.value;
  const next = draft.value;
  if (!saved || !next) return { overview: false, scrubbing: false, rules: false, test: false };
  return {
    overview: next.enabled !== saved.enabled || next.aiContent !== saved.aiContent || next.description !== saved.description,
    scrubbing: next.scrub !== saved.scrub || !same(next.scrubDetectors, saved.scrubDetectors) || !same(next.scrubKeys, saved.scrubKeys ?? []),
    rules: !same(next.rules, saved.rules),
    test: false,
  };
});
const TAB_META: Record<Tab, { label: string; icon: string }> = {
  overview: { label: "Overview", icon: InfoIcon },
  scrubbing: { label: "Scrubbing", icon: ShieldCheckIcon },
  rules: { label: "Ingest rules", icon: ListFilterIcon },
  test: { label: "Test", icon: FlaskIcon },
};

// Every event of this dataset in Explorer, over the last hour.
const exploreTo = computed(() => {
  const query = { view: "events", range: { kind: "relative", ms: 3_600_000 }, datasets: [slug.value], calculations: [], filters: [], filterCombination: "and", groupBys: [] };
  return wp(`/explore?q=${encodeExplorerQuery(query as Parameters<typeof encodeExplorerQuery>[0])}`);
});

// ---------- editing ----------

let fresh = 0;
const newRule = (): DatasetRule => ({ id: `new-${++fresh}`, name: "", enabled: true, when: [{ field: "service", operation: "is", value: "" }], action: "drop" });
const forSave = (rules: DatasetRule[]) => rules.map((rule) => (rule.id.startsWith("new-") ? { ...rule, id: "" } : rule));

function addRule() {
  if (draft.value) draft.value.rules = [...draft.value.rules, newRule()];
}
function changeRule(at: number, rule: DatasetRule) {
  if (draft.value) draft.value.rules = draft.value.rules.map((entry, index) => (index === at ? rule : entry));
}
function moveRule(at: number, delta: -1 | 1) {
  if (!draft.value) return;
  const rules = [...draft.value.rules];
  const [rule] = rules.splice(at, 1);
  if (rule) rules.splice(at + delta, 0, rule);
  draft.value.rules = rules;
}
function removeRule(at: number) {
  if (draft.value) draft.value.rules = draft.value.rules.filter((_, index) => index !== at);
}
function setDescription(value: string) {
  if (draft.value) draft.value.description = value.trim() ? value : null;
}
// ---------- extra scrubbed keys ----------

const newKey = ref("");
const keyProblem = computed(() => {
  const key = newKey.value.trim();
  if (!key) return null;
  if (key.length > MAX_SCRUB_KEY_LENGTH) return `A key has at most ${MAX_SCRUB_KEY_LENGTH} characters.`;
  if (draft.value?.scrubKeys.some((existing) => existing.toLowerCase() === key.toLowerCase())) return "Already in the list.";
  if ((draft.value?.scrubKeys.length ?? 0) >= MAX_SCRUB_KEYS) return `A dataset scrubs at most ${MAX_SCRUB_KEYS} keys of its own.`;
  return null;
});
function addScrubKey() {
  const key = newKey.value.trim();
  if (!draft.value || !key || keyProblem.value) return;
  draft.value.scrubKeys = [...draft.value.scrubKeys, key];
  newKey.value = "";
}
function removeScrubKey(key: string) {
  if (draft.value) draft.value.scrubKeys = draft.value.scrubKeys.filter((entry) => entry !== key);
}

function toggleDetector(detector: ScrubDetector, on: boolean) {
  if (!draft.value) return;
  const set = new Set(draft.value.scrubDetectors);
  if (on) set.add(detector);
  else set.delete(detector);
  draft.value.scrubDetectors = SCRUB_DETECTORS.filter((entry) => set.has(entry));
}

const busy = ref(false);
async function save() {
  const base = dataset.value;
  if (!base || !draft.value || problems.value.length) return;
  busy.value = true;
  try {
    dataset.value = await api.update(base.slug, { version: base.version, ...draft.value, rules: forSave(draft.value.rules) });
    draft.value = toDraft(dataset.value);
    toast.add({ title: "Saved. Ingest applies the change within about two minutes." });
  } catch (error) {
    const { message, code } = getApiError("Loglane could not save the dataset.", error);
    toast.add({ title: message, color: "error", actions: code === "version_conflict" ? [{ label: "Reload", onClick: () => void load() }] : undefined });
  } finally {
    busy.value = false;
  }
}
function discard() {
  if (dataset.value) draft.value = toDraft(dataset.value);
}

const { confirm } = useConfirm();
onBeforeRouteLeave(async () => {
  if (!changed.value) return true;
  return await confirm({
    title: "Leave without saving?",
    description: "Your changes to this dataset are not saved yet. Leaving drops them.",
    confirmLabel: "Leave",
    cancelLabel: "Stay",
    destructive: true,
  });
});

// ---------- trying the rules on a sample event ----------

const sample = ref(
  JSON.stringify({ message: "User a.b@example.com signed in", service: "auth", level: "info", user: { id: 42, email: "a.b@example.com" }, password: "hunter2" }, null, 2),
);
const preview = ref<RulesPreview | null>(null);
const previewError = ref<string | null>(null);
const trying = ref(false);

async function tryRules() {
  if (!draft.value) return;
  previewError.value = null;
  let event: unknown;
  try {
    event = JSON.parse(sample.value);
  } catch {
    previewError.value = "The sample is not valid JSON.";
    return;
  }
  if (!event || typeof event !== "object" || Array.isArray(event)) {
    previewError.value = "The sample must be one JSON object.";
    return;
  }
  trying.value = true;
  try {
    const { enabled, scrub, scrubDetectors, scrubKeys, aiContent, rules } = draft.value;
    preview.value = await api.test(slug.value, {
      event: event as Record<string, unknown>,
      settings: { enabled, scrub, scrubDetectors, scrubKeys, aiContent, rules: forSave(rules) },
    });
  } catch (error) {
    previewError.value = getApiError("Loglane could not try the rules.", error).message;
  } finally {
    trying.value = false;
  }
}

// ---------- delete ----------

const deleteOpen = ref(false);
async function confirmDelete() {
  busy.value = true;
  try {
    await api.remove(slug.value);
    deleteOpen.value = false;
    draft.value = null;
    dataset.value = null;
    await navigateTo(wp("/settings/datasets"));
  } catch (error) {
    toast.add({ title: getApiError("Loglane could not delete the dataset.", error).message, color: "error" });
  } finally {
    busy.value = false;
  }
}
const menu = computed(() => [
  [
    {
      label: "Delete…",
      icon: TrashIcon,
      color: "error" as const,
      onSelect: () => {
        deleteOpen.value = true;
      },
    },
  ],
]);
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
    <PageHeader :title="dataset?.slug ?? slug" :description="dataset?.description ?? (dataset?.generated ? 'Created by ingest the first time an event named it.' : undefined)" bordered>
      <template v-if="dataset && draft" #actions>
        <Button v-if="changed" variant="ghost" size="sm" @click="discard">Discard</Button>
        <UTooltip :text="problems[0]" :disabled="!problems.length">
          <Button size="sm" :loading="busy" :disabled="!changed || problems.length > 0" @click="save">Save</Button>
        </UTooltip>
        <UDropdownMenu :items="menu" :content="{ align: 'end', side: 'bottom', sideOffset: 8 }">
          <Button variant="ghost" size="icon-sm" aria-label="Dataset actions"><Icon :icon="EllipsisIcon" /></Button>
        </UDropdownMenu>
      </template>
      <template v-if="dataset && draft" #below>
        <Tabs v-model="tab">
          <TabsList>
            <TabsTrigger v-for="id in TABS" :key="id" :value="id">
              <Icon :icon="TAB_META[id].icon" />{{ TAB_META[id].label }}
              <span v-if="id === 'rules' && draft.rules.length" class="font-mono text-xs tabular-nums text-(--ui-text-muted)">{{ draft.rules.length }}</span>
              <span v-if="id === 'rules' && problems.length" class="size-1.5 rounded-full bg-(--ui-error)" aria-label="Has problems" />
              <span v-else-if="tabChanged[id]" class="size-1.5 rounded-full bg-(--ui-warning)" aria-label="Unsaved changes" />
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </template>
    </PageHeader>

    <div v-if="failed" class="flex flex-col items-start gap-3 border-b border-(--ui-border) bg-(--ui-error)/5 px-3 py-3 text-sm text-(--ui-error) sm:px-6">
      <p>{{ failed }}</p>
      <Button variant="secondary" size="sm" @click="navigateTo(wp('/settings/datasets'))">See every dataset</Button>
    </div>
    <PanelStack v-else-if="!draft">
      <div v-for="n in 3" :key="n" class="flex flex-col gap-3 px-3 py-4 sm:px-6">
        <USkeleton class="h-4 w-40" />
        <USkeleton class="h-14 w-full" />
      </div>
    </PanelStack>

    <template v-else>
      <!-- Overview: what the dataset is and whether it takes events. -->
      <template v-if="tab === 'overview'">
        <PanelGrid :cols="4">
          <Panel>
            <p class="text-xs text-(--ui-text-muted)">Status</p>
            <p class="mt-1 flex items-center gap-1.5 text-sm">
              <span class="size-1.5 rounded-full" :class="draft.enabled ? 'bg-(--ui-success)' : 'bg-(--ui-text-dimmed)'" />{{ draft.enabled ? "Enabled" : "Disabled"
              }}<span class="text-(--ui-text-muted)">{{ draft.enabled ? " · accepting events" : " · dropping events" }}</span>
            </p>
            <p v-if="!draft.enabled && dataset?.disabledAt" class="mt-0.5 text-xs text-(--ui-text-muted)">Disabled <Timestamp :date="dataset.disabledAt" format="relative" action="Disabled" /></p>
          </Panel>
          <Panel>
            <p class="text-xs text-(--ui-text-muted)">Scrubbing</p>
            <p class="mt-1 text-sm" :class="!draft.scrub && 'text-(--ui-warning)'">
              {{ draft.scrub ? `Enabled · ${draft.scrubDetectors.length} detectors${draft.scrubKeys.length ? ` · ${draft.scrubKeys.length} ${draft.scrubKeys.length === 1 ? "key" : "keys"}` : ""}` : "Disabled" }}
            </p>
          </Panel>
          <Panel>
            <p class="text-xs text-(--ui-text-muted)">Ingest rules</p>
            <p class="mt-1 text-sm"><span class="font-mono tabular-nums">{{ draft.rules.filter((rule) => rule.enabled).length }}</span> enabled<span v-if="draft.rules.some((rule) => !rule.enabled)" class="text-(--ui-text-muted)"> · <span class="font-mono tabular-nums">{{ draft.rules.filter((rule) => !rule.enabled).length }}</span> disabled</span></p>
          </Panel>
          <Panel>
            <p class="text-xs text-(--ui-text-muted)">Origin</p>
            <p class="mt-1 text-sm">
              <template v-if="dataset?.generated">Created by ingest</template>
              <span v-else-if="dataset?.createdBy" class="inline-flex items-center gap-1">Created by <PersonName :user-id="dataset.createdBy" :avatar="false" /></span>
              <template v-else>Created by hand</template>
            </p>
          </Panel>
          <Panel>
            <p class="text-xs text-(--ui-text-muted)">Created</p>
            <p class="mt-1 text-sm"><Timestamp v-if="dataset" :date="dataset.createdAt" /></p>
          </Panel>
          <Panel>
            <p class="text-xs text-(--ui-text-muted)">Last changed</p>
            <p class="mt-1 text-sm"><Timestamp v-if="dataset" :date="dataset.updatedAt" format="relative" /></p>
          </Panel>
          <Panel class="col-span-2">
            <p class="text-xs text-(--ui-text-muted)">Events</p>
            <Button variant="ghost" size="sm" class="mt-0.5 -ml-2.5" :to="exploreTo"><Icon :icon="ChartLineIcon" />Open in Explorer</Button>
          </Panel>
        </PanelGrid>
        <PanelStack>
          <Panel title="Accept events" :icon="CircleIcon">
            <div class="flex items-start justify-between gap-4">
              <p class="text-sm text-(--ui-text-muted)">When disabled, events sent to this dataset are accepted and dropped.</p>
              <USwitch v-model="draft.enabled" aria-label="Accept events" />
            </div>
          </Panel>
          <Panel title="AI prompts and replies" :icon="MessageSquareTextIcon">
            <div class="flex items-start justify-between gap-4">
              <p class="text-sm text-(--ui-text-muted)">Store what is sent to models and what they answer, whole, after scrubbing. When off, that text is removed as it arrives; tokens, cost and errors are still kept.</p>
              <USwitch v-model="draft.aiContent" aria-label="Store AI prompts and replies" />
            </div>
          </Panel>
          <Panel title="Description" :icon="InfoIcon">
            <Input
              id="dataset-description"
              :model-value="draft.description ?? ''"
              placeholder="What sends to this dataset"
              maxlength="1000"
              aria-label="Description"
              @update:model-value="(value) => setDescription(String(value ?? ''))"
            />
          </Panel>
        </PanelStack>
      </template>

      <!-- Scrubbing: what is masked before anything is stored. -->
      <PanelStack v-else-if="tab === 'scrubbing'">
        <Panel title="Scrub secrets" :icon="ShieldCheckIcon">
          <div class="flex flex-col gap-4">
            <div class="flex items-start justify-between gap-4">
              <p class="text-sm text-(--ui-text-muted)">
                Masks the values of keys like <code>password</code>, <code>token</code>, <code>authorization</code> and <code>cookie</code>, and the values below wherever they appear, before anything is stored.
              </p>
              <USwitch v-model="draft.scrub" aria-label="Scrub secrets" />
            </div>
            <div v-if="draft.scrub" class="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <UCheckbox
                v-for="detector in SCRUB_DETECTORS"
                :key="detector"
                :model-value="draft.scrubDetectors.includes(detector)"
                :label="SCRUB_DETECTOR_LABELS[detector]"
                @update:model-value="(on: boolean | 'indeterminate') => toggleDetector(detector, on === true)"
              />
            </div>
            <p v-else class="text-sm text-(--ui-warning)">Secrets in events sent to this dataset are stored as sent.</p>
          </div>
        </Panel>
        <!-- The dataset's own keys, masked like the built-in ones while scrubbing is on. -->
        <Panel title="Keys to scrub" :icon="KeyIcon" flush>
          <form class="flex flex-wrap items-start gap-2 px-3 py-3 sm:px-6" @submit.prevent="addScrubKey">
            <div class="flex min-w-64 flex-1 flex-col gap-1">
              <Input v-model="newKey" :disabled="!draft.scrub" placeholder="employee_id, http.request.header.x-tenant-*" class="h-8 font-mono" aria-label="Attribute name to scrub" />
              <p class="text-xs" :class="keyProblem ? 'text-(--ui-error)' : 'text-(--ui-text-dimmed)'">
                {{ keyProblem ?? "* matches anything. A plain word also matches part of a dotted name: employee_id masks user.employee_id." }}
              </p>
            </div>
            <Button type="submit" variant="secondary" size="sm" class="h-8" :disabled="!draft.scrub || !newKey.trim() || !!keyProblem"><Icon :icon="PlusIcon" />Add key</Button>
          </form>
          <ul v-if="draft.scrubKeys.length" class="divide-y divide-(--ui-border) border-t border-(--ui-border)" :class="!draft.scrub && 'opacity-60'">
            <li v-for="key in draft.scrubKeys" :key="key" class="flex h-10 items-center justify-between gap-3 pr-1.5 pl-3 sm:pr-4.5 sm:pl-6">
              <span class="flex min-w-0 items-center gap-2">
                <Icon :icon="KeyIcon" class="size-3.5 shrink-0 text-(--ui-text-dimmed)" />
                <span class="truncate font-mono text-sm text-(--ui-text-highlighted)">{{ key }}</span>
              </span>
              <Button variant="ghost" size="icon-xs" class="text-(--ui-text-muted)" :aria-label="`Stop scrubbing ${key}`" @click="removeScrubKey(key)"><Icon :icon="XIcon" /></Button>
            </li>
          </ul>
          <p v-else class="border-t border-(--ui-border) px-3 py-6 text-center text-sm text-(--ui-text-muted) sm:px-6">Only the built-in keys are scrubbed.</p>
        </Panel>
      </PanelStack>

      <!-- Ingest rules: the ordered list run on every event. -->
      <PanelStack v-else-if="tab === 'rules'">
        <Panel title="Ingest rules" :icon="ListFilterIcon" flush>
          <template #actions>
            <Button variant="ghost" size="sm" @click="addRule"><Icon :icon="PlusIcon" />Add rule</Button>
            <Button variant="ghost" size="sm" @click="tab = 'test'"><Icon :icon="FlaskIcon" />Test them</Button>
          </template>
          <p class="border-b border-(--ui-border) px-3 py-2.5 text-sm text-(--ui-text-muted) sm:px-6">
            Run in order on every event before it is stored. A drop, or a sample that leaves an event out, ends the list for that event.
          </p>
          <p v-if="draft.rules.length === 0" class="px-3 py-8 text-center text-sm text-(--ui-text-muted) sm:px-6">No rules. Every event is stored as it arrives, with secrets scrubbed if scrubbing is enabled.</p>
          <div v-else class="flex flex-col divide-y divide-(--ui-border)">
            <RuleEditor
              v-for="(rule, index) in draft.rules"
              :key="rule.id"
              :rule="rule"
              :index="index"
              :first="index === 0"
              :last="index === draft.rules.length - 1"
              @change="(next) => changeRule(index, next)"
              @move="(delta) => moveRule(index, delta)"
              @remove="removeRule(index)"
            />
          </div>
          <ul v-if="problems.length" class="flex flex-col gap-1 border-t border-(--ui-border) bg-(--ui-error)/5 px-3 py-3 text-sm text-(--ui-error) sm:px-6">
            <li v-for="problem in problems" :key="problem">{{ problem }}</li>
          </ul>
        </Panel>
      </PanelStack>

      <!-- Test: a sample event through the settings as they stand, saved or not. Sample left, result right. -->
      <PanelGrid v-else grid-class="grid-cols-1 lg:grid-cols-2">
        <Panel title="Sample event" :icon="FlaskIcon">
          <template #actions>
            <Button variant="secondary" size="sm" :loading="trying" @click="tryRules">Run</Button>
          </template>
          <div class="flex flex-col gap-3">
            <p class="text-sm text-(--ui-text-muted)">Runs through the settings on the other tabs, saved or not. Nothing is stored.</p>
            <UTextarea v-model="sample" :rows="14" autoresize :maxrows="30" class="w-full font-mono text-xs" aria-label="Sample event" />
          </div>
        </Panel>
        <Panel title="What would be stored" :icon="ArrowUpRight01Icon">
          <p v-if="previewError" class="text-sm text-(--ui-error)">{{ previewError }}</p>
          <p v-else-if="!preview" class="text-sm text-(--ui-text-muted)">Press Run to see what ingest would keep from the sample.</p>
          <p v-else-if="!preview.kept" class="text-sm text-(--ui-warning)">This event would be dropped.</p>
          <dl v-else-if="preview.stored" class="flex flex-col gap-1 text-xs">
            <div v-for="[label, value] in [['Service', preview.stored.service], ['Level', preview.stored.level], ['Message', preview.stored.message], ['Error', preview.stored.error]].filter(([, v]) => v)" :key="label" class="flex gap-2">
              <dt class="w-24 shrink-0 text-(--ui-text-muted)">{{ label }}</dt>
              <dd class="min-w-0 break-words font-mono">{{ value }}</dd>
            </div>
            <div v-if="preview.stored.sampleInterval > 1" class="flex gap-2">
              <dt class="w-24 shrink-0 text-(--ui-text-muted)">Sampled</dt>
              <dd>Counts as <span class="font-mono tabular-nums">{{ preview.stored.sampleInterval }}</span> events</dd>
            </div>
            <div v-for="(value, key) in preview.stored.attributes" :key="key" class="flex gap-2">
              <dt class="w-24 shrink-0 truncate text-(--ui-text-muted)" :title="String(key)">{{ key }}</dt>
              <dd class="min-w-0 break-words font-mono">{{ value }}</dd>
            </div>
          </dl>
        </Panel>
      </PanelGrid>
    </template>

    <UModal v-model:open="deleteOpen" :title="`Delete ${slug}?`" :icon="AlertCircleIcon">
      <template #body>
        <p class="text-sm text-(--ui-text-muted)">
          Its settings and rules are deleted. Events already stored stay. The next event sent to {{ slug }} creates it again, with secret scrubbing enabled and no rules.
        </p>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <Button variant="secondary" @click="deleteOpen = false">Cancel</Button>
          <Button variant="destructive" :loading="busy" @click="confirmDelete">Delete</Button>
        </div>
      </template>
    </UModal>
  </div>
</template>
