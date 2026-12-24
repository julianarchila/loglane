<script setup lang="ts">
// Agents opens on its conversations.
definePageMeta({ layout: "app", middleware: ["auth", (to) => navigateTo({ path: `${to.path.replace(/\/$/, "")}/conversations`, query: to.query }, { replace: true })] });
</script>

<template><div /></template>
