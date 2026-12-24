<script setup lang="ts">
import NewRuleModal from "~/components/alerts/NewRuleModal.vue";
import { useNewAlert } from "~/composables/useNewAlert";

const { draft } = useNewAlert();
const open = computed({
  get: () => !!draft.value,
  set: (value) => {
    if (!value) draft.value = null;
  },
});
onUnmounted(() => (draft.value = null));
</script>

<template>
  <NewRuleModal v-model:open="open" :initial-draft="draft" stay />
</template>
