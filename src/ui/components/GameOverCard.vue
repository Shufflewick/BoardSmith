<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import { useFocusTrap } from '../composables/useFocusTrap';
import PlayerToken from './PlayerToken.vue';
import type { RunOutcome } from '../../engine/index.js';
import { seatDisplay, type SeatIdentity } from '../seat-display.js';

const props = withDefaults(defineProps<{
  winnerSeats: number[];
  players: SeatIdentity[];
  isDraw?: boolean;
  outcome?: RunOutcome;
}>(), {
  isDraw: false,
});

const emit = defineEmits<{
  dismiss: [];
}>();

const cardRef = ref<HTMLElement | null>(null);

const { open: openTrap, handleKeydown } = useFocusTrap(cardRef, {
  escapeToClose: true,
  onClose: () => emit('dismiss'),
});

onMounted(() => openTrap());

const winners = computed(() => props.winnerSeats.map((seat) => seatDisplay(props.players, seat)));

const titleText = computed(() => {
  if (winners.value.length === 1) return `${winners.value[0].name} wins`;
  if (winners.value.length > 1) {
    const names = winners.value.map(p => p.name).join(' & ');
    return `${names} win`;
  }
  return props.isDraw ? 'Draw' : 'Game Over';
});
</script>

<template>
  <div class="game-over-scrim">
    <div
      ref="cardRef"
      class="game-over-card"
      role="dialog"
      aria-modal="true"
      aria-labelledby="game-over-title"
      @keydown="handleKeydown"
    >
      <button
        type="button"
        class="goc-close"
        aria-label="Close"
        @click="emit('dismiss')"
      >&times;</button>
      <h2 id="game-over-title" class="game-over-title">{{ titleText }}</h2>
      <p v-if="outcome?.summary" class="game-over-summary">{{ outcome.summary }}</p>

      <div v-if="winners.length > 0" class="winners" aria-label="Winners">
        <div
          v-for="player in winners"
          :key="player.seat"
          class="winner-row"
        >
          <PlayerToken :name="player.name" :seat="player.seat" :color="player.color" :size="32" />
          <span class="winner-name">{{ player.name }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.game-over-scrim {
  position: absolute;
  inset: 0;
  bottom: var(--bsg-bar-clearance);
  z-index: 32;
  background: color-mix(in srgb, var(--bsg-bg) 66%, transparent);
  display: grid;
  place-items: center;
}

.game-over-card {
  position: relative;
  background: var(--bsg-surface);
  border: 1px solid var(--bsg-line-2);
  border-radius: var(--bsg-r-lg);
  box-shadow: var(--bsg-shadow);
  --goc-pad-x: var(--bsg-s5);
  --goc-close: 44px;
  padding: var(--bsg-s6) var(--goc-pad-x);
  min-width: 280px;
  max-width: min(480px, 90cqw);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--bsg-s4);
  text-align: center;
}

.goc-close {
  position: absolute;
  top: 0;
  right: 0;
  width: var(--goc-close);
  height: var(--goc-close);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: none;
  color: var(--bsg-ink);
  font-size: 22px;
  line-height: 1;
  cursor: pointer;
  border-radius: var(--bsg-r-sm);
}

@media (hover: hover) {
  .goc-close:hover {
    background: color-mix(in srgb, var(--bsg-ink) 10%, transparent);
  }
}

.game-over-title {
  font-size: 1.75rem;
  font-weight: 800;
  color: var(--bsg-ink);
  margin: 0;
  line-height: 1.2;
  padding-inline: calc(var(--goc-close) + var(--bsg-s2) - var(--goc-pad-x));
  overflow-wrap: anywhere;
}

.game-over-summary {
  margin: 0;
  font-size: 1rem;
  font-weight: 600;
  color: var(--bsg-ink-2);
  overflow-wrap: anywhere;
}

.winners {
  display: flex;
  flex-direction: column;
  gap: var(--bsg-s2);
  width: 100%;
  align-items: center;
}

.winner-row {
  display: flex;
  align-items: center;
  gap: var(--bsg-s3);
}

.winner-name {
  font-size: 1rem;
  font-weight: 600;
  color: var(--bsg-ink);
}
</style>
