<script setup lang="ts">
import Quantity from "~/components/Quantity.vue";
import { Button } from "~/components/ui/button";
import { Icon } from "~/components/ui/icon";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import ShareModal from "~/components/snapshots/ShareModal.vue";
import { ArrowDown01Icon, CameraIcon, Clock01Icon, HashIcon, Link01Icon, ListTreeIcon, ScrollTextIcon, ServerIcon, Share08Icon, Timer02Icon } from "~/utils/icons";
import { requestShareTarget } from "~/utils/share-targets";
import { useReadOnly } from "~/composables/useReadOnly";
import OpenConversation from "~/components/ai/OpenConversation.vue";
import RequestLogs from "./RequestLogs.vue";
import TraceBody from "./trace/TraceBody.vue";
import { formatDuration, type InvocationRow } from "~/utils/telemetry/results";
import { useTracePanel } from "~/composables/useTracePanel";
import { traceRefPath } from "~/utils/trace-panel";
const wp = useWorkspacePath();

const props = defineProps<{ request: InvocationRow }>();

const logs = computed(() => props.request.events.filter((event) => event.$metadata.type !== "span"));
const spans = computed(() => props.request.events.filter((event) => event.$metadata.type === "span"));
const traceId = computed(() => props.request.events.find((event) => event.$metadata.traceId)?.$metadata.traceId ?? null);
const tab = ref(logs.value.length ? "logs" : "trace");
// "Open trace" shows the request's trace in the app's trace panel; cmd or ctrl click opens its page in a new tab.
const traceRef = computed(() => (traceId.value ? { traceId: traceId.value, at: spans.value[0]?.$metadata.startTime ?? props.request.timestamp } : null));
const { onTraceLinkClick } = useTracePanel();

// Share: a link to the request in Explorer, or a snapshot of its events. The window is taken when the
// menu item is picked, so it never ends in the future.
const readOnly = useReadOnly();
const toast = useToast();
const shareOpen = ref(false);
const shareTarget = shallowRef(requestShareTarget(props.request));
const shareMenu = [
  [
    {
      label: "Copy link",
      icon: Link01Icon,
      onSelect: async () => {
        const target = requestShareTarget(props.request);
        if (target.kind !== "request") return;
        await navigator.clipboard.writeText(new URL(wp(target.link), window.location.origin).toString());
        toast.add({ title: "Copied a link to this request" });
      },
    },
    {
      label: "Create snapshot…",
      icon: CameraIcon,
      onSelect: () => {
        shareTarget.value = requestShareTarget(props.request);
        shareOpen.value = true;
      },
    },
  ],
];
</script>

<template>
  <div class="flex flex-col gap-3 px-2 pt-1 pb-3">
    <div class="flex items-start justify-between gap-4">
      <div class="flex min-w-0 items-stretch gap-2.5">
        <span class="w-0.5 shrink-0 rounded-full" :class="request.failed ? 'bg-(--ui-error)' : 'bg-(--ui-success)'" />
        <div class="min-w-0">
          <p class="truncate text-sm text-(--ui-text-highlighted)">{{ request.entry || request.service }}</p>
          <p class="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-(--ui-text-muted)">
            <MetaItem :icon="Clock01Icon"><Timestamp :date="request.timestamp" with-zone /></MetaItem>
            <MetaItem v-if="request.entry" :icon="ServerIcon">{{ request.service }}</MetaItem>
            <MetaItem v-if="request.duration !== undefined" :icon="Timer02Icon" mono><Quantity :text="formatDuration(request.duration)" /></MetaItem>
            <MetaItem :icon="ScrollTextIcon"><span class="font-mono tabular-nums">{{ request.events.length }}</span> {{ request.events.length === 1 ? "event" : "events" }}</MetaItem>
            <MetaItem :icon="HashIcon" mono><span class="truncate">{{ request.requestId }}</span></MetaItem>
          </p>
        </div>
      </div>
      <div v-if="!readOnly" class="flex shrink-0 items-center gap-1">
        <OpenConversation :events="request.events" />
        <UDropdownMenu :items="shareMenu" :content="{ align: 'end' }">
          <Button variant="ghost" size="sm"><Icon :icon="Share08Icon" />Share<Icon :icon="ArrowDown01Icon" class="text-(--ui-text-muted)" /></Button>
        </UDropdownMenu>
        <Button v-if="traceRef" variant="ghost" size="sm" as-child>
          <a :href="wp(traceRefPath(traceRef))" @click="onTraceLinkClick($event, traceRef)">Open trace</a>
        </Button>
      </div>
    </div>
    <ShareModal v-if="!readOnly" v-model:open="shareOpen" :target="shareTarget" :default-title="request.entry || `Request ${request.requestId}`" />
    <Tabs v-model="tab">
      <TabsList>
        <TabsTrigger value="logs"><Icon :icon="ScrollTextIcon" />Logs <span class="font-mono tabular-nums text-(--ui-text-muted)">{{ logs.length }}</span></TabsTrigger>
        <TabsTrigger value="trace" :disabled="!spans.length"><Icon :icon="ListTreeIcon" />Trace <span class="font-mono tabular-nums text-(--ui-text-muted)">{{ spans.length }}</span></TabsTrigger>
      </TabsList>
      <TabsContent value="logs" class="pt-3">
        <RequestLogs v-if="logs.length" :events="logs" />
        <p v-else class="px-1 py-4 text-xs text-(--ui-text-muted)">This request has no logs. Its spans are in the Trace tab.</p>
      </TabsContent>
      <TabsContent value="trace" class="pt-3">
        <TraceBody :events="request.events" :loading="false" :failed="false" :truncated="false" view="timeline" />
      </TabsContent>
    </Tabs>
  </div>
</template>
