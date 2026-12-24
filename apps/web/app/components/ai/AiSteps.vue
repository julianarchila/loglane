<script setup lang="ts">
import AiContent from "~/components/ai/AiContent.vue";
import AiToolDetails from "~/components/ai/AiToolDetails.vue";
import ToolLogo from "~/components/ai/ToolLogo.vue";
import { Button } from "~/components/ui/button";
import { Icon } from "~/components/ui/icon";
import { type AiSpanInfo, argumentsText, formatCost, type StepView, type ThreadBlock } from "~/utils/ai";
import { AlertCircleIcon, BrainIcon, ChevronRightIcon, TextAlignLeftIcon } from "~/utils/icons";
import { formatMs } from "~/utils/services-types";

// What the agent did between two messages, in one group: a line that sums it up, and a row per step. A few steps are
// shown at once; more wait for a click.
const props = defineProps<{ block: Extract<ThreadBlock, { type: "steps" }> }>();
const emit = defineEmits<{ span: [span: AiSpanInfo] }>();
const FEW = 3;
const open = ref(props.block.steps.length <= FEW);
const opened = ref(new Set<string>());
function toggle(key: string) {
  const next = new Set(opened.value);
  if (!next.delete(key)) next.add(key);
  opened.value = next;
}
const TOOLS = 3;
const summary = computed(() => {
  const { tools } = props.block;
  const named = tools.slice(0, TOOLS).map((tool) => (tool.count > 1 ? `${tool.name} ×${tool.count}` : tool.name));
  return [...named, ...(tools.length > TOOLS ? [`${tools.length - TOOLS} more`] : [])].join(", ");
});
const spanOf = (step: StepView) => (step.type === "failure" ? step.span : step.part.type === "tool_call" ? step.part.span : step.call);
const errorOf = (step: StepView) => (step.type === "failure" ? step.span.error : step.part.type === "tool_call" ? step.part.span?.error : undefined);
const title = (step: StepView) =>
  step.type === "failure"
    ? `${step.span.tool ?? step.span.model ?? step.span.name} ${step.recovered ? "failed, then worked" : "failed"}`
    : step.part.type === "tool_call"
      ? step.part.name
      : step.part.type === "reasoning"
        ? "Reasoning"
        : `Result${step.part.type === "tool_result" && step.part.name ? ` of ${step.part.name}` : ""}`;
const detail = (step: StepView) => {
  const error = errorOf(step);
  if (error) return error;
  if (step.type === "failure") return "";
  if (step.part.type === "tool_call") return argumentsText(step.part.arguments);
  return step.part.type === "reasoning" ? step.part.text.replace(/\s+/g, " ").slice(0, 200) : step.part.type === "tool_result" ? argumentsText(step.part.result) : "";
};
const toolOf = (step: StepView) => (step.type === "failure" ? step.span.tool : step.part.type === "tool_call" || step.part.type === "tool_result" ? step.part.name : null);
const isLasting = (step: StepView) => !!errorOf(step) && !(step.type === "failure" && step.recovered);
</script>

<template>
  <div class="w-full max-w-4xl min-w-0 overflow-hidden rounded-lg border border-(--ui-border) text-sm">
    <button type="button" class="flex h-9 w-full min-w-0 items-center gap-2.5 px-3 text-left text-(--ui-text-muted) hover:bg-(--ui-bg-hover)" :aria-expanded="open" @click="open = !open">
      <Icon :icon="ChevronRightIcon" class="size-3.5 shrink-0 transition-transform" :class="open && 'rotate-90'" />
      <span class="shrink-0 font-medium text-(--ui-text)">{{ block.steps.length }} {{ block.steps.length === 1 ? "step" : "steps" }}</span>
      <span class="min-w-0 flex-1 truncate">{{ summary }}</span>
      <span v-if="block.failed" class="flex shrink-0 items-center gap-1.5"><Icon :icon="AlertCircleIcon" class="size-3.5 text-(--ui-error)" />{{ block.failed === block.steps.length ? "Failed" : `${block.failed} failed` }}</span>
      <span v-if="block.cost" class="shrink-0 tabular-nums">{{ formatCost(block.cost) }}</span>
      <span v-if="block.durationMs" class="shrink-0 tabular-nums">{{ formatMs(block.durationMs) }}</span>
    </button>
    <!-- Drawn once opened: a long run holds many of them. -->
    <ul v-if="open" class="max-h-[32rem] divide-y divide-(--ui-border) overflow-y-auto border-t border-(--ui-border)">
      <li v-for="step in block.steps" :key="step.key">
        <button type="button" class="flex h-9 w-full min-w-0 items-center gap-2.5 px-3 text-left hover:bg-(--ui-bg-hover)" :aria-expanded="opened.has(step.key)" @click="toggle(step.key)">
          <Icon v-if="isLasting(step)" :icon="AlertCircleIcon" class="size-3.5 shrink-0 text-(--ui-error)" />
          <Icon v-else-if="step.type === 'part' && step.part.type === 'reasoning'" :icon="BrainIcon" class="size-3.5 shrink-0 text-(--ui-text-muted)" />
          <ToolLogo v-else :tool="toolOf(step)" class="size-3.5 shrink-0" />
          <span class="max-w-[50%] shrink-0 truncate font-medium text-(--ui-text-highlighted)">{{ title(step) }}</span>
          <span class="min-w-0 flex-1 truncate text-(--ui-text-muted)">{{ detail(step) }}</span>
          <span v-if="spanOf(step) && toolOf(step)" class="shrink-0 tabular-nums text-(--ui-text-muted)">{{ formatMs(spanOf(step)?.durationMs) }}</span>
          <Icon :icon="ChevronRightIcon" class="size-3.5 shrink-0 text-(--ui-text-dimmed) transition-transform" :class="opened.has(step.key) && 'rotate-90'" />
        </button>
        <div v-if="opened.has(step.key)" class="flex flex-col gap-3 border-t border-(--ui-border) bg-(--ui-bg-muted)/40 p-3">
          <AiContent v-if="step.type === 'failure'" :text="step.span.error ?? ''" />
          <AiToolDetails v-else-if="step.part.type === 'tool_call'" :call="step.part" />
          <p v-else-if="step.part.type === 'reasoning'" class="whitespace-pre-wrap break-words leading-6 text-(--ui-text)">{{ step.part.text }}</p>
          <AiContent v-else-if="step.part.type === 'tool_result'" :text="step.part.result" />
          <Button v-if="spanOf(step)" variant="ghost" size="sm" class="-ml-1 self-start text-(--ui-text-muted)" @click="emit('span', spanOf(step)!)"><Icon :icon="TextAlignLeftIcon" />Show in the timeline</Button>
        </div>
      </li>
    </ul>
  </div>
</template>
