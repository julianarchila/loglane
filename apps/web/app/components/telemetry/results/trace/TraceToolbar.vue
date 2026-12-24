<script setup lang="ts">
import OpenConversation from "~/components/ai/OpenConversation.vue";
import { Button } from "~/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "~/components/ui/dropdown-menu";
import { Icon } from "~/components/ui/icon";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import ShareModal from "~/components/snapshots/ShareModal.vue";
import { ArrowDown01Icon, ArrowUpRight01Icon, CameraIcon, Copy01Icon, HierarchyIcon, Image01Icon, Link01Icon, RefreshIcon, Share08Icon, TextAlignLeftIcon } from "~/utils/icons";
import { useScreenshot } from "~/composables/useScreenshot";
import { type TelemetryEvent, type TelemetryTrace, traceEntry } from "~/utils/telemetry/results";
import { traceShareTarget } from "~/utils/share-targets";
import { tracePagePath } from "~/utils/telemetry/trace-waterfall";
import { wantsNewTab } from "~/utils/table-rows";
const wp = useWorkspacePath();

const props = defineProps<{
  trace: TelemetryTrace;
  events: TelemetryEvent[];
  loading: boolean;
  capture: () => HTMLElement | null;
  showOpen?: boolean;
  /** Inside a panel whose header already shares and opens the trace: only refresh and the view switch. */
  compact?: boolean;
  /** The trace page: Share moves into the breadcrumb bar at the top of the page. */
  shareInBreadcrumb?: boolean;
}>();
// `open`: a plain click on Open, for the caller to show the trace in the trace panel. A cmd, ctrl or shift
// click stays a link to the trace's page, in a new tab.
const emit = defineEmits<{ refresh: []; open: [] }>();
function onOpen(event: MouseEvent) {
  if (wantsNewTab(event)) return;
  event.preventDefault();
  emit("open");
}
const view = defineModel<"timeline" | "diagram">("view", { required: true });

const toast = useToast();
const { copy } = useClipboard();
const { capture: screenshot } = useScreenshot();

const pagePath = computed(() => wp(tracePagePath(props.trace)));

async function copyJson() {
  await copy(JSON.stringify(props.events, null, 2));
  toast.add({ title: "Copied the trace as JSON" });
}

async function copyUrl() {
  await copy(`${window.location.origin}${pagePath.value}`);
  toast.add({ title: "Copied a link to this trace" });
}

// Share: the live trace's link, or a snapshot of its spans.
const shareOpen = ref(false);
const shareTarget = computed(() => traceShareTarget(props.trace));
const shareTitle = computed(() => props.trace.rootSpanName || traceEntry(props.trace));

async function downloadPng() {
  const element = props.capture();
  if (!element) return;
  await screenshot(element, {
    fileName: `trace-${props.trace.traceId}`,
    shouldDownload: true,
    backgroundColor: getComputedStyle(document.body).backgroundColor,
    pixelRatio: 2,
    filter: (node) => !(node instanceof HTMLElement && node.dataset.screenshotSkip !== undefined),
  }).catch(() => toast.add({ title: "Loglane could not make the image", color: "error" }));
}
</script>

<template>
  <div class="flex items-center gap-2" data-screenshot-skip>
    <OpenConversation :events="events" />
    <Button v-if="showOpen" variant="ghost" size="sm" as-child>
      <a :href="pagePath" @click="onOpen"><Icon :icon="ArrowUpRight01Icon" />Open</a>
    </Button>
    <!-- On the trace page, Share sits in the top bar beside the breadcrumb, as on every page that can be shared. -->
    <Teleport v-if="!compact" to="#breadcrumb-actions" defer :disabled="!shareInBreadcrumb">
      <DropdownMenu>
        <DropdownMenuTrigger as-child>
          <Button :variant="shareInBreadcrumb ? 'ghost' : 'secondary'" size="sm">
            <Icon :icon="Share08Icon" />
            Share
            <Icon :icon="ArrowDown01Icon" class="text-(--ui-text-muted)" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem @select="copyUrl">
            <Icon :icon="Link01Icon" />
            Copy link
          </DropdownMenuItem>
          <DropdownMenuItem :disabled="!events.length" @select="shareOpen = true">
            <Icon :icon="CameraIcon" />
            Create snapshot…
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem :disabled="!events.length" @select="copyJson">
            <Icon :icon="Copy01Icon" />
            Copy JSON
          </DropdownMenuItem>
          <DropdownMenuItem :disabled="!events.length" @select="downloadPng">
            <Icon :icon="Image01Icon" />
            Download as PNG
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </Teleport>
    <ShareModal v-if="!compact" v-model:open="shareOpen" :target="shareTarget" :default-title="shareTitle" />
    <UTooltip v-if="compact" text="Refresh">
      <Button variant="ghost" size="icon-sm" aria-label="Refresh" :disabled="loading" @click="emit('refresh')">
        <Icon :icon="RefreshIcon" :class="{ 'animate-spin': loading }" />
      </Button>
    </UTooltip>
    <Button v-else variant="secondary" size="sm" :loading="loading" @click="emit('refresh')">
      <Icon :icon="RefreshIcon" />
      Refresh
    </Button>
    <Tabs :model-value="view" @update:model-value="(value) => (view = value === 'diagram' ? 'diagram' : 'timeline')">
      <TabsList>
        <TabsTrigger value="diagram"><Icon :icon="HierarchyIcon" />Diagram</TabsTrigger>
        <TabsTrigger value="timeline"><Icon :icon="TextAlignLeftIcon" />Timeline</TabsTrigger>
      </TabsList>
    </Tabs>
  </div>
</template>
