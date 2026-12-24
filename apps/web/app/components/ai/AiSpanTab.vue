<script setup lang="ts">
import type { AiMessage } from "@loglane/telemetry/ai";
import AiContent from "~/components/ai/AiContent.vue";
import ModelLogo from "~/components/ai/ModelLogo.vue";
import AiMessageParts from "~/components/ai/AiMessageParts.vue";
import Quantity from "~/components/Quantity.vue";
import { Button } from "~/components/ui/button";
import { Icon } from "~/components/ui/icon";
import { useAiApi } from "~/composables/api/ai";
import { type AiSpanDetail, formatCost, formatTokens, threadPath } from "~/utils/ai";
import { getApiError } from "~/utils/api-types";
import { MessageSquareTextIcon } from "~/utils/icons";
import { formatMs } from "~/utils/services-types";

// One AI span's prompt and reply in the trace panel, whole: the event itself holds only the start of long text.
const props = defineProps<{ traceId: string; spanId: string }>();
const wp = useWorkspacePath();
const route = useRoute();
const onConversation = computed(() => route.path.includes("/agents/conversations/"));
const api = useAiApi();
const detail = ref<AiSpanDetail | null>(null);
const failed = ref<string | null>(null);
watch(
  () => [props.traceId, props.spanId] as const,
  async ([traceId, spanId]) => {
    detail.value = null;
    failed.value = null;
    try {
      const found = await api.span(traceId, spanId);
      if (props.spanId === spanId) detail.value = found;
    } catch (error) {
      if (props.spanId === spanId) failed.value = getApiError("Loglane could not load the messages.", error).message;
    }
  },
  { immediate: true },
);

const ROLES: Record<AiMessage["role"], string> = { system: "System", user: "User", assistant: "Assistant", tool: "Tool" };
const sections = computed(() => {
  const exchange = detail.value?.exchange;
  if (!exchange) return [];
  return [
    { title: "Instructions", messages: exchange.system },
    { title: "Input", messages: exchange.input },
    { title: "Output", messages: exchange.output },
  ].filter((section) => section.messages.length);
});
const facts = computed(() => {
  const span = detail.value?.span;
  if (!span) return [];
  const usage = span.usage;
  return [
    { label: "Model", value: span.model },
    { label: "Tool", value: span.tool },
    { label: "Agent", value: span.agent },
    { label: "Cost", value: span.kind !== "model" ? undefined : span.costSource === "unpriced" ? "Unpriced" : formatCost(span.cost) },
    { label: "Input tokens", value: usage && `${formatTokens(usage.inputTokens)}${usage.cacheReadTokens ? ` (${formatTokens(usage.cacheReadTokens)} cached)` : ""}` },
    { label: "Output tokens", value: usage && formatTokens(usage.outputTokens) },
    { label: "First token", value: span.timeToFirstTokenMs === undefined ? undefined : formatMs(span.timeToFirstTokenMs) },
    { label: "Finish reason", value: span.finishReason },
  ].filter((fact): fact is { label: string; value: string } => Boolean(fact.value));
});
</script>

<template>
  <p v-if="failed" class="text-(--ui-error)">{{ failed }}</p>
  <div v-else-if="!detail" class="flex flex-col gap-2"><USkeleton v-for="n in 4" :key="n" class="h-5 w-full" /></div>
  <div v-else class="flex flex-col gap-5">
    <dl class="flex flex-wrap gap-x-8 gap-y-2">
      <div v-for="fact in facts" :key="fact.label">
        <dt class="text-(--ui-text-muted)">{{ fact.label }}</dt>
        <dd class="mt-0.5 flex items-center gap-1.5 font-mono text-(--ui-text-highlighted)"><ModelLogo v-if="fact.label === 'Model'" :model="detail.span.model" :provider="detail.span.provider" class="size-3.5 shrink-0" /><Quantity v-if="/^[$<\d]/.test(fact.value)" :text="fact.value" /><template v-else>{{ fact.value }}</template></dd>
      </div>
    </dl>
    <Button v-if="!onConversation" variant="secondary" size="sm" class="self-start" :to="wp(threadPath({ conversationId: detail.span.conversation ?? null, traceId }))"><Icon :icon="MessageSquareTextIcon" />Open conversation</Button>
    <p v-if="!detail.exchange" class="text-(--ui-text-muted)">The prompt and reply were not kept. The span had none, or its dataset does not store them.</p>
    <section v-if="detail.exchange?.arguments !== undefined">
      <h3 class="mb-2 font-medium text-(--ui-text-highlighted)">Arguments</h3>
      <AiContent :text="detail.exchange.arguments" empty="None" />
    </section>
    <section v-if="detail.exchange?.result !== undefined">
      <h3 class="mb-2 font-medium text-(--ui-text-highlighted)">Result</h3>
      <AiContent :text="detail.exchange.result" />
    </section>
    <section v-for="section in sections" :key="section.title">
      <h3 class="mb-2 font-medium text-(--ui-text-highlighted)">{{ section.title }}</h3>
      <div class="flex flex-col divide-y divide-(--ui-border) rounded-md border border-(--ui-border)">
        <div v-for="(message, index) in section.messages" :key="index" class="flex flex-col gap-1.5 px-3 py-2.5">
          <span class="text-(--ui-text-muted)">{{ ROLES[message.role] }}</span>
          <AiMessageParts :parts="message.parts" />
        </div>
      </div>
    </section>
    <p v-if="detail.span.truncated" class="text-(--ui-text-muted)">Some of this text was too long to keep whole.</p>
  </div>
</template>
