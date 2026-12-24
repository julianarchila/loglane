<script setup lang="ts">
import { alertScheduleProblem } from "@loglane/core/alert-schedule";
import ModalSteps from "~/components/ModalSteps.vue";
import RuleConditionForm from "~/components/alerts/RuleConditionForm.vue";
import RuleDetailsForm from "~/components/alerts/RuleDetailsForm.vue";
import RulePreview from "~/components/alerts/RulePreview.vue";
import TelemetryExplorer from "~/components/telemetry/TelemetryExplorer.vue";
import { Button } from "~/components/ui/button";
import { Icon } from "~/components/ui/icon";
import { useAlertsApi } from "~/composables/api/alerts";
import { useSettings } from "~/composables/useSettings";
import { getApiError } from "~/utils/api-types";
import { type Destination, defaultRuleDraft, type RuleDraft } from "~/utils/alerts-types";
import { ArrowLeftIcon } from "~/utils/icons";
import { calculationLabel, canShowOnDashboard, defaultExplorerQuery, type ExplorerQuery } from "~/utils/telemetry/query";
const wp = useWorkspacePath();

// A new alert rule, one step at a time: what to measure, when it breaches, what it is called and who hears
// about it, then one check run now before it is created. Earlier steps stay one click away in the
// indicator; later ones open once the steps before them are complete.
const open = defineModel<boolean>("open", { required: true });
const props = defineProps<{
  initialQuery?: ExplorerQuery | null /** A ready-made rule to start from. */;
  initialDraft?: RuleDraft | null /** Stay on this page once the rule is made. */;
  stay?: boolean;
}>();

const api = useAlertsApi();
const toast = useToast();
const { settings, load: loadSettings } = useSettings();

const STEPS = [
  { id: "query", label: "Query", hint: "What to measure" },
  { id: "condition", label: "Condition", hint: "When it breaches" },
  { id: "details", label: "Details", hint: "Name and notifications" },
  { id: "preview", label: "Preview", hint: "Check it now" },
] as const;
type Step = (typeof STEPS)[number]["id"];

const startQuery = (): ExplorerQuery => {
  const query = props.initialDraft?.query ?? props.initialQuery ?? defaultExplorerQuery();
  return { ...query, view: "calculations", calculations: query.calculations.length ? query.calculations : [{ operator: "count" }] };
};

const step = ref<Step>("query");
const startDraft = (): RuleDraft => ({ ...defaultRuleDraft(startQuery()), ...props.initialDraft, query: startQuery() });
const draft = ref<RuleDraft>(startDraft());
const query = ref<ExplorerQuery>(startQuery());
const explorer = ref<{ draft: ExplorerQuery } | null>(null);
const session = ref(0);
const destinations = ref<Destination[] | null>(null);
const creating = ref(false);

// Every opening starts over.
// Each opening remounts the window, so it lands on top of a side panel it is opened from (see ResizableSlideover).
const mountKey = ref(0);
watch(
  open,
  (now, before) => {
    if (now && !before) mountKey.value++;
  },
  { flush: "sync" },
);
watch(open, (isOpen) => {
  if (!isOpen) return;
  // A ready-made rule is complete: what is left to decide is when it breaches.
  step.value = props.initialDraft ? "condition" : "query";
  draft.value = startDraft();
  query.value = startQuery();
  session.value += 1;
  void loadSettings();
  api.destinations
    .list()
    .then((result) => (destinations.value = result.destinations))
    .catch(() => (destinations.value = []));
});

// What the explorer holds now, run or not.
const currentQuery = computed(() => explorer.value?.draft ?? query.value);
const calculation = computed(() => (currentQuery.value.calculations[0] ? calculationLabel(currentQuery.value.calculations[0]) : "value"));

// Why a step cannot be left yet; null when it is complete.
const problems = computed<Record<Step, string | null>>(() => ({
  query: !canShowOnDashboard(currentQuery.value)
    ? "The query needs a calculation with every field filled in."
    : currentQuery.value.calculations[0]?.operator === "heatmap"
      ? "A heatmap has no single value to alert on: use a percentile of the key."
      : null,
  condition: !Number.isFinite(draft.value.threshold) ? "Enter a threshold." : alertScheduleProblem(draft.value),
  details: draft.value.name.trim() ? null : "Give the rule a name.",
  preview: null,
}));
const index = computed(() => STEPS.findIndex((item) => item.id === step.value));
const reachable = (at: number) => STEPS.slice(0, at).every((item) => !problems.value[item.id]);
const problem = computed(() => problems.value[step.value]);

function go(at: number) {
  const target = STEPS[at];
  if (!target || !reachable(at)) return;
  // The rule keeps the explorer's draft as it stands when the query step is left.
  if (step.value === "query") draft.value = { ...draft.value, query: JSON.parse(JSON.stringify(currentQuery.value)) };
  step.value = target.id;
}

async function create() {
  if (STEPS.some((item) => problems.value[item.id])) return;
  creating.value = true;
  try {
    const created = await api.rules.create({ ...draft.value, name: draft.value.name.trim(), query: JSON.parse(JSON.stringify(currentQuery.value)) });
    toast.add({
      title: "Rule created",
      description: `Checked every ${created.evaluationIntervalMinutes === 1 ? "minute" : `${created.evaluationIntervalMinutes} minutes`} from now on.`,
      actions: props.stay ? [{ label: "Open the rule", onClick: () => void navigateTo(wp(`/settings/alert-rules/${created.id}`)) }] : undefined,
    });
    open.value = false;
    if (!props.stay) await navigateTo(wp(`/settings/alert-rules/${created.id}`));
  } catch (error) {
    toast.add({ title: getApiError("Loglane could not create the rule.", error).message, color: "error" });
  } finally {
    creating.value = false;
  }
}
</script>

<template>
  <UModal :key="mountKey" v-model:open="open" title="New alert rule" :ui="{ content: 'sm:max-w-6xl h-[min(56rem,92vh)] flex flex-col', body: 'flex min-h-0 flex-1 flex-col p-0 sm:p-0', footer: 'justify-between' }">
    <template #header>
      <ModalSteps :title="initialDraft?.name ? `New alert rule: ${initialDraft.name}` : 'New alert rule'" :steps="STEPS" :index="index" :reachable="reachable" @go="go" @close="open = false" />
    </template>

    <template #body>
      <!-- The query step stays mounted, so its unrun edits survive going back and forth. -->
      <div v-show="step === 'query'" class="flex min-h-0 flex-1 flex-col">
        <p class="shrink-0 border-b border-(--ui-border) px-4 py-2.5 text-sm text-(--ui-text-muted) sm:px-6">
          Build the calculation to watch. The first one is alerted on; a group-by checks each group on its own (up to 50).
        </p>
        <div class="flex min-h-0 flex-1 flex-col overflow-hidden">
          <TelemetryExplorer :key="session" ref="explorer" v-model:query="query" standalone :views="['calculations']" :max-days="settings?.maxQueryDays" />
        </div>
      </div>
      <div v-if="step === 'condition'" class="min-h-0 flex-1 overflow-y-auto">
        <RuleConditionForm v-model="draft" :calculation="calculation" />
      </div>
      <div v-if="step === 'details'" class="min-h-0 flex-1 overflow-y-auto">
        <RuleDetailsForm v-model="draft" :destinations="destinations" />
      </div>
      <div v-if="step === 'preview'" class="min-h-0 flex-1 overflow-y-auto">
        <RulePreview :draft="draft" :query="currentQuery" autorun />
      </div>
    </template>

    <template #footer>
      <Button variant="ghost" size="sm" :class="index === 0 && 'invisible'" @click="go(index - 1)"><Icon :icon="ArrowLeftIcon" />Back</Button>
      <div class="flex min-w-0 items-center gap-3">
        <p v-if="problem" class="min-w-0 truncate text-sm text-(--ui-text-muted)" :title="problem">{{ problem }}</p>
        <Button v-if="step !== 'preview'" size="sm" :variant="initialDraft ? 'secondary' : undefined" :disabled="!!problem" @click="go(index + 1)">Next: {{ STEPS[index + 1]?.label }}</Button>
        <Button v-if="step === 'preview' || initialDraft" size="sm" :disabled="STEPS.some((item) => problems[item.id])" :loading="creating" @click="create">Create rule</Button>
      </div>
    </template>
  </UModal>
</template>
