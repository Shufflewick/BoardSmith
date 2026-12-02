<script setup lang="ts">
import { computed, onBeforeUnmount } from 'vue';

interface Props {
  /** Whether the overlay is active/visible */
  active: boolean;
  /** Enable backdrop blur effect (default: true) */
  backdrop?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  backdrop: true,
});

const emit = defineEmits<{
  (e: 'click'): void;
  /** The fade-out has finished and the overlay is gone */
  (e: 'closed'): void;
}>();

let fadingOut = false;
function fadeOutEnded() {
  fadingOut = false;
  emit('closed');
}
// An unmounted instance cannot emit, so a fade cut short by unmounting reports its close now.
onBeforeUnmount(() => {
  if (fadingOut) fadeOutEnded();
});

const backdropStyle = computed(() => ({
  background: 'rgba(0, 0, 0, 0.85)',
  backdropFilter: props.backdrop ? 'blur(4px)' : 'none',
}));
</script>

<template>
  <Transition name="game-overlay" @before-leave="fadingOut = true" @after-leave="fadeOutEnded">
    <div
      v-if="active"
      class="game-overlay"
      :style="backdropStyle"
      @click="$emit('click')"
    >
      <slot />
    </div>
  </Transition>
</template>

<style scoped>
.game-overlay {
  /* No Teleport: GameShell's transformed zoom container traps position: fixed, so the header and Action Panel stay usable. */
  position: fixed;
  inset: 0;
  z-index: 50;
  overflow: auto;
  padding: 10px 0;
}

.game-overlay-enter-active,
.game-overlay-leave-active {
  transition: opacity 0.3s ease;
}

.game-overlay-enter-from,
.game-overlay-leave-to {
  opacity: 0;
}
</style>
