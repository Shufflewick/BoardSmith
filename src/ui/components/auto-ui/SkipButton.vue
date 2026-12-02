<script setup lang="ts">
defineProps<{
  label: string;
  // Marks the typed editor's Skip for scripts/draft-quote-browser.mjs.
  editor?: boolean;
}>();

const emit = defineEmits<{
  (e: 'click'): void;
}>();
</script>

<template>
  <button class="choice-btn skip-btn" :data-bs-skip-editor="editor || undefined" @click="emit('click')">
    {{ label }}
  </button>
</template>
