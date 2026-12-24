<script setup lang="ts">
import { Logo } from "@loglane/logos";
import { Icon } from "~/components/ui/icon";
import { modelLogo } from "~/utils/ai";
import { CpuIcon } from "~/utils/icons";

// The logo of who makes a model, or a chip for one nobody publishes. The class sets its size.
const props = defineProps<{ model: string | null | undefined; provider?: string | null }>();
const logo = computed(() => modelLogo(props.model, props.provider));
</script>

<template>
  <Logo v-if="logo" :name="logo" class="flex items-center justify-center text-(--ui-text) [&>svg]:max-h-full [&>svg]:max-w-full" />
  <Icon v-else :icon="CpuIcon" class="text-(--ui-text-muted)" />
</template>
