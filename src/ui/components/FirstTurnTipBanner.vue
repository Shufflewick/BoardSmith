<script setup lang="ts">
const props = defineProps<{
  tip: string;
  helpUrl?: string | null;
  hasHelpAction?: boolean;
}>();

const emit = defineEmits<{
  dismiss: [];
  help: [];
}>();

function onHelpLinkClick(event: MouseEvent): void {
  if (!props.hasHelpAction) return;
  event.preventDefault();
  emit('help');
}
</script>

<template>
  <div
    class="bsg-first-turn-tip"
    role="status"
    data-testid="bs-first-turn-tip"
  >
    <p class="bsg-first-turn-tip__body">
      <span class="bsg-first-turn-tip__text">{{ tip }}</span>
      <a
        v-if="helpUrl"
        class="bsg-first-turn-tip__help"
        data-testid="bs-first-turn-tip-help"
        :href="helpUrl"
        target="_blank"
        rel="noopener noreferrer"
        @click="onHelpLinkClick"
      >Tutorial &amp; rules</a>
      <button
        v-else-if="hasHelpAction"
        type="button"
        class="bsg-first-turn-tip__help"
        data-testid="bs-first-turn-tip-help"
        @click="emit('help')"
      >Tutorial &amp; rules</button>
    </p>
    <button
      type="button"
      class="bsg-first-turn-tip__dismiss"
      data-testid="bs-first-turn-tip-dismiss"
      aria-label="Dismiss tip"
      @click="emit('dismiss')"
    >
      <span aria-hidden="true">✕</span>
    </button>
  </div>
</template>
