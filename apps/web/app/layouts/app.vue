<script setup lang="ts">
import { Icon } from "~/components/ui/icon";
import ResizeHandleBar from "~/components/ResizeHandleBar.vue";
import { SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH, useSidebarWidth } from "~/composables/useSidebarWidth";
import { Logo, type LogoName } from "@loglane/logos";
import {
  ActivityIcon,
  ArrowLeftIcon,
  BellIcon,
  BookmarkIcon,
  BugIcon,
  BuildingIcon,
  CameraIcon,
  ChartLineIcon,
  GaugeIcon,
  HeartPulseIcon,
  HistoryIcon,
  KeyIcon,
  LayersIcon,
  LayoutDashboardIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  MegaphoneIcon,
  NetworkIcon,
  PinIcon,
  RadarIcon,
  RadioIcon,
  ServerIcon,
  SettingsIcon,
  SirenIcon,
  UsersIcon,
  BotIcon,
  CoinsIcon,
} from "~/utils/icons";
import { useWorkspace, useWorkspacePath } from "~/composables/useWorkspace";
import { pathInWorkspace } from "~/utils/workspaces";
import SendDataModal from "~/components/telemetry/SendDataModal.vue";
import { auditTrailQuery } from "~/utils/audit";
import { encodeExplorerQuery } from "~/utils/telemetry/query";

const route = useRoute();
const sendDataOpen = useState("send-data-open", () => false);

// `query`: for a link into the Explorer with a query already set.
type NavItem = { label: string; icon?: string; logo?: LogoName; to: string; query?: Record<string, string>; active: () => boolean };

// Paths inside the workspace: the sidebar's links and checks leave the slug out, and wp() puts it back.
const wp = useWorkspacePath();
const { missing } = useWorkspace();
const here = computed(() => pathInWorkspace(route.path));

const main: NavItem[] = [
  // Traces are a tab of Explorer, and a trace's own page belongs to it too.
  { label: "Explorer", icon: ChartLineIcon, to: "/explore", active: () => here.value === "/explore" || here.value.startsWith("/traces") },
  { label: "Agents", icon: BotIcon, to: "/agents", active: () => here.value === "/agents" || here.value.startsWith("/agents/") },
  { label: "Services", icon: ServerIcon, to: "/services", active: () => here.value.startsWith("/services") },
  { label: "Service map", icon: NetworkIcon, to: "/service-map", active: () => here.value === "/service-map" },
  { label: "Metrics", icon: ActivityIcon, to: "/metrics", active: () => here.value === "/metrics" },
  { label: "Issues", icon: BugIcon, to: "/issues", active: () => here.value.startsWith("/issues") },
  { label: "Incidents", icon: SirenIcon, to: "/alerts", active: () => here.value === "/alerts" || here.value.startsWith("/alerts/incidents") },
  { label: "Status", icon: RadarIcon, to: "/status", active: () => here.value === "/status" },
  { label: "Dashboards", icon: LayoutDashboardIcon, to: "/dashboards", active: () => here.value.startsWith("/dashboards") },
  { label: "Markers", icon: PinIcon, to: "/markers", active: () => here.value.startsWith("/markers") },
  { label: "Queries", icon: BookmarkIcon, to: "/queries", active: () => here.value === "/queries" },
  { label: "MCP", logo: "Mcp", to: "/mcp-server", active: () => here.value === "/mcp-server" },
];
const settings: NavItem[] = [
  { label: "Workspace", icon: BuildingIcon, to: "/settings", active: () => here.value === "/settings" || here.value === "/settings/workspace" },
  { label: "Members", icon: UsersIcon, to: "/settings/members", active: () => here.value === "/settings/members" },
  { label: "Datasets", icon: LayersIcon, to: "/settings/datasets", active: () => here.value.startsWith("/settings/datasets") },
  { label: "Ingest tokens", icon: RadioIcon, to: "/settings/tokens", active: () => here.value === "/settings/tokens" },
  { label: "API keys", icon: KeyIcon, to: "/settings/api-keys", active: () => here.value === "/settings/api-keys" },
  { label: "Alert rules", icon: BellIcon, to: "/settings/alert-rules", active: () => here.value.startsWith("/settings/alert-rules") },
  { label: "Destinations", icon: MegaphoneIcon, to: "/settings/destinations", active: () => here.value === "/settings/destinations" },
  { label: "Model prices", icon: CoinsIcon, to: "/settings/model-prices", active: () => here.value === "/settings/model-prices" },
  { label: "Snapshots", icon: CameraIcon, to: "/settings/snapshots", active: () => here.value === "/settings/snapshots" },
  { label: "Heartbeats", icon: HeartPulseIcon, to: "/settings/heartbeats", active: () => here.value === "/settings/heartbeats" },
  { label: "Health", icon: GaugeIcon, to: "/settings/health", active: () => here.value === "/settings/health" },
  // The audit trail is not one of the datasets: this opens it in the Explorer.
  { label: "Audit log", icon: HistoryIcon, to: "/explore", query: { q: encodeExplorerQuery(auditTrailQuery()) }, active: () => false },
];

// Settings live behind one entry: in /settings the sidebar becomes the settings nav, with a way back to
// the page the user came from (in this workspace).
const inSettings = computed(() => here.value === "/settings" || here.value.startsWith("/settings/"));
const lastAppPath = useState<string>("last-app-path", () => "/explore");
watch(
  () => route.fullPath,
  () => {
    if (!inSettings.value && route.params.workspace) lastAppPath.value = pathInWorkspace(route.fullPath);
  },
  { immediate: true },
);
const mainWithSettings = computed<NavItem[]>(() => [...main, { label: "Settings", icon: SettingsIcon, to: "/settings", active: () => inSettings.value }]);
const navItems = computed(() => (inSettings.value ? settings : mainWithSettings.value));

const LINK = "flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] text-(--ui-text-muted) hover:bg-(--ui-bg-hover) hover:text-(--ui-text)";
const ACTIVE = "bg-(--ui-bg-hover) text-(--ui-text-highlighted)! font-medium";

const sidebar = useSidebarWidth();

// From md up, the page sits in a rounded frame inset from the window, and the sidebar lies on the raised fill around
// it. The frame's edge is drawn over its content, which paints up to the corners.
const FRAME =
  "md:relative md:m-(--frame-inset) md:overflow-hidden md:rounded-[20px] md:bg-(--ui-bg) md:after:pointer-events-none md:after:absolute md:after:inset-0 md:after:z-40 md:after:rounded-[inherit] md:after:shadow-[inset_0_0_0_1px_var(--pl-line)]";
</script>

<template>
  <!-- A workspace URL that is not one of the person's workspaces: the not-found state, without the nav. -->
  <div v-if="missing" class="contents"><slot /></div>
  <div v-else class="isolate flex h-dvh min-h-0 bg-(--ui-bg) md:bg-(--ui-bg-raised)">
    <aside v-if="!sidebar.collapsed.value" class="raised-surface relative flex shrink-0 flex-col pt-(--frame-inset) max-md:hidden" :style="{ width: `${sidebar.width.value}px` }" aria-label="Main">
      <!-- Drag the frame's left edge to resize; the width is remembered. Double click resets it. -->
      <div
        role="separator"
        tabindex="0"
        aria-label="Resize the sidebar"
        aria-orientation="vertical"
        :aria-valuemin="SIDEBAR_MIN_WIDTH"
        :aria-valuemax="SIDEBAR_MAX_WIDTH"
        :aria-valuenow="sidebar.width.value"
        :data-resizing="sidebar.resizing.value || undefined"
        class="group/handle absolute inset-y-0 -right-4 z-50 w-4 cursor-ew-resize touch-none select-none outline-none"
        @pointerdown.prevent="sidebar.startResize"
        @pointermove="sidebar.resize"
        @pointerup="sidebar.endResize"
        @pointercancel="sidebar.endResize"
        @lostpointercapture="sidebar.endResize"
        @keydown="sidebar.resizeWithKeyboard"
        @dblclick="sidebar.reset"
      >
        <ResizeHandleBar side="left" />
      </div>
      <div class="flex h-(--ui-header-height) shrink-0 items-center gap-2 pr-2.5 pl-4">
        <WorkspaceMenu class="mr-auto -ml-2" />
        <UTooltip text="Hide the sidebar">
          <UButton :icon="PanelLeftCloseIcon" color="neutral" variant="ghost" size="xs" aria-label="Hide the sidebar" class="text-(--ui-text-dimmed)" @click="sidebar.toggle" />
        </UTooltip>
      </div>
      <nav class="flex flex-1 flex-col gap-0.5 overflow-y-auto px-2.5 py-2">
        <template v-if="inSettings">
          <NuxtLink :to="wp(lastAppPath)" :class="[LINK, 'mb-2']"><Icon :icon="ArrowLeftIcon" class="size-4" />Back</NuxtLink>
          <p class="px-2.5 pb-1 text-xs font-medium text-(--ui-text-dimmed)">Settings</p>
        </template>
        <NuxtLink v-for="item in navItems" :key="item.label" :to="wp(item.query ? { path: item.to, query: item.query } : item.to)" :class="[LINK, item.active() && ACTIVE]">
          <Logo v-if="item.logo" :name="item.logo" class="size-4 shrink-0" /><Icon v-else-if="item.icon" :icon="item.icon" class="size-4" />{{ item.label }}
        </NuxtLink>
      </nav>
      <div class="p-2.5">
        <UserMenu />
      </div>
    </aside>
    <div class="flex min-h-0 min-w-0 flex-1 flex-col" :class="FRAME">
      <!-- A small screen gets the nav as a top bar. -->
      <header class="flex h-12 shrink-0 items-center gap-1 overflow-x-auto border-b border-(--ui-border) px-3 md:hidden">
        <WorkspaceMenu compact class="mr-1 shrink-0" />
        <NuxtLink v-if="inSettings" :to="wp(lastAppPath)" :class="[LINK, 'shrink-0']"><Icon :icon="ArrowLeftIcon" class="size-4" />Back</NuxtLink>
        <NuxtLink v-for="item in navItems" :key="item.label" :to="wp(item.query ? { path: item.to, query: item.query } : item.to)" :class="[LINK, 'shrink-0', item.active() && ACTIVE]">{{ item.label }}</NuxtLink>
      </header>
      <!-- Pages run edge to edge: no padding here, so a page's panels touch the frame's edge. -->
      <main class="flex min-h-0 min-w-0 flex-1 flex-col">
        <AppBreadcrumbs>
          <template v-if="sidebar.collapsed.value" #start>
            <UTooltip text="Show the sidebar">
              <UButton :icon="PanelLeftOpenIcon" color="neutral" variant="ghost" size="xs" aria-label="Show the sidebar" class="-ml-1.5 text-(--ui-text-muted) max-md:hidden" @click="sidebar.toggle" />
            </UTooltip>
          </template>
        </AppBreadcrumbs>
        <slot />
      </main>
    </div>
    <SendDataModal v-model:open="sendDataOpen" />
    <MarkersMarkerPanelHost />
    <TelemetryTracePanelHost />
    <ConfirmHost />
  </div>
</template>
