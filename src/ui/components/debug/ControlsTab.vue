<script setup lang="ts">
import { ref } from 'vue';
import DebugButton from './DebugButton.vue';
import { useDebugBridge } from '../../composables/useDebugBridge.js';

defineProps<{
  playerSeat: number;
  seats: readonly number[];
  restartConfirming: boolean;
  historyHasMessages: boolean;
  showRawState: boolean;
}>();

const emit = defineEmits<{
  'switch-player': [position: number];
  'restart-click': [];
  'copy-history': [];
  'clear-history': [];
  'update:showRawState': [value: boolean];
}>();

const bridge = useDebugBridge();
const savedStateError = ref<string | null>(null);
const savedStateBusy = ref(false);
const fileInput = ref<HTMLInputElement | null>(null);

async function withSavedState(run: () => Promise<void>): Promise<void> {
  savedStateBusy.value = true;
  savedStateError.value = null;
  try {
    await run();
  } catch (err) {
    savedStateError.value = err instanceof Error ? err.message : String(err);
  } finally {
    savedStateBusy.value = false;
  }
}

function saveState(): Promise<void> {
  return withSavedState(async () => {
    const state = await bridge.saveState();
    const url = URL.createObjectURL(new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'boardsmith-state.json';
    link.click();
    URL.revokeObjectURL(url);
  });
}

function loadState(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return Promise.resolve();
  // Cleared before the read, so picking the same file again fires change even when this read fails.
  input.value = '';
  return withSavedState(async () => {
    const text = await file.text();
    let state: unknown;
    try {
      state = JSON.parse(text);
    } catch {
      throw new Error(`${file.name} is not a JSON file. Load a file the debug panel saved, or one boardsmith dev --seed reads.`);
    }
    await bridge.loadState(state);
  });
}
</script>

<template>
  <div
    id="debug-panel-controls"
    role="tabpanel"
    aria-labelledby="debug-tab-controls"
    class="tab-content controls-tab"
  >
        <div class="action-group">
          <h4>Player Perspective</h4>
          <div class="player-buttons">
            <DebugButton v-for="seat in seats" :key="seat" @click="emit('switch-player', seat)" :active="playerSeat === seat" >
              Player {{ seat }}
            </DebugButton>
          </div>
          <p class="hint">Switch to view the game as a different player</p>
        </div>

        <div class="action-group">
          <h4>Game Controls</h4>
          <DebugButton @click="emit('restart-click')" :class="restartConfirming ? 'restart-confirming' : 'danger'" >
            {{ restartConfirming ? 'Confirm restart?' : 'Restart game' }}
          </DebugButton>
          <p class="hint">
            {{ restartConfirming ? 'Click again to confirm — auto-cancels in 5 s' : 'Start a new game (current progress will be lost)' }}
          </p>
        </div>

        <div class="action-group">
          <h4>Saved state</h4>
          <div class="player-buttons">
            <DebugButton size="small" :disabled="savedStateBusy" label="Save the whole game state to a file" @click="saveState">
              Save state
            </DebugButton>
            <DebugButton size="small" :disabled="savedStateBusy" @click="fileInput?.click()">
              Load state
            </DebugButton>
            <input ref="fileInput" type="file" hidden accept="application/json,.json" data-testid="load-state-file" @change="loadState" />
          </div>
          <p v-if="savedStateError" class="saved-state-error" role="alert" data-testid="saved-state-error">{{ savedStateError }}</p>
          <p class="hint">Save the whole game to a file, or load one in its place. <code>boardsmith dev --seed &lt;file&gt;</code> starts from the same file.</p>
        </div>

        <div class="action-group">
          <h4>Game history</h4>
          <div class="player-buttons">
            <DebugButton size="small" :disabled="!historyHasMessages" @click="emit('copy-history')">
              Copy
            </DebugButton>
            <DebugButton size="small" tone="danger" @click="emit('clear-history')">
              Clear
            </DebugButton>
          </div>
          <p class="hint">Copy or clear the player-facing game message log</p>
        </div>

        <div class="action-group">
          <h4>Settings</h4>
          <label class="setting-item">
            <input type="checkbox" :checked="showRawState"
                @change="emit('update:showRawState', ($event.target as HTMLInputElement).checked)" />
            Show raw JSON by default
          </label>
        </div>

        <div class="action-group">
          <h4>Connection</h4>
          <div class="state-item">
            <span class="label">Transport:</span>
            <span class="value monospace">host bridge (dev)</span>
          </div>
          <div class="state-item">
            <span class="label">Seat:</span>
            <span class="value monospace">{{ playerSeat }} / {{ seats.length }}</span>
          </div>
          <div class="shortcut-hint">
            <kbd>Ctrl/Cmd+D</kbd> Toggle debug panel
          </div>
        </div>
  </div>
</template>

<style scoped>
.player-buttons {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.action-group {
  margin-bottom: 20px;
}
.action-group h4 {
  color: var(--bsg-ink);
  font-size: 12px;
  text-transform: uppercase;
  margin-bottom: 10px;
  letter-spacing: 0.5px;
}
.action-group .hint {
  color: var(--bsg-ink-3);
  font-size: 11px;
  margin-top: 8px;
}
.saved-state-error {
  color: var(--bsg-danger);
  font-size: 11px;
  margin-top: 8px;
}
.setting-item {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--bsg-ink-2);
  cursor: pointer;
}
.shortcut-hint kbd {
  display: inline-block;
  padding: 4px 8px;
  background: var(--bsg-surface-3);
  border: 1px solid var(--bsg-line-2);
  border-radius: 4px;
  font-family: monospace;
  font-size: 12px;
  color: var(--bsg-accent-2);
}
.shortcut-hint {
  margin-top: 8px;
  font-size: 11px;
  color: var(--bsg-ink-2);
}
.state-item {
  display: flex;
  justify-content: space-between;
  padding: 6px 0;
  border-bottom: 1px solid var(--bsg-line);
}
.state-item:last-child {
  border-bottom: none;
}
.state-item .label {
  color: var(--bsg-ink-2);
}
.state-item .value {
  color: var(--bsg-accent-2);
  font-weight: 500;
}
.state-item .value.monospace {
  font-family: monospace;
  font-size: 11px;
}
</style>
