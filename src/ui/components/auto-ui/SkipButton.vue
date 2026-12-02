<script setup lang="ts">
/** The Skip button an optional pick offers, drawn with ActionPanel's choice-btn styles. */
defineProps<{
  /** The game's own skip wording, or "Skip". */
  label: string;
  /** Marks the typed editor's Skip for scripts/draft-quote-browser.mjs. */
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
