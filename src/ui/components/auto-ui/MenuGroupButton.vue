<script setup lang="ts">
defineProps<{
  label: string;
  contents: string;
  level: { kind: 'group'; path: readonly string[] } | { kind: 'category' };
}>();
</script>

<template>
  <button
    type="button"
    :data-bs-action-group="level.kind === 'group' ? label : undefined"
    :data-bs-group-path="level.kind === 'group' ? level.path.join(' / ') : undefined"
    :data-bs-choice-group="level.kind === 'category' ? label : undefined"
  >
    {{ label }}
    <span aria-hidden="true" class="chevron">&rsaquo;</span>
    <span class="sr-only">{{ contents }}</span>
  </button>
</template>

<style scoped src="../sr-only.css"></style>
<style scoped>
.chevron {
  margin-left: 6px;
  opacity: 0.75;
}
</style>
