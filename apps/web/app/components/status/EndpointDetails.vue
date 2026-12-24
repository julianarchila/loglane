<script setup lang="ts">
import { describeCondition } from "@loglane/core/endpoint-condition-builder";
import CheckBars from "~/components/status/CheckBars.vue";
import ConditionList from "~/components/status/ConditionList.vue";
import Panel from "~/components/Panel.vue";
import StatusText from "~/components/StatusText.vue";
import Timestamp from "~/components/Timestamp.vue";
import { useAlertsApi } from "~/composables/api/alerts";
import { type Endpoint, type EndpointHour, formatSeconds, formatUptime, type Incident, incidentStatusMeta } from "~/utils/alerts-types";
import { getApiError } from "~/utils/api-types";

// An endpoint's panel: its uptime, response times, latest checks and the incidents it opened. Loads again
// whenever the list has a newer check.
const props = defineProps<{ endpoint: Endpoint }>();
const api = useAlertsApi();
const wp = useWorkspacePath();

const detail = ref<{ endpoint: Endpoint; hours: EndpointHour[] } | null>(null);
const incidents = ref<Incident[]>([]);
const failed = ref<string | null>(null);
let sequence = 0;

watch(
  () => [props.endpoint.id, props.endpoint.lastCheckedAt, props.endpoint.version] as const,
  async ([id], previous) => {
    const run = ++sequence;
    if (previous?.[0] !== id) {
      detail.value = null;
      incidents.value = [];
    }
    try {
      const [next, opened] = await Promise.all([api.endpoints.get(id), api.incidents.list({ sourceKind: "endpoint", sourceId: id, limit: 10 })]);
      if (run !== sequence) return;
      detail.value = next;
      incidents.value = opened;
      failed.value = null;
    } catch (error) {
      if (run === sequence) failed.value = getApiError("Loglane could not load the endpoint.", error).message;
    }
  },
  { immediate: true },
);

const results = computed(() => detail.value?.endpoint.results ?? props.endpoint.results);
const latest = computed(() => [...results.value].reverse().slice(0, 20));
const uptimes = computed(() => [
  { label: "24 hours", value: props.endpoint.uptime.day },
  { label: "7 days", value: props.endpoint.uptime.week },
  { label: "30 days", value: props.endpoint.uptime.month },
]);

// The average and slowest answers of the last 24 hours, from the hourly totals.
const responses = computed(() => {
  const since = (props.endpoint.lastCheckedAt ?? 0) - 24 * 3_600_000;
  const hours = (detail.value?.hours ?? []).filter((hour) => hour.hour > since && hour.avgResponseTimeMs !== null);
  if (!hours.length) return null;
  const checks = hours.reduce((sum, hour) => sum + hour.checks, 0);
  return {
    average: Math.round(hours.reduce((sum, hour) => sum + (hour.avgResponseTimeMs ?? 0) * hour.checks, 0) / checks),
    slowest: Math.max(...hours.map((hour) => hour.maxResponseTimeMs)),
  };
});
</script>

<template>
  <div class="flex flex-col divide-y divide-(--ui-border)">
    <p v-if="failed" class="bg-(--ui-error)/5 px-4 py-3 text-sm text-(--ui-error) sm:px-6">{{ failed }}</p>
    <dl class="grid grid-cols-3 divide-x divide-(--ui-border)">
      <div v-for="uptime in uptimes" :key="uptime.label" class="flex flex-col gap-1 px-3 py-4 sm:px-6">
        <dt class="text-xs text-(--ui-text-muted)">Uptime, {{ uptime.label }}</dt>
        <dd class="text-lg font-medium text-(--ui-text-highlighted) tabular-nums">{{ formatUptime(uptime.value) }}</dd>
      </div>
    </dl>
    <Panel title="Response time">
      <template v-if="responses" #actions>
        <span class="text-xs text-(--ui-text-muted) tabular-nums">24 h average {{ responses.average }} ms, slowest {{ responses.slowest }} ms</span>
      </template>
      <CheckBars :results="results" :slots="100" scaled />
    </Panel>
    <Panel title="Checks" flush>
      <p v-if="!latest.length" class="px-3 py-4 text-sm text-(--ui-text-muted) sm:px-6">No checks yet</p>
      <ul v-else class="divide-y divide-(--ui-border)">
        <li v-for="result in latest" :key="result.at" class="flex flex-col gap-1.5 px-3 py-2.5 text-xs sm:px-6">
          <div class="flex items-center gap-3">
            <span class="size-2 shrink-0 rounded-full" :class="result.ok ? 'bg-(--ui-success)' : 'bg-(--ui-error)'" />
            <Timestamp :date="result.at" />
            <span class="ml-auto font-mono text-(--ui-text-muted) tabular-nums">{{ result.status || "No response" }}</span>
            <span class="w-16 text-right font-mono text-(--ui-text-muted) tabular-nums">{{ result.responseTimeMs }} ms</span>
          </div>
          <p v-if="result.error" class="pl-5 break-words text-(--ui-error)">{{ result.error }}</p>
          <ConditionList v-if="!result.ok" :conditions="result.conditions" class="pl-5" />
        </li>
      </ul>
    </Panel>
    <Panel v-if="incidents.length" title="Incidents" flush>
      <ul class="divide-y divide-(--ui-border)">
        <li v-for="incident in incidents" :key="incident.id" class="flex items-center gap-3 px-3 py-2.5 text-xs sm:px-6">
          <StatusText :meta="incidentStatusMeta(incident)" />
          <NuxtLink :to="wp(`/alerts/incidents/${incident.id}`)" class="text-(--ui-text-highlighted) underline underline-offset-2">View incident</NuxtLink>
          <span class="ml-auto text-(--ui-text-muted)">Opened <Timestamp :date="incident.openedAt" /></span>
        </li>
      </ul>
    </Panel>
    <Panel title="Check">
      <dl class="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-xs">
        <dt class="text-(--ui-text-muted)">Request</dt>
        <dd class="min-w-0 font-mono break-all">{{ endpoint.method }} {{ endpoint.url }}</dd>
        <dt class="text-(--ui-text-muted)">Conditions</dt>
        <dd class="flex min-w-0 flex-col gap-1">
          <span v-for="(condition, at) in endpoint.conditions" :key="at" class="break-words" :title="condition"><span v-if="at" class="mr-1 text-(--ui-text-muted)">{{ endpoint.conditionCombination }}</span>{{ describeCondition(condition) }}</span>
        </dd>
        <dt class="text-(--ui-text-muted)">Every</dt>
        <dd>{{ formatSeconds(endpoint.intervalSeconds) }}</dd>
        <dt class="text-(--ui-text-muted)">Incident</dt>
        <dd>Opens after {{ endpoint.failureThreshold }} failed in a row, resolves after {{ endpoint.successThreshold }} passed</dd>
      </dl>
    </Panel>
  </div>
</template>
