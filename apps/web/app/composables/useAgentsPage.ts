import { useSettings } from "~/composables/useSettings";
import { DEFAULT_RANGE } from "~/utils/telemetry/query";

/** What every page of the Agents section shares: the time range, kept from one page to the next, and a reload. */
export function useAgentsPage() {
  const { settings, load } = useSettings();
  onMounted(() => void load());
  const maxDays = computed(() => settings.value?.maxQueryDays);
  const { range, applyRange } = usePageTimeRange({ fallback: DEFAULT_RANGE, maxDays: () => maxDays.value });
  const reloads = ref(0);
  return { range, applyRange, maxDays, reloads, refresh: () => void reloads.value++ };
}
export type AgentsPage = ReturnType<typeof useAgentsPage>;
