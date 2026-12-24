<script setup lang="ts">
import DestinationPicker from "~/components/alerts/DestinationPicker.vue";
import { Input } from "~/components/ui/input";
import type { Destination } from "~/utils/alerts-types";
import type { EndpointForm } from "~/utils/endpoint-form";
import { HistoryIcon, SettingsIcon } from "~/utils/icons";

// What an endpoint is called, how often it is checked, what opens an incident and who hears about it.
const form = defineModel<EndpointForm>({ required: true });
defineProps<{ groups: string[]; destinations: Destination[] | null }>();

const LABEL = "text-xs font-medium text-(--ui-text-muted)";
const ROW = "flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-3 sm:px-6";
const NUMBER = "h-8 w-20 px-2 text-center font-mono tabular-nums";

type NumberKey = "intervalSeconds" | "failureThreshold" | "successThreshold" | "renotifyMinutes";
const numberModel = (key: NumberKey) =>
  computed({
    get: () => (Number.isFinite(form.value[key]) ? String(form.value[key]) : ""),
    set: (value: string | number) => {
      const text = String(value ?? "").trim();
      form.value = { ...form.value, [key]: text === "" ? Number.NaN : Number(text) };
    },
  });
const interval = numberModel("intervalSeconds");
const failures = numberModel("failureThreshold");
const successes = numberModel("successThreshold");
const renotify = numberModel("renotifyMinutes");
</script>

<template>
  <PanelStack>
    <Panel title="Details" :icon="SettingsIcon">
      <div class="grid gap-5 sm:grid-cols-2">
        <div class="flex flex-col gap-1.5">
          <label :class="LABEL" for="endpoint-name">Name</label>
          <Input id="endpoint-name" v-model="form.name" maxlength="120" placeholder="Checkout API" />
        </div>
        <div class="flex flex-col gap-1.5">
          <label :class="LABEL" for="endpoint-group">Group (optional)</label>
          <Input id="endpoint-group" v-model="form.group" maxlength="60" placeholder="Core" list="endpoint-groups" />
          <datalist id="endpoint-groups"><option v-for="group in groups" :key="group" :value="group" /></datalist>
        </div>
        <div class="flex flex-col gap-1.5">
          <span :class="LABEL">Notify</span>
          <DestinationPicker v-model="form.destinationIds" :destinations="destinations" />
        </div>
        <div class="flex flex-col gap-1.5">
          <span :class="LABEL">Status</span>
          <label class="flex h-8 items-center gap-2 text-sm text-(--ui-text-highlighted)">
            <USwitch v-model="form.enabled" size="sm" />
            {{ form.enabled ? "Enabled" : "Disabled" }}
            <span v-if="!form.enabled" class="text-xs text-(--ui-text-muted)">Not checked, opens no incidents</span>
          </label>
        </div>
      </div>
    </Panel>
    <Panel title="Checks and incidents" :icon="HistoryIcon" flush>
      <ul class="divide-y divide-(--ui-border) text-sm text-(--ui-text)">
        <li :class="ROW">
          <span>Check every</span>
          <Input v-model="interval" type="number" min="30" max="86400" :class="NUMBER" aria-label="Check interval in seconds" />
          <span>seconds.</span>
          <span class="ml-auto text-xs text-(--ui-text-muted)">At least 30</span>
        </li>
        <li :class="ROW">
          <span>Open an incident after</span>
          <Input v-model="failures" type="number" min="1" max="60" :class="NUMBER" aria-label="Failed checks in a row" />
          <span>failed checks in a row.</span>
        </li>
        <li :class="ROW">
          <span>Resolve it after</span>
          <Input v-model="successes" type="number" min="1" max="60" :class="NUMBER" aria-label="Passed checks in a row" />
          <span>passed checks in a row.</span>
        </li>
        <li :class="ROW">
          <span>Remind every</span>
          <Input v-model="renotify" type="number" min="0" max="10080" :class="NUMBER" aria-label="Reminder interval in minutes" />
          <span>minutes while it stays open and unacknowledged.</span>
          <span class="ml-auto text-xs text-(--ui-text-muted)">0 disables reminders</span>
        </li>
      </ul>
    </Panel>
  </PanelStack>
</template>
