<script setup lang="ts" generic="State, Input extends InputValue">
import { computed, defineComponent, h, onMounted, onUnmounted, ref, shallowRef, watch, type Component } from 'vue';
import { startRealtime, type InputValue, type RealtimeClient, type RealtimeGame, type RealtimeView } from '../../realtime/index.js';
import PlayShell, { type PlayConnection } from '../components/PlayShell.vue';
import Toast from '../components/Toast.vue';
import RealtimeControlPanel from './RealtimeControlPanel.vue';
import { createRealtimeControls, type RealtimeBoardProps, type RealtimeControl } from './controls.js';
import { useToast } from '../composables/useToast.js';
import { useLayoutSize } from '../composables/useLayoutSize.js';
import { applyTheme } from '../theme.js';
import { syncReducedMotionClass } from '../composables/reducedMotion.js';

const props = defineProps<{
  /** The game's `realtimeGame`, from its rules entry. */
  game: RealtimeGame<State, Input>;
  /** What to call the game while the page waits for the relay. */
  displayName: string;
  /** Every control a player has. The Action Panel shows each as a press-and-hold button, and its keys hold it too. */
  controls: readonly RealtimeControl[];
  /**
   * The input to send for one step, from the controls held now or pressed since the last step, the most recently
   * pressed first. Null sends nothing.
   */
  input(active: readonly string[]): Input | null;
  /** The game's drawing surface, a component taking `RealtimeBoardProps<State>`. */
  board: Component;
}>();

const state = createRealtimeControls(props.controls);
const view = shallowRef<RealtimeView<State> | null>(null);
// Kept apart from `view`, which changes every frame, so the chrome redraws only when one of these does.
const seat = ref<number | null>(null);
const seats = ref(0);
const status = ref<RealtimeView<State>['status']>('reconnecting');
const stopped = ref<string | null>(null);

const mayAct = computed(() => seat.value !== null && status.value === 'playing' && stopped.value === null);
// Holds only while the player may act, and lets go of everything the moment they may not.
function hold(holder: string, control: string | null): void {
  if (control === null || mayAct.value) state.hold(holder, control);
}
watch(mayAct, (may) => {
  if (!may) state.releaseAll();
});

const Surface = defineComponent({
  name: 'RealtimeSurface',
  setup: () => () => {
    if (view.value === null) return null;
    const drawn: RealtimeBoardProps<State> = { view: view.value, held: state.held.value, hold };
    return h(props.board, drawn);
  },
});

const players = computed(() => Array.from({ length: seats.value }, (_, index) => ({ seat: index + 1, name: `Seat ${index + 1}` })));
const panelToken = computed(() => (seat.value === null ? null : { seat: seat.value, name: `Seat ${seat.value}` }));

const notice = computed(() => {
  if (stopped.value !== null) return '';
  if (status.value === 'reconnecting') return 'Lost the game. Reconnecting...';
  if (status.value === 'paused') return 'The game is paused.';
  return seat.value === null ? 'You are watching.' : '';
});

const connection = computed<PlayConnection>(() => {
  if (stopped.value !== null) return { tone: 'stale', title: 'The game stopped.' };
  if (status.value === 'reconnecting') return { tone: 'connecting', title: 'Reconnecting to the game...' };
  return { tone: 'connected', title: 'Connected.' };
});

const layout = useLayoutSize();
const sidebarRail = ref(false);
const actionBarMinimized = ref(false);
const mobileExpanded = ref(false);
const toast = useToast();

const INTERACTIVE = 'button, a[href], input, select, textarea, [contenteditable]';
const ACTIVATES = new Set(['Space', 'Enter', 'NumpadEnter']);
function keyDown(event: KeyboardEvent): void {
  const control = state.keyControl(event.code);
  if (control === undefined || event.defaultPrevented) return;
  // Space or Enter on a focused button activates that button, never a control as well.
  if (ACTIVATES.has(event.code) && event.target instanceof Element && event.target.closest(INTERACTIVE) !== null) return;
  event.preventDefault();
  hold(`key:${event.code}`, control);
}
const keyUp = (event: KeyboardEvent) => hold(`key:${event.code}`, null);
const blurred = () => state.releaseAll();

syncReducedMotionClass();

let client: RealtimeClient | null = null;
onMounted(() => {
  applyTheme();
  window.addEventListener('keydown', keyDown);
  window.addEventListener('keyup', keyUp);
  window.addEventListener('blur', blurred);
  client = startRealtime({
    game: props.game,
    readInput: () => props.input(state.read()),
    draw: (drawn) => {
      view.value = drawn;
      seat.value = drawn.seat;
      seats.value = drawn.seats;
      status.value = drawn.status;
    },
    stopped: (error) => {
      stopped.value = error.message;
      toast.show(`The game stopped: ${error.message}`, { type: 'error', duration: 8000 });
    },
  });
});
onUnmounted(() => {
  client?.stop();
  window.removeEventListener('keydown', keyDown);
  window.removeEventListener('keyup', keyUp);
  window.removeEventListener('blur', blurred);
});
</script>

<template>
  <div class="realtime-shell">
    <div v-if="seats === 0" class="realtime-shell__connecting">
      <h1>{{ displayName }}</h1>
      <p v-if="stopped !== null" role="alert">The game stopped: {{ stopped }}</p>
      <p v-else role="status">Connecting...</p>
    </div>

    <PlayShell
      v-else
      :players="players"
      :player-seat="seat ?? -1"
      :show-turn-status="false"
      :messages="[]"
      log-empty-text="A real-time game keeps no log"
      :may-act="mayAct"
      :board-failed="false"
      :panel-token="panelToken"
      :connection="connection"
      v-model:sidebar-rail="sidebarRail"
      v-model:action-bar-minimized="actionBarMinimized"
      v-model:mobile-expanded="mobileExpanded"
      :is-compact="layout.isCompact.value"
    >
      <template #board-overlays>
        <p v-if="stopped !== null" class="realtime-shell__notice realtime-shell__notice--stopped" role="alert">The game stopped: {{ stopped }}</p>
        <p class="realtime-shell__notice" role="status" data-testid="bs-realtime-status">{{ notice }}</p>
      </template>
      <template #board><Surface /></template>
      <template #action-panel>
        <RealtimeControlPanel :controls="controls" :held="state.held.value" :hold="hold" />
      </template>
    </PlayShell>

    <Toast />
  </div>
</template>

<style scoped>
.realtime-shell {
  min-height: 100vh;
  min-height: 100dvh;
  box-sizing: border-box;
  font-family: var(--bsg-font);
  background: var(--bsg-bg);
  color: var(--bsg-ink);
}

.realtime-shell__connecting {
  padding: calc(var(--bsg-s4) + var(--bsg-safe-top)) calc(var(--bsg-s4) + var(--bsg-safe-right))
           var(--bsg-s4) calc(var(--bsg-s4) + var(--bsg-safe-left));
}

.realtime-shell__notice {
  position: relative;
  z-index: 20;
  margin: 0;
  background: var(--bsg-surface);
  color: var(--bsg-ink);
}

.realtime-shell__notice:not(:empty) {
  padding: var(--bsg-s2) var(--bsg-s4);
}

.realtime-shell__notice--stopped {
  background: color-mix(in srgb, var(--bsg-danger) 25%, var(--bsg-surface));
}
</style>
