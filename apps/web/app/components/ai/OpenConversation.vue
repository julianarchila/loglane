<script setup lang="ts">
import { Button } from "~/components/ui/button";
import { Icon } from "~/components/ui/icon";
import { useReadOnly } from "~/composables/useReadOnly";
import { eventsConversation, threadPath } from "~/utils/ai";
import { MessageSquareTextIcon } from "~/utils/icons";
import type { TelemetryEvent } from "~/utils/telemetry/results";

// From events in the Explorer or a trace to the conversation they belong to, in Agents. Draws nothing for events of
// anything else, on a public snapshot, or on the conversation's own page.
const props = defineProps<{ events: TelemetryEvent[] }>();
const readOnly = useReadOnly();
const route = useRoute();
const wp = useWorkspacePath();
const target = computed(() => (readOnly || route.path.includes("/agents/conversations/") ? null : eventsConversation(props.events)));
</script>

<template>
  <Button v-if="target" variant="ghost" size="sm" class="text-(--ui-text-muted) hover:text-(--ui-text)" :to="wp(threadPath(target))"><Icon :icon="MessageSquareTextIcon" />Conversation</Button>
</template>
