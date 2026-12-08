<script setup lang="ts">
import { computed } from 'vue';
import type { StartLobbyView } from './start-lobby.js';

const props = defineProps<{ game: string; roster: StartLobbyView; error?: string | null }>();
defineEmits<{ start: [] }>();

const status = computed(() => {
  const { host, missing, starting } = props.roster;
  if (starting) return 'Starting the game…';
  if (missing > 0) return `Waiting for ${missing} more ${missing === 1 ? 'player' : 'players'}.`;
  return host ? '' : 'Waiting for the host to start.';
});
</script>

<template>
  <main class="start-lobby" aria-labelledby="start-lobby-game">
    <h1 id="start-lobby-game">{{ game }}</h1>
    <ul aria-label="Players">
      <li v-for="player in roster.players" :key="player.name">
        <span>{{ player.name }}</span>
        <span v-if="player.mine" class="role">You</span>
      </li>
      <li v-for="seat in roster.bots" :key="seat">
        <span>Seat {{ seat }}</span>
        <span class="role">Bot</span>
      </li>
    </ul>
    <div class="start-footer">
      <p role="status">{{ status }}</p>
      <button v-if="roster.host" type="button" :disabled="roster.missing > 0 || roster.starting" @click="$emit('start')">Start</button>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
  </main>
</template>

<style scoped>
.start-lobby {
  width: min(100%, 30rem);
  padding: clamp(1rem, 4vw, 2rem);
  background: var(--bsg-surface);
  border: 1px solid var(--bsg-line);
  border-radius: 12px;
  color: var(--bsg-ink);
  font-family: system-ui, sans-serif;
  overflow-wrap: anywhere;
}

h1 {
  font-size: clamp(1.4rem, 4vw, 2rem);
  line-height: 1.15;
}

ul {
  list-style: none;
  margin-block: 1.25rem;
}

li {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 1rem;
  padding-block: 0.65rem;
  border-bottom: 1px solid var(--bsg-line);
}

.role, p {
  color: var(--bsg-ink-2);
}

.start-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
}

button {
  min-height: 44px;
  min-width: 5.5rem;
  padding-inline: 1rem;
  border: 1px solid transparent;
  border-radius: 8px;
  background: var(--bsg-accent-2);
  color: var(--bsg-accent-ink);
  font: inherit;
  font-weight: 650;
  cursor: pointer;
}

button:disabled {
  background: var(--bsg-surface-2);
  border-color: var(--bsg-line);
  color: var(--bsg-ink-2);
  cursor: default;
}

button:focus-visible {
  outline: 2px solid var(--bsg-accent-2);
  outline-offset: 3px;
}

[role='alert'] {
  margin-top: 1rem;
  color: var(--bsg-danger);
}
</style>
