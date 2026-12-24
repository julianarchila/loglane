<script setup lang="ts">
import { zoneLabel } from "~/utils/timezone";
import Quantity from "~/components/Quantity.vue";
import { Icon } from "~/components/ui/icon";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { AlertCircleIcon } from "~/utils/icons";
import RequestLogs from "../RequestLogs.vue";
import SpanLogo from "./SpanLogo.vue";
import AiSpanTab from "~/components/ai/AiSpanTab.vue";
import { useReadOnly } from "~/composables/useReadOnly";
import JsonObject from "~/components/JsonObject.vue";
import { eventDocument, formatDuration } from "~/utils/telemetry/results";
import type { WaterfallSpan } from "~/utils/telemetry/trace-waterfall";

// `showTitle` puts the span's title row above its details; `titleOnly` draws that row alone, large, for
// the header of the span panel.
const props = defineProps<{ span: WaterfallSpan; showTitle?: boolean; titleOnly?: boolean }>();

// A model call, an agent or a tool: ingest marked it. A public snapshot has no session to read its messages with.
const readOnly = useReadOnly();
const aiTrace = computed(() => (!readOnly && eventDocument(props.span.event)["$ai.kind"] ? (props.span.event.$metadata.traceId ?? null) : null));
type Tab = "messages" | "attributes" | "logs";
const first = (): Tab => (aiTrace.value ? "messages" : "attributes");
const tab = ref<Tab>(first());
watch(
  () => props.span.id,
  () => {
    tab.value = first();
  },
);
</script>

<template>
  <div v-if="titleOnly" class="flex min-w-0 items-center gap-2.5">
    <SpanLogo :logo="span.identity.logo" size="md" />
    <span v-if="span.identity.prefix" class="shrink-0 text-lg font-semibold text-(--ui-text-muted)">{{ span.identity.prefix }}</span>
    <h2 class="truncate text-lg font-semibold tracking-tight text-(--ui-text-highlighted)" :title="span.identity.name">{{ span.identity.name }}</h2>
  </div>
  <div v-else class="flex flex-col gap-4 text-xs">
    <div v-if="showTitle" class="flex min-w-0 items-center gap-2.5">
      <SpanLogo :logo="span.identity.logo" size="md" />
      <span v-if="span.identity.prefix" class="shrink-0 text-lg font-semibold text-(--ui-text-muted)">{{ span.identity.prefix }}</span>
      <span class="truncate text-lg font-semibold tracking-tight text-(--ui-text-highlighted)">{{ span.identity.name }}</span>
    </div>
    <dl class="flex flex-wrap gap-x-10 gap-y-2">
      <div>
        <dt class="text-(--ui-text-muted)">Start ({{ zoneLabel() }})</dt>
        <dd class="mt-0.5 font-mono text-(--ui-text-highlighted)"><Timestamp :date="span.startMs" format="precise" /></dd>
      </div>
      <div>
        <dt class="text-(--ui-text-muted)">End ({{ zoneLabel() }})</dt>
        <dd class="mt-0.5 font-mono text-(--ui-text-highlighted)"><Timestamp :date="span.endMs" format="precise" /></dd>
      </div>
      <div>
        <dt class="text-(--ui-text-muted)">Duration</dt>
        <dd class="mt-0.5 font-mono text-(--ui-text-highlighted)"><Quantity :text="formatDuration(span.durationMs)" /></dd>
      </div>
      <div v-if="span.service">
        <dt class="text-(--ui-text-muted)">Service</dt>
        <dd class="mt-0.5 font-mono text-(--ui-text-highlighted)">{{ span.service }}</dd>
      </div>
    </dl>
    <p v-if="span.identity.detail" class="break-all font-mono text-(--ui-text-muted)">{{ span.identity.detail }}</p>
    <div v-if="span.error" class="flex items-start gap-2 rounded-md border border-(--ui-error)/30 bg-(--ui-error)/8 px-3 py-2 text-(--ui-error)">
      <Icon :icon="AlertCircleIcon" class="mt-px size-3.5 shrink-0" />
      <span class="whitespace-pre-wrap break-all font-mono">{{ span.error }}</span>
    </div>
    <Tabs :model-value="tab" @update:model-value="(value) => (tab = value as Tab)">
      <TabsList>
        <TabsTrigger v-if="aiTrace" value="messages">Messages</TabsTrigger>
        <TabsTrigger value="attributes">Attributes</TabsTrigger>
        <TabsTrigger value="logs">Logs ({{ span.logs.length }})</TabsTrigger>
      </TabsList>
    </Tabs>
    <AiSpanTab v-if="tab === 'messages' && aiTrace" :trace-id="aiTrace" :span-id="span.id" />
    <JsonObject v-else-if="tab === 'attributes'" :data="eventDocument(span.event)" />
    <!-- The same logs table as a request's details: a row per log, opened to the whole event. -->
    <RequestLogs v-else-if="span.logs.length" :events="span.logs" />
    <p v-else class="text-(--ui-text-muted)">This span has no logs.</p>
  </div>
</template>
