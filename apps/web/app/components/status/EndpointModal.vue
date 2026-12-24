<script setup lang="ts">
import ModalSteps from "~/components/ModalSteps.vue";
import ConditionBuilder from "~/components/status/ConditionBuilder.vue";
import EndpointDetailsForm from "~/components/status/EndpointDetailsForm.vue";
import EndpointPreview from "~/components/status/EndpointPreview.vue";
import { Button } from "~/components/ui/button";
import { Icon } from "~/components/ui/icon";
import { Input } from "~/components/ui/input";
import type { Destination, Endpoint, EndpointDraft } from "~/utils/alerts-types";
import { docsUrl } from "~/utils/docs";
import { conditionsProblem, detailsProblem, type EndpointForm, requestProblem, toDraft, toForm, toTarget } from "~/utils/endpoint-form";
import { ArrowLeftIcon, BookOpen01Icon, ListFilterIcon, RadarIcon } from "~/utils/icons";

// Creates or edits an endpoint in the steps of a new alert rule: what to call, what a good answer is, what it is
// called and who hears about it, then one check run now. Every step of a saved endpoint is complete, so
// editing goes straight to any of them and saves from there.
const props = defineProps<{ endpoint: Endpoint | null; groups: string[]; destinations: Destination[] | null; busy?: boolean }>();
const emit = defineEmits<{ submit: [draft: EndpointDraft] }>();
const open = defineModel<boolean>("open", { required: true });

const STEPS = [
  { id: "request", label: "Request", hint: "What to call" },
  { id: "conditions", label: "Conditions", hint: "What a good answer is" },
  { id: "details", label: "Details", hint: "Name, checks and notifications" },
  { id: "preview", label: "Preview", hint: "Check it now" },
] as const;
type Step = (typeof STEPS)[number]["id"];

const LABEL = "text-xs font-medium text-(--ui-text-muted)";
const methods = ["GET", "HEAD", "POST"].map((value) => ({ value, label: value }));

const step = ref<Step>("request");
const form = ref<EndpointForm>(toForm(null));

// Every opening starts over.
watch(open, (isOpen) => {
  if (!isOpen) return;
  step.value = "request";
  form.value = toForm(props.endpoint);
});

const timeout = computed({
  get: () => (Number.isFinite(form.value.timeoutSeconds) ? String(form.value.timeoutSeconds) : ""),
  set: (value: string | number) => {
    form.value.timeoutSeconds = value === "" ? Number.NaN : Number(value);
  },
});

// Why a step cannot be left yet; null when it is complete.
const problems = computed<Record<Step, string | null>>(() => ({
  request: requestProblem(form.value),
  conditions: conditionsProblem(form.value.conditions),
  details: detailsProblem(form.value),
  preview: null,
}));
const index = computed(() => STEPS.findIndex((item) => item.id === step.value));
const reachable = (at: number) => STEPS.slice(0, at).every((item) => !problems.value[item.id]);
// The step shown first, then any other that stops it from saving.
const problem = computed(() => problems.value[step.value] ?? (props.endpoint ? (STEPS.map((item) => problems.value[item.id]).find(Boolean) ?? null) : null));

function go(at: number) {
  const target = STEPS[at];
  if (target && reachable(at)) step.value = target.id;
}
function submit() {
  if (!STEPS.some((item) => problems.value[item.id])) emit("submit", toDraft(form.value));
}
const next = () => (step.value === "preview" ? submit() : go(index.value + 1));
</script>

<template>
  <UModal
    v-model:open="open"
    :title="endpoint ? `Edit “${endpoint.name}”` : 'New endpoint'"
    :ui="{ content: 'sm:max-w-4xl h-[min(42rem,92vh)] flex flex-col', body: 'flex min-h-0 flex-1 flex-col p-0 sm:p-0', footer: 'justify-between' }"
  >
    <template #header>
      <ModalSteps :title="endpoint ? `Edit “${endpoint.name}”` : 'New endpoint'" :steps="STEPS" :index="index" :reachable="reachable" @go="go" @close="open = false" />
    </template>

    <template #body>
      <form id="endpoint-modal" class="min-h-0 flex-1 overflow-y-auto" @submit.prevent="next">
        <Panel v-if="step === 'request'" title="Request" :icon="RadarIcon">
          <div class="flex flex-col gap-5">
            <div class="flex gap-3">
              <div class="flex flex-col gap-1.5">
                <label :class="LABEL" for="endpoint-method">Method</label>
                <USelect id="endpoint-method" v-model="form.method" :items="methods" class="w-24" />
              </div>
              <div class="flex min-w-0 flex-1 flex-col gap-1.5">
                <label :class="LABEL" for="endpoint-url">URL</label>
                <Input id="endpoint-url" v-model="form.url" maxlength="2048" placeholder="https://api.example.com/health" />
              </div>
            </div>
            <div class="flex flex-col gap-1.5">
              <label :class="LABEL" for="endpoint-timeout">Timeout (seconds)</label>
              <Input id="endpoint-timeout" v-model="timeout" type="number" min="1" max="30" class="w-24" />
            </div>
          </div>
        </Panel>
        <Panel v-if="step === 'conditions'" title="Conditions" :icon="ListFilterIcon">
          <template #actions>
            <Button variant="ghost" size="xs" as-child>
              <a :href="docsUrl('/monitor/status#conditions')" target="_blank" rel="noopener noreferrer"><Icon :icon="BookOpen01Icon" />How conditions work</a>
            </Button>
          </template>
          <ConditionBuilder v-model="form.conditions" v-model:combination="form.conditionCombination" />
        </Panel>
        <EndpointDetailsForm v-if="step === 'details'" v-model="form" :groups="groups" :destinations="destinations" />
        <EndpointPreview v-if="step === 'preview'" :target="toTarget(form)" />
      </form>
    </template>

    <template #footer>
      <Button variant="ghost" size="sm" :class="index === 0 && 'invisible'" @click="go(index - 1)"><Icon :icon="ArrowLeftIcon" />Back</Button>
      <div class="flex min-w-0 items-center gap-3">
        <p v-if="problem" class="min-w-0 truncate text-sm text-(--ui-text-muted)" :title="problem">{{ problem }}</p>
        <Button v-if="step !== 'preview'" type="submit" form="endpoint-modal" size="sm" :variant="endpoint ? 'secondary' : 'default'" :disabled="!!problems[step]">Next: {{ STEPS[index + 1]?.label }}</Button>
        <Button v-if="endpoint || step === 'preview'" size="sm" :loading="busy" :disabled="!!problem" @click="submit">{{ endpoint ? "Save" : "Create endpoint" }}</Button>
      </div>
    </template>
  </UModal>
</template>
