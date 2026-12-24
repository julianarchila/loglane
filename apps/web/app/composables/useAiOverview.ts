import { useAiApi } from "~/composables/api/ai";
import type { AgentsPage } from "~/composables/useAgentsPage";
import type { AiOverview } from "~/utils/ai";

/** The totals and series of a page's range, read again when it changes. Null until they load, or when they do not: the page's own table says why. */
export function useAiOverview({ range, reloads }: AgentsPage) {
  const api = useAiApi();
  const overview = ref<AiOverview | null>(null);
  const loading = ref(true);
  let runId = 0;
  watch(
    [range, reloads],
    async () => {
      const id = ++runId;
      const next = await api.overview(range.value).catch(() => null);
      if (id !== runId) return;
      overview.value = next;
      loading.value = false;
    },
    { immediate: true, deep: true },
  );
  return { overview, loading };
}
