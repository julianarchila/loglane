<script setup lang="ts">
import ConditionList from "~/components/status/ConditionList.vue";
import StatusText from "~/components/StatusText.vue";
import { Button } from "~/components/ui/button";
import { Icon } from "~/components/ui/icon";
import { useAlertsApi } from "~/composables/api/alerts";
import { ENDPOINT_STATUS_META, type EndpointResult, type EndpointTarget } from "~/utils/alerts-types";
import { getApiError } from "~/utils/api-types";
import { RadarIcon } from "~/utils/icons";

// Calls the endpoint once, as soon as it shows, and says how each condition went. Nothing is saved or sent.
const props = defineProps<{ target: EndpointTarget }>();

const api = useAlertsApi();
const result = ref<EndpointResult | null>(null);
const error = ref<string | null>(null);
const running = ref(false);

async function run() {
  running.value = true;
  error.value = null;
  try {
    result.value = await api.endpoints.test(props.target);
  } catch (failure) {
    result.value = null;
    error.value = getApiError("Loglane could not call the endpoint.", failure).message;
  } finally {
    running.value = false;
  }
}
onMounted(run);
</script>

<template>
  <Panel title="Preview" :icon="RadarIcon">
    <template #actions>
      <Button variant="secondary" size="xs" :loading="running" @click="run"><Icon icon="i-lucide-play" />{{ result || error ? "Run again" : "Check now" }}</Button>
    </template>
    <p v-if="error" class="text-sm text-(--ui-error)">{{ error }}</p>
    <p v-else-if="!result" class="text-sm text-(--ui-text-muted)">Checking…</p>
    <div v-else class="flex flex-col gap-4">
      <p class="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <StatusText :meta="ENDPOINT_STATUS_META[result.ok ? 'up' : 'down']" />
        <span class="font-mono text-xs text-(--ui-text-muted) tabular-nums">{{ result.status || "No response" }}</span>
        <span class="font-mono text-xs text-(--ui-text-muted) tabular-nums">{{ result.responseTimeMs }} ms</span>
      </p>
      <p v-if="result.error" class="text-sm break-words text-(--ui-error)">{{ result.error }}</p>
      <ConditionList :conditions="result.conditions" />
    </div>
  </Panel>
</template>
