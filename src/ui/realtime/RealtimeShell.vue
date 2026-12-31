<script setup lang="ts" generic="State, Input extends InputValue">
import { computed, defineComponent, h, onMounted, onUnmounted, provide, ref, shallowRef, watch, type Component } from 'vue';
import { joinRealtimeHost, startRealtime, type RealtimeClient, type RealtimeClientOptions, type RealtimeGame, type RealtimeHost, type RealtimeOutcome, type RealtimeView } from '../../realtime/index.js';
import type { FromHost, HostAction, HostChrome } from '../host/format.js';
import type { ActionPanelSeed } from '../composables/actionPanel.js';
import { applySafeArea } from '../safe-area.js';
import type { InputValue } from '../../realtime/protocol.js';
import PlayShell, { type PlayConnection } from '../components/PlayShell.vue';
import { hostConnectionNote } from '../components/shellBar.js';
import type { Player } from '../components/PlayersPanel.vue';
import ControlsMenu from '../components/ControlsMenu.vue';
import RealtimeControlPanel from './RealtimeControlPanel.vue';
import { createRealtimeControls, type RealtimeBoardProps } from './controls.js';
import type { RealtimeUi } from '../define-ui.js';
import { useToast } from '../composables/useToast.js';
import { useLayoutSize } from '../composables/useLayoutSize.js';
import { orderSeats } from '../seat-defaults.js';
import { namesBySeat } from '../seat-display.js';
import { useSeatColors } from '../composables/seatColors.js';
import { applyTheme } from '../theme.js';
import { syncReducedMotionClass } from '../composables/reducedMotion.js';
import { HANDED_CONTROLS_KEY } from '../composables/handedness.js';
import '../components/sr-only.css';

const props = defineProps<{
  game: RealtimeGame<State, Input>;
  displayName: string;
  ui: RealtimeUi<State, Input>;
  // A test gives one that joins no match.
  start?: (options: RealtimeClientOptions<State, Input>) => RealtimeClient;
}>();

const colourOf = useSeatColors();
const controls = createRealtimeControls(props.ui.controls);
const view = shallowRef<RealtimeView<State> | null>(null);
// Kept apart from `view`, which changes every frame, so the chrome redraws only when one of these does.
const current = shallowRef<State | null>(null);
const seat = ref<number | null>(null);
const seats = ref(0);
const names = shallowRef<readonly string[]>([]);
const bots = shallowRef<readonly number[]>([]);
const botPlaysMine = computed(() => seat.value !== null && bots.value.includes(seat.value));
const status = ref<RealtimeView<State>['status']>('reconnecting');
const stopped = ref<string | null>(null);
const outcome = shallowRef<RealtimeOutcome | null>(null);

const mayAct = computed(() => seat.value !== null && !botPlaysMine.value && status.value === 'playing' && stopped.value === null && outcome.value === null);
// Holds only while the player may act, and lets go of everything the moment they may not.
function hold(holder: string, control: string | readonly string[] | null): void {
  if (control === null || mayAct.value) controls.hold(holder, control);
}
watch(mayAct, (may) => {
  if (!may) controls.releaseAll();
});

const Surface = defineComponent({
  name: 'RealtimeSurface',
  setup: () => () => {
    if (view.value === null) return null;
    const drawn: RealtimeBoardProps<State> = { view: view.value, held: controls.held.value, hold };
    return h(props.ui.board, drawn);
  },
});

// One of the components the game may leave out, which then draws nothing.
const GamePart = ({ part, ...given }: { readonly part: Component | undefined; readonly [prop: string]: unknown }) => (part === undefined ? null : h(part, given));

// Keeps its last list while no label changes, so the panel redraws only when a seat goes out or comes back.
const outLabels = computed<readonly (string | null)[]>((previous) => {
  const { seatOut } = props.ui;
  const state = seatOut === undefined ? null : current.value;
  const labels = seatOut === undefined || state === null
    ? []
    : Array.from({ length: seats.value }, (_, index) => seatOut(index + 1, state));
  const same = previous !== undefined && previous.length === labels.length && labels.every((label, index) => label === previous[index]);
  return same ? previous : labels;
});

const playerNames = computed(() => namesBySeat(names.value.map((name, index) => ({ seat: index + 1, name: bots.value.includes(index + 1) ? `${name} (bot)` : name }))));

function seatPlayer(seatNumber: number): Player {
  const player: Player = { seat: seatNumber, name: playerNames.value.get(seatNumber)!, color: colourOf(seatNumber) };
  const out = outLabels.value[seatNumber - 1] ?? null;
  return out === null ? player : { ...player, out };
}

const players = computed<Player[]>(() => {
  const all = Array.from({ length: seats.value }, (_, index) => seatPlayer(index + 1));
  const { playerOrder = 'seat' } = props.ui;
  if (playerOrder === 'seat') return all;
  return orderSeats(all.map((player) => player.seat), playerOrder).map((seatNumber) => all[seatNumber - 1]!);
});
const panelToken = computed(() => players.value.find((player) => player.seat === seat.value) ?? null);

function gameOver(end: RealtimeOutcome): string {
  if ('draw' in end) return 'Game over. It is a draw.';
  const { winners } = end;
  if (winners.length === 0) return 'Game over. Nobody wins.';
  const named = winners.map((winner) => names.value[winner - 1]!);
  if (named.length === 1) return `Game over. ${named[0]} wins.`;
  return `Game over. ${named.slice(0, -1).join(', ')} and ${named.at(-1)} win.`;
}

const notice = computed(() => {
  if (stopped.value !== null) return '';
  if (status.value === 'reconnecting') return 'Lost the game. Reconnecting...';
  if (outcome.value !== null) return gameOver(outcome.value);
  if (status.value === 'paused') return 'The game is paused.';
  if (botPlaysMine.value) return 'A bot plays your seat.';
  return seat.value === null ? 'You are watching.' : '';
});

const hostConnection = computed(() => hostConnectionNote(hostChrome.value)?.title ?? '');

// What the page says before the first state arrives.
const waiting = computed(() => (stopped.value === null ? { role: 'status', text: 'Connecting...' } : { role: 'alert', text: `The game stopped: ${stopped.value}` }));

const connection = computed<PlayConnection>(() => {
  if (stopped.value !== null) return { tone: 'stale', title: 'The game stopped.' };
  if (status.value === 'reconnecting') return { tone: 'connecting', title: 'Reconnecting to the game...' };
  return { tone: 'connected', title: 'Connected.' };
});

const layout = useLayoutSize();
const sidebarRail = ref(props.ui.sidebarStartsCollapsed ?? false);
const handedControls = ref(0);
provide(HANDED_CONTROLS_KEY, handedControls);
const mobileExpanded = ref(false);
const toast = useToast();

const INTERACTIVE = 'button, a[href], input, select, textarea, [contenteditable]';
const FOCUSABLE = `${INTERACTIVE}, .side-scroll`;
const ACTIVATES = new Set(['Space', 'Enter', 'NumpadEnter']);
const SCROLLS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'PageUp', 'PageDown', 'Home', 'End']);
// What a pointer focused: Chrome's :focus-visible turns true on the very keydown being handled, so cannot tell.
let pointerFocused: Element | null = null;
const pointerDown = (event: PointerEvent) => {
  pointerFocused = event.target instanceof Element ? event.target.closest(FOCUSABLE) : null;
};
const focusOut = (event: FocusEvent) => {
  if (event.target === pointerFocused) pointerFocused = null;
};
// A key the keyboard-focused control or scrolling area uses itself goes to it only, never to the game's control too.
function gameControl(event: KeyboardEvent): string | undefined {
  const control = controls.keyControl(event.code);
  if (control === undefined || event.defaultPrevented || !mayAct.value) return undefined;
  const target = event.target instanceof Element ? event.target.closest(FOCUSABLE) : null;
  if (target === null || target === pointerFocused) return control;
  return (target.matches(INTERACTIVE) ? ACTIVATES : SCROLLS).has(event.code) ? undefined : control;
}
// Keys the game took on their way down; their release is prevented too, so the button a click focused stays still.
const taken = new Set<string>();
function keyDown(event: KeyboardEvent): void {
  if (event.metaKey) {
    letGoOfKeys();
    return;
  }
  // A held key repeats with Ctrl or Alt down once they are pressed too, and the game still holds it.
  if (taken.has(event.code)) {
    event.preventDefault();
    return;
  }
  // A key pressed with Ctrl or Alt down is the browser's shortcut.
  const control = event.ctrlKey || event.altKey ? undefined : gameControl(event);
  if (control === undefined) return;
  event.preventDefault();
  taken.add(event.code);
  hold(`key:${event.code}`, control);
}
function keyUp(event: KeyboardEvent): void {
  if (taken.delete(event.code)) event.preventDefault();
  hold(`key:${event.code}`, null);
}
// A Mac browser sends no keyup for a key let go while Cmd is down, so with Cmd down the game holds no key.
function letGoOfKeys(): void {
  for (const code of taken) hold(`key:${code}`, null);
  taken.clear();
}
function blurred(): void {
  taken.clear();
  controls.releaseAll();
}

syncReducedMotionClass();

const hostChrome = shallowRef<HostChrome | null>(null);
const actionPanelSeed = ref<ActionPanelSeed | null>(null);
function hearHost(message: FromHost): void {
  if (message.type === 'safe_area') applySafeArea(message);
  else if (message.type === 'init') {
    applyTheme(message.theme, { scheme: message.scheme });
    if (message.actionPanel !== undefined) actionPanelSeed.value = message.actionPanel;
  } else if (message.type === 'host_chrome') hostChrome.value = message;
}
let host: RealtimeHost | null = null;
const sendHostAction = (action: HostAction) => host?.post({ type: 'host_action', action });

let client: RealtimeClient | null = null;
onMounted(() => {
  applyTheme();
  host = joinRealtimeHost(hearHost);
  window.addEventListener('keydown', keyDown);
  window.addEventListener('keyup', keyUp);
  window.addEventListener('blur', blurred);
  window.addEventListener('pointerdown', pointerDown, true);
  window.addEventListener('focusout', focusOut, true);
  client = (props.start ?? startRealtime)({
    game: props.game,
    host,
    readInput: () => props.ui.input(controls.read()),
    draw: (drawn) => {
      view.value = drawn;
      current.value = drawn.current;
      seat.value = drawn.seat;
      seats.value = drawn.seats;
      names.value = drawn.names;
      if (drawn.bots.join() !== bots.value.join()) bots.value = drawn.bots;
      status.value = drawn.status;
      outcome.value = drawn.outcome;
    },
    stopped: (error) => {
      stopped.value = error.message;
      toast.show(`The game stopped: ${error.message}`, { type: 'error', duration: 8000 });
    },
  });
});
onUnmounted(() => {
  client?.stop();
  host?.stop();
  window.removeEventListener('keydown', keyDown);
  window.removeEventListener('keyup', keyUp);
  window.removeEventListener('blur', blurred);
  window.removeEventListener('pointerdown', pointerDown, true);
  window.removeEventListener('focusout', focusOut, true);
});
</script>

<template>
  <div class="realtime-shell">
    <div v-if="current === null" class="realtime-shell__connecting">
      <h1>{{ displayName }}</h1>
      <p :role="waiting.role">{{ waiting.text }}</p>
    </div>

    <PlayShell
      v-else
      :players="players"
      :player-seat="seat ?? -1"
      :player-color-marks="ui.playerColorMarks"
      :may-act="mayAct"
      :panel-token="panelToken"
      :connection="connection"
      v-model:sidebar-rail="sidebarRail"
      v-model:mobile-expanded="mobileExpanded"
      :is-compact="layout.isCompact.value"
      drawer-leaves-controls
      :phone-strip-extra="ui.phoneStripExtra"
      :host-chrome="hostChrome"
      :action-panel-seed="actionPanelSeed"
      @host-action="sendHostAction"
    >
      <template #board-notice>
        <p v-if="stopped !== null" class="realtime-shell__notice realtime-shell__notice--stopped" role="alert">The game stopped: {{ stopped }}</p>
        <p class="realtime-shell__notice" aria-hidden="true">{{ hostConnection }}</p>
        <p class="realtime-shell__notice" role="status" data-testid="bs-realtime-status">{{ notice }}</p>
      </template>
      <template #board><Surface /></template>
      <template v-if="ui.touchControls" #touch-controls>
        <div v-show="mayAct" class="realtime-shell__touch-controls">
          <component :is="ui.touchControls" :held="controls.held.value" :hold="hold" />
        </div>
      </template>
      <template #controls>
        <ControlsMenu :handedness="handedControls > 0" :preferences="ui.preferences" />
      </template>
      <template v-if="mayAct" #action-panel>
        <component :is="ui.actionPanel ?? RealtimeControlPanel" :controls="ui.controls" :held="controls.held.value" :hold="hold" />
      </template>
      <template #sidebar-extra>
        <GamePart :part="ui.sidebar" :current="current" :players="players" />
      </template>
      <template v-if="ui.stats" #player-strip-extra="{ player }">
        <component :is="ui.stats" :seat="player.seat" :compact="true" :current="current" />
      </template>
      <template #player-stats="{ player }">
        <GamePart :part="ui.stats" :seat="player.seat" :compact="false" :current="current" />
      </template>
      <template #player-details="{ player }">
        <GamePart :part="ui.details" :seat="player.seat" :current="current" />
      </template>
    </PlayShell>
    <!-- Outside the shell, which the phone menu makes inert, so a screen reader hears the connection change whatever is open. -->
    <p class="bs-sr-only" role="status" data-testid="bs-realtime-connection">{{ hostConnection }}</p>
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

/* Hidden rather than unmounted while the viewer may not act, so the game's controls keep their state. */
.realtime-shell__touch-controls {
  display: contents;
}

.realtime-shell__connecting {
  padding: calc(var(--bsg-s4) + var(--bsg-safe-top)) calc(var(--bsg-s4) + var(--bsg-safe-right))
           var(--bsg-s4) calc(var(--bsg-s4) + var(--bsg-safe-left));
}

.realtime-shell__notice {
  margin: 0;
  background: var(--bsg-surface);
  color: var(--bsg-ink);
  overflow-wrap: anywhere;
}

.realtime-shell__notice:not(:empty) {
  padding: var(--bsg-s2) var(--bsg-s4);
}

.realtime-shell__notice--stopped {
  background: color-mix(in srgb, var(--bsg-danger) 25%, var(--bsg-surface));
}
</style>
