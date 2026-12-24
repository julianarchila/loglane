<script setup lang="ts">
import { Button } from "~/components/ui/button";
import { Icon } from "~/components/ui/icon";
import { Input } from "~/components/ui/input";
import { useAiApi } from "~/composables/api/ai";
import type { AiBreakdownRow, AiPrice } from "~/utils/ai";
import { getApiError } from "~/utils/api-types";
import { AlertCircleIcon, CoinsIcon, PencilIcon, TrashIcon } from "~/utils/icons";

// The workspace's own model prices. Loglane knows the public price of common models; these come first.
definePageMeta({ layout: "app", middleware: ["auth"] });
useSeoMeta({ title: "Model prices · Loglane" });

const api = useAiApi();
const toast = useToast();
const prices = ref<AiPrice[] | null>(null);
const unpriced = ref<AiBreakdownRow[]>([]);
const failed = ref<string | null>(null);
async function load() {
  try {
    prices.value = await api.prices.list();
    failed.value = null;
  } catch (error) {
    failed.value = getApiError("Loglane could not load the prices.", error).message;
  }
}
onMounted(() => {
  void load();
  api
    .breakdown({ kind: "relative", ms: 7 * 86_400_000 }, "model", 200)
    .then((rows) => {
      unpriced.value = rows.filter((row) => row.unpricedCalls > 0);
    })
    .catch(() => {});
});
const waiting = computed(() => unpriced.value.filter((row) => !prices.value?.some((price) => price.model === row.name)));

const FIELDS = [
  { key: "input", label: "Input", required: true },
  { key: "output", label: "Output", required: true },
  { key: "cacheRead", label: "Cached input", required: false },
  { key: "cacheWrite", label: "Cache write", required: false },
] as const;
type Field = (typeof FIELDS)[number]["key"];
const blank = () => ({ model: "", input: "", output: "", cacheRead: "", cacheWrite: "" });
const form = ref<Record<Field | "model", string>>(blank());
const busy = ref(false);
const amount = (text: string): number | null => (String(text).trim() === "" ? null : Number(text));
const problem = computed(() => {
  if (!form.value.model.trim()) return "Name the model.";
  for (const { key, label, required } of FIELDS) {
    const value = amount(form.value[key]);
    if (value === null ? required : !Number.isFinite(value) || value < 0) return `${label} must be a price in dollars.`;
  }
  return null;
});
function edit(price: AiPrice) {
  const text = (value: number | null) => (value === null ? "" : String(value));
  form.value = { model: price.model, input: text(price.input), output: text(price.output), cacheRead: text(price.cacheRead), cacheWrite: text(price.cacheWrite) };
}
async function save() {
  if (problem.value) return;
  busy.value = true;
  try {
    const { model, input, output, cacheRead, cacheWrite } = form.value;
    await api.prices.set({ model: model.trim(), input: amount(input) ?? 0, output: amount(output) ?? 0, cacheRead: amount(cacheRead), cacheWrite: amount(cacheWrite) });
    toast.add({ title: "Price saved", description: "It applies to new calls within about two minutes." });
    form.value = blank();
    await load();
  } catch (error) {
    toast.add({ title: getApiError("Loglane could not save the price.", error).message, color: "error" });
  } finally {
    busy.value = false;
  }
}
async function remove(price: AiPrice) {
  try {
    await api.prices.remove(price.model);
    await load();
  } catch (error) {
    toast.add({ title: getApiError("Loglane could not delete the price.", error).message, color: "error" });
  }
}
const dollars = (value: number | null) => (value === null ? "Same as input" : `$${value.toLocaleString("en-US", { maximumFractionDigits: 6 })}`);
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
    <PageHeader title="Model prices" description="Your own prices for AI models, used before the public ones." bordered />
    <PanelStack>
      <Panel title="Set a price" :icon="CoinsIcon">
        <form class="flex flex-col gap-3" @submit.prevent="save">
          <p class="text-sm text-(--ui-text-muted)">US dollars per million tokens. Use <code class="font-mono">*</code> in the name to match several models. Calls already stored keep the cost they had, and a cost your app sends always wins.</p>
          <div class="grid grid-cols-2 gap-3 lg:grid-cols-[2fr_repeat(4,1fr)_auto] lg:items-end">
            <label class="col-span-2 flex flex-col gap-1 text-xs text-(--ui-text-muted) lg:col-span-1">Model<Input v-model="form.model" class="font-mono" placeholder="acme-large-*" maxlength="200" /></label>
            <label v-for="field in FIELDS" :key="field.key" class="flex flex-col gap-1 text-xs text-(--ui-text-muted)">
              {{ field.label }}<Input v-model="form[field.key]" class="font-mono" inputmode="decimal" :placeholder="field.required ? '3.00' : 'Same as input'" />
            </label>
            <Button type="submit" size="sm" class="h-8" :disabled="busy || !!problem" :title="problem ?? undefined">Save price</Button>
          </div>
          <div v-if="waiting.length" class="flex flex-wrap items-center gap-2 text-sm text-(--ui-text-muted)">
            No price in the last 7 days:
            <Button v-for="row in waiting.slice(0, 12)" :key="row.name" variant="secondary" size="xs" class="font-mono" @click="form = { ...blank(), model: row.name }">{{ row.name }}</Button>
          </div>
        </form>
      </Panel>
      <Panel title="Your prices" flush>
        <p v-if="failed" class="flex items-center gap-2 px-3 py-4 text-sm text-(--ui-error) sm:px-6"><Icon :icon="AlertCircleIcon" class="size-4" />{{ failed }}</p>
        <div v-else-if="!prices" class="px-3 py-4 sm:px-6"><USkeleton class="h-8 w-full" /></div>
        <p v-else-if="!prices.length" class="px-3 py-6 text-sm text-(--ui-text-muted) sm:px-6">None set. Loglane uses the public price of each model it knows.</p>
        <ul v-else class="divide-y divide-(--ui-border)">
          <li v-for="price in prices" :key="price.model" class="flex flex-wrap items-center gap-x-6 gap-y-1 py-2.5 pr-1.5 pl-3 text-sm sm:pr-4.5 sm:pl-6">
            <span class="min-w-48 flex-1 truncate font-mono text-(--ui-text-highlighted)">{{ price.model }}</span>
            <span v-for="field in FIELDS" :key="field.key" class="w-28 text-xs text-(--ui-text-muted)">{{ field.label }}<br /><span class="font-mono text-(--ui-text)">{{ dollars(price[field.key]) }}</span></span>
            <span class="flex">
              <Button variant="ghost" size="icon-sm" :aria-label="`Edit the price of ${price.model}`" @click="edit(price)"><Icon :icon="PencilIcon" /></Button>
              <Button variant="ghost" size="icon-sm" :aria-label="`Delete the price of ${price.model}`" @click="remove(price)"><Icon :icon="TrashIcon" /></Button>
            </span>
          </li>
        </ul>
      </Panel>
    </PanelStack>
  </div>
</template>
