<script setup lang="ts" generic="State, Input extends InputValue">
import { computed, defineComponent, h, onMounted, onUnmounted, provide, ref, shallowRef, watch, type Component } from 'vue';
import { startRealtime, type RealtimeClient, type RealtimeGame, type RealtimeOutcome, type RealtimeView } from '../../realtime/index.js';
import { joinRealtimeHost, type RealtimeHost, type RealtimeHostNews } from '../../realtime/client.js';
import { readHostChrome, type HostAction, type HostChrome } from '../hostChrome.js';
import { applySafeAreaInsets } from '../safe-area.js';
import type { InputValue } from '../../realtime/protocol.js';
import PlayShell, { type PhoneStripExtra, type PlayConnection } from '../components/PlayShell.vue';
import { hostConnectionNote } from '../components/shellBar.js';
import type { Player, PlayerColorMark } from '../components/PlayersPanel.vue';
import ControlsMenu from '../components/ControlsMenu.vue';
import Toast from '../components/Toast.vue';
import RealtimeControlPanel from './RealtimeControlPanel.vue';
import { createRealtimeControls, type RealtimeBoardProps, type RealtimeControl } from './controls.js';
import { useToast } from '../composables/useToast.js';
import { useLayoutSize } from '../composables/useLayoutSize.js';
import { HIDE_CHROME_KEY, createHideChrome } from '../composables/hideChrome.js';
import { MENU_COMMANDS_KEY, createMenuCommands } from '../composables/menuCommands.js';
import type { PlayerPreferences } from '../player-preferences.js';
import { DEFAULT_COLOR_PALETTE, orderSeats } from '../seat-defaults.js';
import { applyTheme } from '../theme.js';
import { syncReducedMotionClass } from '../composables/reducedMotion.js';
import { HANDED_CONTROLS_KEY } from '../composables/handedness.js';

const props = withDefaults(defineProps<{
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
  /**
   * Each seat's colour, seat 1 first, on its row and token. Pass the colours the board draws seats in, so the two
   * agree. Default: BoardSmith's seat palette.
   */
  seatColors?: readonly string[];
  /** How each seat card shows its colour: a `'stripe'` down its edge, its `'name'` in that colour, or both. Default: none. */
  playerColorMarks?: readonly PlayerColorMark[];
  /** Where the phone strip puts `#player-strip-extra`: `'beside'` each token, or `'below'` it so more seats fit. Default `'beside'`. */
  phoneStripExtra?: PhoneStripExtra;
  /**
   * How the players panel orders seats: `'seat'`, or an explicit seat list, seats left out following in seat order.
   * Default `'seat'`.
   */
  playerOrder?: 'seat' | number[];
  /**
   * A seat's out label from the latest state, such as "Fell", or null while it is in. BoardSmith crosses an out seat's
   * token in every view, outlines its card and strikes its name. Default: no seat is out.
   */
  seatOut?(seat: number, current: State): string | null;
  /** Start with the player sidebar collapsed to its rail; the player can still open it. */
  sidebarStartsCollapsed?: boolean;
  /** The game's own player preferences from `definePlayerPreferences`, listed in the controls menu. */
  preferences?: PlayerPreferences;
}>(), {
  seatColors: () => DEFAULT_COLOR_PALETTE,
  playerOrder: 'seat',
});

/** The seat-panel slots' payload: the seat, the viewer's seat (null for a watcher) and the state the last step left. */
interface SeatSlotProps {
  player: Player;
  playerSeat: number | null;
  current: State;
}
defineSlots<{
  /** Per-seat content under each token in the rail and beside it in the phone strip. */
  'player-strip-extra'?(props: SeatSlotProps): unknown;
  /** Per-seat content on an open card's info column. */
  'player-stats'?(props: SeatSlotProps): unknown;
  /** Per-seat content under an open card's token. */
  'player-token-extra'?(props: SeatSlotProps): unknown;
  /** Content under the seat list. */
  'sidebar-extra'?(props: { current: State; players: Player[] }): unknown;
  /** Replaces the Action Panel's control buttons; hold through `hold`, so keys, panel and board share one input state. */
  'action-panel'?(props: { controls: readonly RealtimeControl[]; held: readonly string[]; hold: (holder: string, control: string | readonly string[] | null) => void }): unknown;
  /**
   * The game's touch controls, such as BoardSmith's D-pad and action button, along the bottom of the board area. They
   * stay usable while the phone player list is open, and show only while the viewer may act, so hold no display of
   * game state. Hold through `hold` and draw `held`, as the board does. Place them by `useHandedness()`, and the
   * controls menu offers the player the choice of hand.
   */
  'touch-controls'?(props: { held: readonly string[]; hold: (holder: string, control: string | readonly string[] | null) => void }): unknown;
}>();

const state = shallowRef(createRealtimeControls(props.controls));
watch(() => props.controls, (controls) => {
  state.value = createRealtimeControls(controls);
});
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
  if (control === null || mayAct.value) state.value.hold(holder, control);
}
watch(mayAct, (may) => {
  if (!may) state.value.releaseAll();
});

const Surface = defineComponent({
  name: 'RealtimeSurface',
  setup: () => () => {
    if (view.value === null) return null;
    const drawn: RealtimeBoardProps<State> = { view: view.value, held: state.value.held.value, hold };
    return h(props.board, drawn);
  },
});

// Keeps its last list while no label changes, so the panel redraws only when a seat goes out or comes back.
const outLabels = computed<readonly (string | null)[]>((previous) => {
  const { seatOut } = props;
  const state = seatOut === undefined ? null : current.value;
  const labels = seatOut === undefined || state === null
    ? []
    : Array.from({ length: seats.value }, (_, index) => seatOut(index + 1, state));
  const same = previous !== undefined && previous.length === labels.length && labels.every((label, index) => label === previous[index]);
  return same ? previous : labels;
});

function seatPlayer(seatNumber: number): Player {
  const named = names.value[seatNumber - 1]!;
  const name = bots.value.includes(seatNumber) ? `${named} (bot)` : named;
  const player: Player = { seat: seatNumber, name, color: props.seatColors[seatNumber - 1] };
  const out = outLabels.value[seatNumber - 1] ?? null;
  return out === null ? player : { ...player, out };
}

const players = computed<Player[]>(() => {
  const all = Array.from({ length: seats.value }, (_, index) => seatPlayer(index + 1));
  if (props.playerOrder === 'seat') return all;
  return orderSeats(all.map((player) => player.seat), props.playerOrder).map((seatNumber) => all[seatNumber - 1]!);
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
const sidebarRail = ref(props.sidebarStartsCollapsed);
const menuCommands = createMenuCommands();
provide(MENU_COMMANDS_KEY, menuCommands);
const hideChrome = createHideChrome();
provide(HIDE_CHROME_KEY, hideChrome);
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
  const control = state.value.keyControl(event.code);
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
  state.value.releaseAll();
}

syncReducedMotionClass();

const hostChrome = shallowRef<HostChrome | null>(null);
function hearHost(news: RealtimeHostNews): void {
  if (news.type === 'safe_area') applySafeAreaInsets(news);
  else if (news.type === 'realtime_theme') applyTheme(news.theme, news.scheme === undefined ? undefined : { scheme: news.scheme });
  else {
    // The protocol checked it; reading it again keeps only the bar's own fields.
    const chrome = readHostChrome(news);
    if (typeof chrome !== 'string') hostChrome.value = chrome;
  }
}
let host: RealtimeHost | null = null;
const sendHostAction = (action: HostAction) => host?.action(action);

let client: RealtimeClient | null = null;
onMounted(() => {
  applyTheme();
  host = joinRealtimeHost(hearHost);
  window.addEventListener('keydown', keyDown);
  window.addEventListener('keyup', keyUp);
  window.addEventListener('blur', blurred);
  window.addEventListener('pointerdown', pointerDown, true);
  window.addEventListener('focusout', focusOut, true);
  const colors = props.seatColors.length;
  if (colors < props.game.seats.max) {
    stopped.value = `seatColors has ${colors} colour${colors === 1 ? '' : 's'}, but this game seats up to ${props.game.seats.max} players. `
      + 'Give RealtimeShell one colour for every seat.';
    return;
  }
  client = startRealtime({
    game: props.game,
    readInput: () => props.input(state.value.read()),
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
      :player-color-marks="playerColorMarks"
      :may-act="mayAct"
      :panel-token="panelToken"
      :connection="connection"
      v-model:sidebar-rail="sidebarRail"
      :chrome-hidden="hideChrome.hidden.value"
      v-model:mobile-expanded="mobileExpanded"
      :is-compact="layout.isCompact.value"
      drawer-leaves-controls
      :phone-strip-extra="phoneStripExtra"
      :host-chrome="hostChrome"
      @host-action="sendHostAction"
    >
      <template #board-notice>
        <p v-if="stopped !== null" class="realtime-shell__notice realtime-shell__notice--stopped" role="alert">The game stopped: {{ stopped }}</p>
        <p class="realtime-shell__notice" aria-hidden="true">{{ hostConnection }}</p>
        <p class="realtime-shell__notice" role="status" data-testid="bs-realtime-status">{{ notice }}</p>
      </template>
      <template #board><Surface /></template>
      <template v-if="$slots['touch-controls']" #touch-controls>
        <div v-show="mayAct" class="realtime-shell__touch-controls">
          <slot name="touch-controls" :held="state.held.value" :hold="hold"></slot>
        </div>
      </template>
      <template #controls>
        <ControlsMenu :handedness="handedControls > 0" :preferences="preferences" :commands="menuCommands.commands.value" />
      </template>
      <template v-if="mayAct" #action-panel>
        <slot name="action-panel" :controls="controls" :held="state.held.value" :hold="hold">
          <RealtimeControlPanel :controls="controls" :held="state.held.value" :hold="hold" />
        </slot>
      </template>
      <template #sidebar-extra>
        <slot name="sidebar-extra" :current="current" :players="players"></slot>
      </template>
      <template #player-stats="{ player }">
        <slot name="player-stats" :player="player" :player-seat="seat" :current="current"></slot>
      </template>
      <template #player-token-extra="{ player }">
        <slot name="player-token-extra" :player="player" :player-seat="seat" :current="current"></slot>
      </template>
      <template v-if="$slots['player-strip-extra']" #player-strip-extra="{ player }">
        <slot name="player-strip-extra" :player="player" :player-seat="seat" :current="current"></slot>
      </template>
    </PlayShell>
    <!-- Outside the shell, which the phone menu makes inert, so a screen reader hears the connection change whatever is open. -->
    <p class="sr-only" role="status" data-testid="bs-realtime-connection">{{ hostConnection }}</p>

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
}

.realtime-shell__notice:not(:empty) {
  padding: var(--bsg-s2) var(--bsg-s4);
}

.realtime-shell__notice--stopped {
  background: color-mix(in srgb, var(--bsg-danger) 25%, var(--bsg-surface));
}
</style>

<style scoped src="../components/sr-only.css"></style>
