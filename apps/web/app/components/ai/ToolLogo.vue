<script setup lang="ts">
import { Logo } from "@loglane/logos";
import { Icon } from "~/components/ui/icon";
import { toolLogo } from "~/utils/ai-logos";
import { WrenchIcon } from "~/utils/icons";

// The logo of the product a tool talks to, or a wrench. The class sets its size.
const props = defineProps<{ tool: string | null | undefined }>();
const logo = computed(() => toolLogo(props.tool));
</script>

<template>
  <Logo v-if="logo" :name="logo" class="flex items-center justify-center [&>svg]:max-h-full [&>svg]:max-w-full" />
  <Icon v-else :icon="WrenchIcon" class="text-(--ui-text-muted)" />
</template>
