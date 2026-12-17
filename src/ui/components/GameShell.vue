<script setup lang="ts">
import { ref, shallowRef, computed, watch, onMounted, onUnmounted, toRef, nextTick, defineAsyncComponent } from 'vue';
import { applyTheme } from '../theme.js';
import { applySafeAreaInsets } from '../safe-area.js';
import { TABLE_HOST_SOURCE, TABLE_PAGE_SOURCE, type DevHostMessage, type DevPageMessage, type TableHostMessage, type TableHostMessageOf, type TablePageMessage } from '../tableProtocol.js';
import { syncReducedMotionClass } from '../composables/reducedMotion.js';
import { consumeInitMessage, isOriginAllowed } from './GameShellInit.js';
import type { PresentationOverlay } from './auto-ui/presentation.js';
import { devUiNames, resolveUiComponent, withDevAutoUI, type GameUIRegistry } from '../game-uis.js';
import { selectArchetype } from './auto-ui/archetype-selector.js';
import {
  announceTurnChange,
  announceGameOver,
  describePlaying,
} from '../composables/liveRegionAnnouncer.js';
import { turnSequence, orderSeatsByTurn, type SeatActivityState } from '../../engine/flow/seat-activity.js';
import type { BoundaryKeyState } from '../../engine/flow/boundary-key.js';
import { audioService } from '../../client/audio.js';
import { applyViewPatch, diffView, patchView, type ViewPatch } from '../../session/view-patch.js';
import type { SeatView } from '../../session/utils.js';
import ActionPanel from './auto-ui/ActionPanel.vue';
import BoardErrorBoundary from './BoardErrorBoundary.vue';
import ControlsMenu from './ControlsMenu.vue';
import PlayShell, { type PhoneStripExtra, type PlayConnection } from './PlayShell.vue';
import type { PlayerColorMark } from './PlayersPanel.vue';
import { readTurnDeadlineFrame, useTurnDeadline, type TurnDeadlineFrame } from '../composables/useTurnDeadline.js';
import { useTeachingActions } from '../composables/useTeachingActions.js';
import { useDevDebugGate } from '../composables/useDevDebugGate.js';
import ZoomPreviewOverlay from './helpers/ZoomPreviewOverlay.vue';
import GameOverCard from './GameOverCard.vue';
import TutorialOverlay from './helpers/TutorialOverlay.vue';
import HintOverlay from './helpers/HintOverlay.vue';
import HeatmapOverlay from './helpers/HeatmapOverlay.vue';
import BoardMessage from './helpers/BoardMessage.vue';
import DisabledReasonTooltip from './helpers/DisabledReasonTooltip.vue';
import Toast from './Toast.vue';
import LiveRegions from './LiveRegions.vue';
import { createBoardInteraction } from '../composables/useBoardInteraction';
import { setupDragDropOrchestration } from '../composables/useDragDropTargets';
import { useTableSeat, provideTableSeat } from '../composables/useTableSeat.js';
import { tableBoardProps, type DisplayedGameState } from '../board-props.js';
import { useBoardFocusHandoff } from '../composables/useBoardFocusHandoff';
import { exposeDevtoolsSnapshot } from './GameShell.devtools.js';
import { useZoomPreview } from '../composables/useZoomPreview';
import { useBoardZoom } from '../composables/useBoardZoom';
import { useLayoutSize } from '../composables/useLayoutSize.js';
import { SETTLE_MS } from './board-settle';
import { useToast } from '../composables/useToast';
import type { ControllerActionResult } from '../composables/useActionController';
import type { PickChoicesResult, PickStepResponse } from '../composables/useActionControllerTypes.js';
import type { GameState } from '../../client/types.js';
import type { PlayerGameState } from '../../session/types.js';
import type { GameRootView } from '../types.js';
import type { PlayerPreferences } from '../player-preferences.js';
import turnNotificationSound from '../assets/turn-notification.mp3';
import { hostRefusal, readHostReply, usePlatformTransport } from '../composables/usePlatformTransport.js';
import { ErrorCode } from '../../types/protocol.js';
import { seatDisplay } from '../seat-display.js';
import { actionHelpPreference, hasActionHelp } from '../composables/actionHelp.js';
import { useActionBarStart } from '../composables/actionBarStart.js';
import { seatDisplayName } from '../../engine/element/seat-defaults.js';
import FirstTurnTipBanner from './FirstTurnTipBanner.vue';
import { safeHelpUrl, useFirstTurnTip } from '../composables/useFirstTurnTip.js';

interface GameShellProps {
  /**
   * Platform-only escape hatch that suppresses the entire Action Panel. Do not use
   * it from a game's own scaffold or bridge: every action a game offers is in the
   * Action Panel. Default: false.
   */
  platformActionPanelEscapeHatch?: boolean;
  /**
   * The game renders its own end-state UI inside its own board.
   * When true, both the default GameOverCard and any `#game-over` slot content
   * are suppressed: the game draws the outcome. The shell still announces the
   * result to screen readers when the ending is on screen; a board that holds
   * its result back calls `holdGameOverUntil`. Written `provides-own-game-over-ui`
   * or `providesOwnGameOverUi`. Default: false.
   */
  providesOwnGameOverUi?: boolean;
  /** Per-UI presentation overlay, keyed by element class, name or attribute, to visuals. */
  presentation?: PresentationOverlay;
  /**
   * The game's UI registry: every board it owns and which one ships. Built by
   * `defineGameUIs()` in the game's `src/ui/uis.ts`.
   *
   * Required, and the only way to supply a board: GameShell has no board slot.
   * A production build renders `registry.defaultName`, or `registry.phoneName`
   * at the compact size; every devUI() entry exists only under `boardsmith dev`
   * and is stripped from the bundle entirely.
   */
  uis: GameUIRegistry;
  /**
   * Origins allowed to send postMessages to this GameShell iframe.
   * When non-empty, a message whose `event.origin` is not in this list is
   * dropped before its payload is read. When empty or unset, every origin passes.
   *
   * Example: ['https://shufflewick.pub', 'http://localhost:5173']
   */
  trustedOrigins?: string[];
  /**
   * How the players panel orders seats. Default `'turn'`.
   *
   * - `'turn'`: the order the flow will actually take, from the running order
   *   `eachPlayer` resolved (`turnSequence`), so a rotating dealer, a reversed
   *   round, or a filtered round all read correctly with nothing to declare. Falls
   *   back to seat order when the flow has no order to report (a simultaneous
   *   step, a hand-rolled turn structure).
   * - `'seat'`: plain seat order.
   * - `number[]`: an explicit seat order, for turn orders the flow cannot express
   *   (e.g. players sorted by a role's printed rank). Seats you omit keep their
   *   seat-ordered place after the ones you name; no seat is ever dropped.
   *
   * The list is not rotated to put the acting player first, so rows keep their
   * place for spatial memory and screen readers. The acting seat is marked in place.
   */
  playerOrder?: 'turn' | 'seat' | number[];
  /**
   * Whether the players panel renders the shell's turn-status sentence ("Your
   * move" / "{name} is playing") on the active seat's card. Default `true`.
   *
   * Set `false` only when your `#player-stats` content already states turn
   * state for that seat — otherwise the card carries the same fact twice, and
   * per-seat height is the scarce resource in a panel with many players. The
   * turn cue itself does not depend on this: the indicator dot, the active-card
   * highlight, the turn-change pulse, and `aria-current` all remain.
   */
  showTurnStatus?: boolean;
  /**
   * Marks each seat card in the players panel with its player's colour:
   * `'stripe'` draws a stripe down the card's edge, `'name'` writes the name in
   * the colour where it reads on the card at WCAG AA, else in the normal text
   * colour. BoardSmith draws both, so the card stays the same in every game.
   * Default: none.
   */
  playerColorMarks?: readonly PlayerColorMark[];
  /**
   * Where the phone strip puts `#player-strip-extra`: `'beside'` each token,
   * or `'below'` it, which makes the strip taller but fits six seats with a
   * small score each in one row at 390px. Default `'beside'`.
   */
  phoneStripExtra?: PhoneStripExtra;
  /**
   * Writes the Action Panel's countdown line from the time left on the host's clock, in ms.
   * Default: "Time left: M:SS", or "H:MM:SS" from an hour up. At zero the panel always says it is
   * waiting for the server, and while the turn opens on watch time it writes how long the watching
   * lasts and the time to act after it. A custom UI draws its own countdown from `turnDeadline` on
   * the game context.
   */
  formatTurnDeadline?: (remainingMs: number) => string;
  /**
   * Start with the action bar collapsed to its thin line. Set it only
   * when the board offers every action, on the phone layout too: a closed bar
   * hides the actions the board leaves out. Each player may prefer Open in the
   * controls menu, saved under the game's `preferences`, which this needs; a host
   * may seed that pick. The automatic UI always starts open. Default:
   * false (open).
   */
  actionBarStartsCollapsed?: boolean;
  /**
   * Whether the action bar opens itself when an action starts while the player
   * has it down. Default: true. Set `false` only for a board that answers
   * every question, confirmation and Cancel itself, by keyboard and screen reader
   * too; the bar then stays where the player put it, and the toggle's mark still
   * says when it is their move.
   */
  actionBarOpensForActions?: boolean;
  /**
   * Start with the player sidebar collapsed to its rail. Only the
   * starting state: the player can still open it. Phones show their one-line
   * strip either way. Default: false (open).
   */
  sidebarStartsCollapsed?: boolean;
  /**
   * The game's own player preferences from `definePlayerPreferences`,
   * listed in the controls menu. Saved in this browser only.
   */
  preferences?: PlayerPreferences;
  /**
   * Optional single-sentence Turn 1 onboarding tip shown before the player's
   * first move. Also accepted from the host's `init` message (from `boardsmith.json` / `manifest.json`).
   */
  firstTurnTip?: string;
  /**
   * Optional URL to the game's tutorial or rules, shown as an inline "Tutorial & rules"
   * link inside the Turn 1 tip banner. Also accepted from the host's `init` message.
   */
  helpUrl?: string;
  /**
   * Optional handler invoked when the player activates the Turn 1 banner's inline
   * "Tutorial & rules" link. Over the iframe wire, a host sends `helpAction: true` in `init`
   * and listens for `{ type: 'help_requested' }`.
   */
  onHelp?: () => void;
}

const props = withDefaults(defineProps<GameShellProps>(), {
  platformActionPanelEscapeHatch: false,
  providesOwnGameOverUi: false,
  playerOrder: 'turn',
  showTurnStatus: true,
  actionBarOpensForActions: true,
});

// A game runs only inside a host's iframe; opened top-level there is no host, so the shell only says how to run it (#515).
const inHost = typeof window !== 'undefined' && window.parent !== window;

const isDevBuild = import.meta.env.DEV;
// import.meta.env.DEV stays inline so a production build folds it and drops the panel, its tabs and stylesheet (#1612).
const DebugPanel = import.meta.env.DEV ? defineAsyncComponent(() => import('./DebugPanel.vue')) : null;

// A devUI's SFC style is a side-effectful CSS import that survives tree-shaking; only treeshake-bundle.test.ts proves a UI is gone.
const registry = computed(() => withDevAutoUI(props.uis));
const layout = useLayoutSize();
const { isCompact } = layout;
const uiNames = computed(() => devUiNames(registry.value));
const selectedUiName = ref('');
const selectedUiComponent = computed(() =>
  resolveUiComponent(registry.value, selectedUiName.value, isDevBuild, layout.formFactor.value),
);
function postDevUiList(): void {
  if (!isDevBuild || !inHost) return;
  postToHost({ source: TABLE_PAGE_SOURCE, type: 'dev-ui-list', uis: uiNames.value });
}

const state = shallowRef<GameState | null>(null);
const isMyTurn = computed(() => state.value?.state.isMyTurn ?? false);

// Changes only with a view of that seat: a board shown the new seat over the old view reads private data that is not there (#1135).
const playerSeat = ref<number>(-1); // -1 means no seat assigned yet (spectator)
let seatFromHost = -1;
let heldView: SeatView | undefined;
const postToHost = (message: TablePageMessage | DevPageMessage) => window.parent.postMessage(message, '*');
const requestHostState = () => postToHost({ source: TABLE_PAGE_SOURCE, type: 'request-state' });

function patchedView(patch: ViewPatch): SeatView | undefined {
  try {
    return applyViewPatch(heldView, patch) as SeatView;
  } catch (error) {
    console.error(error);
    return undefined;
  }
}

function viewOfFrame(data: TableHostMessageOf<'game_state'>): SeatView | undefined {
  if (data.patch === undefined) return data.view;
  const view = patchedView(data.patch);
  if (view === undefined) requestHostState();
  return view;
}

function freezeView(value: unknown): void {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return;
  Object.freeze(value);
  for (const child of Object.values(value)) freezeView(child);
}
const teachingDisabled = ref(false);
const hostGameId = ref<string | null>(null);
const hostFirstTurnTip = ref<string | null>(null);
const hostHelpUrl = ref<string | null>(null);
const hostHelpAction = ref(false);

const debugExpanded = ref(false);
const devDebugGate = useDevDebugGate(debugExpanded);
const devDebugAvailable = devDebugGate.available;
const playShell = ref<InstanceType<typeof PlayShell> | null>(null);
const historyPanel = computed(() => playShell.value?.historyPanel ?? null);
const autoEndTurn = ref(true);

const sidebarRail = ref(props.sidebarStartsCollapsed);
const { actionBarMinimized, panelPreference, seed: seedActionPanel } = useActionBarStart(props.actionBarStartsCollapsed, props.preferences);
const mobileExpanded = ref<boolean>(false);

const boardregionEl = computed(() => playShell.value?.boardRegionEl ?? null);
const zoomContainerEl = computed(() => playShell.value?.zoomContainerEl ?? null);
const actionBarEl = computed(() => playShell.value?.actionBarEl ?? null);
const boardBoundary = ref<InstanceType<typeof BoardErrorBoundary> | null>(null);
const boardFailed = computed(() => boardBoundary.value?.failed ?? false);
const { zoomLevel, setZoom, resetZoom } = useBoardZoom({ regionEl: boardregionEl, boardEl: zoomContainerEl });

const connectionHealth = ref<'connecting' | 'connected' | 'stale'>('connecting');

const connectionIndicator = computed<PlayConnection | null>(() => {
  if (connectionHealth.value === 'connected') return null;
  return {
    tone: connectionHealth.value,
    title: connectionHealth.value === 'stale'
      ? 'Connection lost — reconnecting…'
      : 'Connecting…',
  };
});
let heartbeatTimer: ReturnType<typeof setTimeout> | null = null;

const winnerSeats = ref<number[]>([]);

const isDraw = ref(false);

const turnDeadlineFrame = ref<TurnDeadlineFrame | null>(null);
const turnDeadline = useTurnDeadline(turnDeadlineFrame);

const gameOverDismissed = ref(false);
let gameOverAnnounced = false;
function showResult(): void {
  boardregionEl.value?.focus();
  showGameOverResult();
}
function dismissGameOver(): void {
  gameOverDismissed.value = true;
  nextTick(() => boardregionEl.value?.focus());
}

const timeTravelState = ref<PlayerGameState | null>(null);
const timeTravelActionIndex = ref<number | null>(null);
const timeTravelDiff = ref<{ added: number[]; removed: number[]; changed: number[] } | null>(null);
const isViewingHistory = computed(() => timeTravelState.value !== null);

const debugHighlightedElementId = ref<number | null>(null);

const toast = useToast();

audioService.init({
  turnSoundUrl: turnNotificationSound,
});

const turnIsMine = computed<boolean | null>(() => (state.value ? state.value.state.isMyTurn : null));
watch(turnIsMine, (now, before) => {
  if (now === true && before === false) audioService.playTurnSound();
});

const isActionHelpVisible = actionHelpPreference().use('actionHelp');

const isSimultaneous = computed(() => {
  return (state.value?.flowState?.awaitingPlayers?.length ?? 0) > 0;
});

const hasHelpToShow = computed(() => hasActionHelp(availableActions.value, actionMetadata.value, isViewingHistory.value ? undefined : actionController.currentActionMeta.value?.help));

const gameView = computed<GameRootView | null>(() => {
  if (timeTravelState.value) {
    return timeTravelState.value.view;
  }
  return state.value?.state.view ?? null;
});

// flowState is nulled during time travel: there is no historical one, and live data over a historical board would mislead.
const displayedState = computed<DisplayedGameState | null>(() => {
  if (timeTravelState.value) {
    return state.value ? { ...state.value, state: timeTravelState.value, flowState: null } : null;
  }
  return state.value;
});

const displayedPlayers = computed(() => displayedState.value?.state.players ?? []);

const displayedMyPlayer = computed(() => displayedPlayers.value.find((player) => player.seat === playerSeat.value));
const displayedPlayerAt = (seat: number) => {
  const player = displayedPlayers.value.find((candidate) => candidate.seat === seat);
  if (!player) {
    throw new Error(
      `GameShell: the state on screen has no player at seat ${seat}, but the players panel shows that seat. ` +
      'Seats are fixed for a game, so every snapshot must list every seat; check the snapshot the debug panel time-travelled to.',
    );
  }
  return player;
};

function hostResult<T extends { success: boolean; error?: string }>(raw: Record<string, unknown>): T {
  const reply = readHostReply(raw);
  return { ...raw, success: reply.accepted, error: reply.accepted ? undefined : reply.error } as T;
}


// state, not displayedState: a submission must name the live round, and time travel nulls the displayed flow state.
const platformTransport = usePlatformTransport({
  boundaryState: () => state.value?.flowState as BoundaryKeyState | null | undefined,
});

const disconnectRefusals: string[] = [];

async function platformRequest(op: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const result = await platformTransport.request(op, payload);
  const reply = readHostReply(result);
  if (!reply.accepted && reply.errorCode === ErrorCode.NOT_CONNECTED && reply.error && connectionHealth.value === 'stale') {
    disconnectRefusals.push(reply.error);
  }
  return result;
}

function toastError(text: string): void {
  const held = disconnectRefusals.indexOf(text);
  if (held === -1) toast.error(text);
  else disconnectRefusals.splice(held, 1);
}

function toastRefusal(result: Record<string, unknown>, failed: string, unsupported?: string): void {
  const refusal = hostRefusal(result, failed, unsupported);
  if (refusal) toastError(refusal);
}

const boardInteraction = createBoardInteraction();

const tableSeat = useTableSeat({
  state,
  gameView,
  playerSeat,
  isMyTurn,
  boardInteraction,
  autoEndTurn,
  isViewingHistory,
  timeTravelDiff,
  platformRequest,
  requestHostState,
  presentation: toRef(props, 'presentation'),
  debugHighlight: debugHighlightedElementId,
  turnDeadline,
  sendAction: async (actionName, args) => {
    // Request/response, not fire-and-forget, so followUp, which chains the next action, reaches the controller.
    const result = await platformRequest('action', { actionName, args });
    return hostResult<ControllerActionResult>(result);
  },
  fetchPickChoices: async (actionName, selectionName, player, currentArgs) =>
    hostResult<PickChoicesResult>(await platformRequest('resolve_choices', {
      actionName, selectionName, player, args: currentArgs ?? {},
    })),
  cancelPendingAction: async (player) => {
    toastRefusal(await platformRequest('cancel_action', { player }), 'Could not cancel the action.');
  },
  pickStep: async (player, selectionName, value, actionName, initialArgs) =>
    hostResult<PickStepResponse>(await platformRequest('selection_step', {
      player, selectionName, value, actionName, initialArgs,
    })),
});
provideTableSeat(tableSeat);
const {
  controller: actionController,
  actionMetadata,
  disabledActions,
  availableActions,
  gatedIsMyTurn,
  gatedAvailableActions,
  gatedActionMetadata,
  gatedDisabledActions,
  gatedCanUndo,
  completed: myCompleted,
  dueSeats: dueSeatsNow,
  players,
  myPlayer,
  announcer,
  liveRegion: { polite: politeMessage, assertive: assertiveMessage },
  gameOverRevealed,
  gameOverHeld,
  showGameOverResult,
  menuCommands,
  hideChrome,
} = tableSeat;

// The session's formatted, seat-scoped messages are the only source; fix buildPlayerState, never add a second source.
const gameMessages = computed(() => state.value?.state?.messages ?? []);
const messageOffset = computed(() => state.value?.state?.messageOffset ?? 0);

const logEnd = computed(() => messageOffset.value + gameMessages.value.length);

const logReadWatermark = ref(0);

const unreadLogCount = computed(() =>
  Math.min(gameMessages.value.length, Math.max(0, logEnd.value - logReadWatermark.value))
);

watch(
  [mobileExpanded, logEnd, () => state.value?.state.gameInstanceId],
  ([expanded, end, game], previous) => {
    if (expanded) logReadWatermark.value = end;
    else if (previous?.[2] !== undefined && game !== previous[2]) logReadWatermark.value = 0;
    else if (end < logReadWatermark.value) logReadWatermark.value = end;
  },
  { immediate: true }
);

const panelPlayers = computed(() => {
  const all = players.value.map((p) => ({ ...p, name: seatDisplayName(p.seat, p.name) }));
  if (props.playerOrder === 'seat' || all.length < 2) return all;

  const sequence = Array.isArray(props.playerOrder)
    ? props.playerOrder
    : turnSequence(state.value?.flowState as SeatActivityState | null);
  if (sequence.length === 0) return all;

  const bySeat = new Map(all.map((p) => [p.seat, p]));
  return orderSeatsByTurn([...bySeat.keys()], sequence)
    .map((seat) => bySeat.get(seat))
    .filter((p): p is (typeof all)[number] => p !== undefined);
});

const gameOverWinners = computed(() =>
  winnerSeats.value
    .map((seat) => players.value.find((p: any) => p.seat === seat))
    .filter((p: any): p is NonNullable<typeof p> => p !== undefined)
);
const opponentPlayers = computed(() => players.value.filter(p => p.seat !== playerSeat.value));

const currentPlayerName = computed(() => {
  if (isSimultaneous.value) return '';
  const currentPos = state.value?.state?.currentPlayer;
  if (currentPos === undefined) return '';
  return seatDisplay(players.value, currentPos).name;
});
const awaitingPlayerNames = computed(() => {
  if (!isSimultaneous.value) return [];
  return dueSeatsNow.value
    .filter((seat) => seat !== playerSeat.value)
    .map((seat) => seatDisplay(players.value, seat));
});

const activePlayer = computed(() => {
  if (isSimultaneous.value) return null;
  const seat = state.value?.state?.currentPlayer;
  if (seat === undefined) return null;
  if (!players.value.some(pl => pl.seat === seat)) return null;
  return seatDisplay(players.value, seat);
});

const panelToken = computed(() => {
  if (isSimultaneous.value) {
    const me = myPlayer.value;
    if (!me || me.seat === undefined) return null;
    return { kind: 'you' as const, ...seatDisplay(players.value, me.seat) };
  }
  const active = activePlayer.value;
  return active ? { kind: 'active' as const, ...active } : null;
});

const currentPlayerColor = computed((): string | undefined => {
  const currentPos = state.value?.state?.currentPlayer;
  if (currentPos === undefined) return undefined;
  return seatDisplay(players.value, currentPos).color;
});

const boardPrompt = ref<string | null>(null);

function setBoardPrompt(prompt: string | null): void {
  boardPrompt.value = prompt;
}
watch(selectedUiComponent, () => setBoardPrompt(null));

async function handleUndo(): Promise<void> {
  // can-undo is only advisory to custom UIs, so undo refuses here or a custom UI could undo the live game during history (F-15).
  if (isViewingHistory.value) {
    toast.error('Return to the current position before undoing.');
    return;
  }
  toastRefusal(await platformRequest('undo', { player: playerSeat.value }), 'Undo failed.');
}

const boardProps = computed(() =>
  tableBoardProps(tableSeat, layout, {
    state: displayedState.value,
    players: displayedPlayers.value,
    myPlayer: displayedMyPlayer.value,
    gameView: gameView.value,
    playerSeat: playerSeat.value,
    isViewingHistory: isViewingHistory.value,
    undo: handleUndo,
    setBoardPrompt,
  }),
);

setupDragDropOrchestration({
  boardInteraction,
  actionController,
  actionMetadata,
  isMyTurn,
});

useBoardFocusHandoff(boardInteraction, zoomContainerEl);

if (isDevBuild && inHost) {
  onUnmounted(exposeDevtoolsSnapshot(window, () => ({
    seat: playerSeat.value,
    state: state.value?.state ?? null,
    availableActions: availableActions.value,
    actionMetadata: actionMetadata.value,
    boardInteraction: {
      currentAction: boardInteraction.currentAction,
      currentPickIndex: boardInteraction.currentPickIndex,
      validElements: boardInteraction.validElements,
    },
    flowDebugInfo: state.value?.state?.flowDebugInfo,
    pendingAction: state.value?.state?.pendingAction,
  })));
}

const { previewState } = useZoomPreview();

const isDemoRunning = computed(
  () => state.value?.state?.isDemoRunning ?? false
);

const demoControls = computed(
  () => state.value?.state?.demoControls
);

const DEMO_SPEEDS = [
  { label: 'Slow', delay: 2200 },
  { label: 'Normal', delay: 1200 },
  { label: 'Fast', delay: 500 },
] as const;

async function sendDemoControl(
  control: 'pause' | 'play' | 'step' | 'back',
  delay?: number
): Promise<void> {
  const result = await platformRequest('demo-control', delay !== undefined ? { control, delay } : { control });
  toastRefusal(result, 'Demo control failed.', 'This table does not support demo controls.');
}

function setDemoSpeed(delay: number): void {
  void sendDemoControl(demoControls.value?.paused ? 'pause' : 'play', delay);
}

const showHintProp = computed(() => state.value?.state?.hasBotPlayers);

const heatmapSupportedProp = computed<boolean>(
  () => selectArchetype(gameView.value?.children ?? []) === 'grid-board'
);

const teachingDisabledProp = computed<boolean>(
  () => state.value?.state?.teachingDisabled ?? teachingDisabled.value
);

const hintDisabledProp = computed(
  () => !isMyTurn.value || availableActions.value.length === 0
);

// Optimistic: the MCTS round trip takes about a second, and without instant feedback a second click sent visible:true twice.
const heatmapPending = ref<boolean | null>(null);
const heatmapToggling = ref(false);

const isHeatmapVisibleProp = computed(() =>
  heatmapPending.value !== null
    ? heatmapPending.value
    : (state.value?.state?.heatmap?.visible ?? false)
);

const { handleTeachingAction } = useTeachingActions({
  platformRequest,
  playerSeat,
  isDemoRunning,
  isHeatmapVisible: () => isHeatmapVisibleProp.value,
  heatmapPending,
  heatmapToggling,
  toast: { show: toast.show, remove: toast.remove, error: toastError },
});

const firstTurnTipState = useFirstTurnTip({
  tip: computed(() => props.firstTurnTip ?? hostFirstTurnTip.value),
  gameKey: computed(() => hostGameId.value ?? props.preferences?.game ?? gameView.value?.className ?? gameView.value?.name ?? null),
  isMyTurn: gatedIsMyTurn,
  completed: myCompleted,
  availableActions: gatedAvailableActions,
  actionsThisTurn: computed(() => state.value?.state.actionsThisTurn ?? 0),
  gameOver: computed(() => state.value?.flowState?.complete === true || gameOverRevealed.value),
  inTutorial: computed(() => state.value?.state?.tutorial !== undefined),
  isDemoRunning,
  isViewingHistory,
  playerSeat,
  lastActionResult: actionController.lastActionResult,
  bridgeAutoExecutingCount: tableSeat.bridgeAutoExecutingCount,
  currentAction: actionController.currentAction,
  currentPickName: computed(() => actionController.currentPick.value?.name ?? null),
  boardInteraction,
  boardRoot: zoomContainerEl,
  actionBarRoot: actionBarEl,
  helpUrl: computed(() => safeHelpUrl(hostHelpUrl.value) ?? safeHelpUrl(props.helpUrl)),
  hasHelpAction: computed(() => typeof props.onHelp === 'function' || hostHelpAction.value),
  triggerHelp: () => {
    if (typeof props.onHelp === 'function') {
      props.onHelp();
      return;
    }
    if (hostHelpAction.value && inHost) {
      postToHost({ source: TABLE_PAGE_SOURCE, type: 'help_requested' });
    }
  },
});

// On first load the tree is built detached, so a board mounted in the same pass finds no #bs-game-modal and its Teleport throws.
const shellMounted = ref(false);
onMounted(() => {
  shellMounted.value = true;
});

syncReducedMotionClass();

onMounted(async () => {
  applyTheme();

  if (inHost) {
    // Sent first and unconditionally: a cross-origin host cannot see this frame, so only this tells a dead bundle from an idle board.
    postToHost({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });
  }
});

onUnmounted(() => {
  if (heartbeatTimer !== null) clearTimeout(heartbeatTimer);
  if (platformMessageHandler) {
    window.removeEventListener('message', platformMessageHandler);
  }
  platformTransport.rejectAll('GameShell unmounted');
});

let platformMessageHandler: ((event: MessageEvent) => void) | null = null;

if (inHost) {
  platformMessageHandler = (event: MessageEvent) => {
    // event.origin is browser-enforced, unlike event.data; with no trustedOrigins every origin passes until the host sets them.
    if (!isOriginAllowed(event.origin, props.trustedOrigins)) return;
    // Any frame or popup can post here; only the host page may drive the shell (#719).
    if (event.source !== window.parent) return;

    if (!event.data || event.data.source !== TABLE_HOST_SOURCE) return;
    const data = event.data as TableHostMessage | DevHostMessage;

    if (data.type === 'init') {
      seatFromHost = data.seat;
      teachingDisabled.value = data.teachingDisabled === true;
      hostGameId.value = typeof data.gameId === 'string' && data.gameId.trim().length > 0 ? data.gameId.trim() : null;
      hostFirstTurnTip.value = typeof data.firstTurnTip === 'string' ? data.firstTurnTip : null;
      hostHelpUrl.value = typeof data.helpUrl === 'string' ? data.helpUrl : null;
      hostHelpAction.value = data.helpAction === true;
      seedActionPanel(data.actionPanel);
      consumeInitMessage(data, { applyTheme });
    }

    if (data.type === 'safe_area') {
      applySafeAreaInsets(data);
      return;
    }

    if (data.type === 'server_response') {
      platformTransport.handleResponse(data);
      return;
    }

    if (data.type === 'dev-ui-select' && isDevBuild) {
      selectedUiName.value = typeof data.name === 'string' ? data.name : '';
      return;
    }
    if (data.type === 'dev-ui-list-request' && isDevBuild) {
      postDevUiList();
      return;
    }

    if (isDevBuild && devDebugGate.handleMessage(data)) return;

    if (data.type === 'game_state') {
      const view = viewOfFrame(data);
      if (!view?.state) return;

      // Assigned whole: hand-mapping fields here caused the recurring 'works in dev, broken in the iframe' bugs.
      playerSeat.value = seatFromHost;
      const incoming = { flowState: view.flowState, state: view.state };
      const held = state.value ? { flowState: state.value.flowState, state: state.value.state } : undefined;
      const shared = held && data.patch === undefined ? (patchView(held, diffView(held, incoming)) as typeof incoming) : incoming;
      freezeView(shared);
      heldView = { ...view, ...shared };
      state.value = {
        ...shared,
        playerSeat: seatFromHost,
        isSpectator: false,
      } as any;

      winnerSeats.value =
        Array.isArray(data.winners) &&
        (data.winners as unknown[]).every((n: unknown) => typeof n === 'number')
          ? (data.winners as number[])
          : [];

      isDraw.value = data.isDraw === true;

      const deadline = readTurnDeadlineFrame(data);
      if (deadline.error) console.error(deadline.error);
      turnDeadlineFrame.value = deadline.frame;
    }

    if (data.type === 'heartbeat') {
      connectionHealth.value = 'connected';
      disconnectRefusals.length = 0;
      if (heartbeatTimer !== null) clearTimeout(heartbeatTimer);
      heartbeatTimer = setTimeout(() => {
        connectionHealth.value = 'stale';
      }, 10_000);
    }
  };
  window.addEventListener('message', platformMessageHandler);
  postDevUiList();
  if (isDevBuild) {
    watch(debugExpanded, (open) => {
      postToHost({ source: TABLE_PAGE_SOURCE, type: 'dev-debug-state', open });
    });
  }
}

function handleSwitchPlayer(position: number) {
  void platformRequest('debug:switch-seat', { seat: position })
    .then((result) => toastRefusal(result, 'Could not switch seats.'));
}

function handleRestartGame() {
  void platformRequest('debug:restart', {}).then((result) => toastRefusal(result, 'Could not start a new game.'));
}

function handleTimeTravel(
  historicalState: PlayerGameState | null,
  actionIndex: number | null,
  diff: { added: number[]; removed: number[]; changed: number[] } | null
) {
  timeTravelState.value = historicalState;
  timeTravelActionIndex.value = actionIndex;
  timeTravelDiff.value = diff;
}

watch(() => state.value?.state.gameInstanceId, (game, previous) => {
  if (previous !== undefined && game !== previous) handleTimeTravel(null, null, null);
});

function handleHighlightElement(elementId: number | null) {
  debugHighlightedElementId.value = elementId;
}

// Write only through announcer.announce(): a raw write races its deferred commit and a descendant's announce can clobber it.

watch(isMyTurn, (newVal) => {
  const text = announceTurnChange(newVal);
  if (text) {
    announcer.announce(text);
  }
}, { immediate: false });

watch(
  () => state.value?.flowState?.complete,
  (newComplete) => {
    if (!newComplete) {
      gameOverDismissed.value = false;
      gameOverAnnounced = false;
    }
  },
  { immediate: false },
);

watch(
  () => state.value?.flowState?.complete,
  (newComplete, oldComplete) => {
    if (newComplete && !oldComplete) {
      if (isDemoRunning.value) {
        void platformRequest('demo-stop', {}).then((result) => toastRefusal(result, 'Failed to stop demo.'));
      }
    }
  },
  { immediate: false },
);

watch(
  gameOverRevealed,
  (revealed) => {
    if (!revealed || gameOverAnnounced) return;
    gameOverAnnounced = true;
    if (inHost) postToHost({ source: TABLE_PAGE_SOURCE, type: 'game_over_shown' });
    const winnerNames = winnerSeats.value.map((seat) => seatDisplay(players.value, seat).name);
    announcer.announce(announceGameOver(winnerNames, isDraw.value), { assertive: true });
  },
  { flush: 'post' },
);

watch(
  () => (isMyTurn.value ? '' : describePlaying(awaitingPlayerNames.value.map((p) => p.name))),
  (text) => {
    if (text) announcer.announce(text);
  },
  { immediate: false },
);

// The only place a failed action toasts; watches errorTick because a retried identical failure leaves lastError unchanged (CR-01).
watch(actionController.errorTick, () => {
  const err = actionController.lastError.value;
  if (!err) return;
  toastError(err);
  announcer.announce(err, { assertive: true });
}, { immediate: false });

watch(actionController.holdNotice, (notice) => {
  if (!notice) return;
  toast.info(notice.reason, 4000);
  announcer.announce(notice.reason);
});

// Do not change the zoom container's max-content width; this warns once per session about a 0x0 board, skipping hidden ones.
if (isDevBuild) {
  let warned0x0 = false;
  let pending0x0Check: ReturnType<typeof setTimeout> | undefined;
  onUnmounted(() => clearTimeout(pending0x0Check));
  watch(gameView, async (view) => {
    if (!view || warned0x0) return;
    await nextTick();
    if (pending0x0Check !== undefined) clearTimeout(pending0x0Check);
    pending0x0Check = setTimeout(() => {
      pending0x0Check = undefined;
      if (warned0x0) return;
      const el = zoomContainerEl.value;
      if (!el || el.children.length === 0) return;
      // A display:none ancestor nulls offsetParent, but so does position:fixed while rendered, so fixed boards are still measured.
      if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') return;
      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) {
        warned0x0 = true;
        console.error(
          "Custom board failed to render: the board measured 0×0 after game state arrived. " +
          "This usually means a percentage-width or container-type board is collapsing inside GameShell's " +
          "zoom container ('.game-shell__zoom-container { width: max-content }'). Give your board's root " +
          "element a definite width (not 100%), or pin it to the region with useBoardSize() from " +
          'boardsmith/ui — see the "Board Sizing" section of docs/custom-ui-guide.md.'
        );
      }
    }, SETTLE_MS);
  }, { immediate: false });
}

defineExpose({
  state: displayedState,
  gameView,
  players: displayedPlayers,
  myPlayer: displayedMyPlayer,
  playerSeat,
  isMyTurn: gatedIsMyTurn,
  availableActions: gatedAvailableActions,
  actionController,
});

</script>

<template>
  <div v-if="!inHost" class="game-shell game-shell--outside-host">
    <p class="outside-host">This game runs inside a host. Start it with <code>boardsmith dev</code> or play it on Shufflewick.</p>
  </div>
  <div v-else class="game-shell" :data-bs-game-over="gameOverRevealed || undefined">
    <a class="sr-skip" href="#main">Skip to game board</a>

    <h1 class="vh">BoardSmith — game board</h1>

    <LiveRegions :polite="politeMessage" :assertive="assertiveMessage" />
    <!-- Always mounted: assistive tech registers a live region only if it exists before its text arrives. -->
    <span class="vh" aria-live="polite">{{ (isMyTurn || awaitingPlayerNames.length) ? (boardPrompt ?? actionController.currentPick.value?.prompt) : '' }}</span>

    <PlayShell
      ref="playShell"
      :board-failed="boardFailed"
      :players="panelPlayers"
      :player-seat="playerSeat"
      :due-seats="dueSeatsNow"
      :show-turn-status="props.showTurnStatus"
      :player-color-marks="props.playerColorMarks"
      :messages="gameMessages"
      :message-offset="messageOffset"
      :unread-log-count="unreadLogCount"
      :may-act="isMyTurn"
      :available-actions="gatedAvailableActions"
      :action-metadata="gatedActionMetadata"
      :disabled-actions="gatedDisabledActions"
      :is-action-help-visible="isActionHelpVisible"
      :panel-token="panelToken"
      :prompt="boardPrompt ?? actionController.currentPick.value?.prompt"
      :awaiting-players="awaitingPlayerNames"
      :current-player-name="currentPlayerName"
      :current-player-color="currentPlayerColor"
      :completed="myCompleted"
      :can-undo="gatedCanUndo"
      :platform-action-panel-escape-hatch="props.platformActionPanelEscapeHatch"
      :connection="connectionIndicator"
      :zoom-level="zoomLevel"
      v-model:sidebar-rail="sidebarRail"
      v-model:action-bar-minimized="actionBarMinimized"
      :chrome-hidden="hideChrome.hidden.value && !isViewingHistory"
      :action-bar-opens-for-actions="props.actionBarOpensForActions"
      v-model:mobile-expanded="mobileExpanded"
      :is-compact="isCompact"
      :phone-strip-extra="props.phoneStripExtra"
      @undo="handleUndo"
    >
      <template v-if="firstTurnTipState.visible.value && firstTurnTipState.tip.value" #board-notice>
        <FirstTurnTipBanner
          :tip="firstTurnTipState.tip.value"
          :help-url="firstTurnTipState.helpUrl.value"
          :has-help-action="firstTurnTipState.hasHelpAction.value"
          @dismiss="firstTurnTipState.dismiss()"
          @help="firstTurnTipState.triggerHelp()"
        />
      </template>

      <template #board-overlays>
        <template v-if="gameOverRevealed && !props.providesOwnGameOverUi && !gameOverDismissed">
          <slot
            v-if="$slots['game-over']"
            name="game-over"
            :winners="gameOverWinners"
            :players="players"
            :is-draw="isDraw"
            :dismiss="dismissGameOver"
          />
          <GameOverCard
            v-else
            :winner-seats="winnerSeats"
            :players="players"
            :is-draw="isDraw"
            @dismiss="dismissGameOver"
          />
        </template>
        <button
          v-if="gameOverHeld"
          type="button"
          class="bsg-show-result"
          data-testid="bs-show-result"
          @click="showResult"
        >Show result</button>
        <TutorialOverlay />
        <HintOverlay />
        <HeatmapOverlay />
        <BoardMessage
          v-if="state?.state?.narration?.text"
          variant="narration"
          :visible="true"
        >{{ state?.state?.narration?.text }}</BoardMessage>
        <div
          v-if="isDemoRunning && demoControls"
          class="bsg-demo-controls"
          role="group"
          aria-label="bot demo playback controls"
        >
          <div class="bsg-demo-controls__speeds" role="group" aria-label="Speed">
            <button
              v-for="s in DEMO_SPEEDS"
              :key="s.label"
              type="button"
              class="bsg-demo-btn bsg-demo-btn--speed"
              :class="{ 'is-active': demoControls.delay === s.delay }"
              :aria-pressed="demoControls.delay === s.delay"
              @click="setDemoSpeed(s.delay)"
            >{{ s.label }}</button>
          </div>
          <span class="bsg-demo-controls__sep" aria-hidden="true"></span>
          <button
            type="button"
            class="bsg-demo-btn"
            :disabled="!demoControls.canStepBack"
            aria-label="Step back one move"
            title="Step back"
            @click="sendDemoControl('back')"
          >◀</button>
          <button
            type="button"
            class="bsg-demo-btn bsg-demo-btn--play"
            :aria-label="demoControls.paused ? 'Play' : 'Pause'"
            :title="demoControls.paused ? 'Play' : 'Pause'"
            @click="sendDemoControl(demoControls.paused ? 'play' : 'pause')"
          >{{ demoControls.paused ? '▶' : '⏸' }}</button>
          <button
            type="button"
            class="bsg-demo-btn"
            aria-label="Step forward one move"
            title="Step forward"
            @click="sendDemoControl('step')"
          >▶❘</button>
          <span class="bsg-demo-controls__sep" aria-hidden="true"></span>
          <button
            type="button"
            class="bsg-demo-btn bsg-demo-btn--stop"
            aria-label="Stop demo"
            @click="handleTeachingAction('demo-toggle')"
          >Stop</button>
        </div>
      </template>

      <template #board>
        <!-- Every actionability signal is gated on isViewingHistory: the board draws history, and an ungated click commits to the live game (#520). -->
        <template v-if="shellMounted">
        <BoardErrorBoundary v-if="selectedUiComponent" ref="boardBoundary" :state="gameView" :board="selectedUiComponent">
          <component
            :is="selectedUiComponent"
            v-bind="boardProps"
          />
        </BoardErrorBoundary>
        <div v-else class="empty-game-area">
          <p>No board to render. Mark one UI with defaultUI() in src/ui/uis.ts.</p>
        </div>
        </template>
      </template>

      <template #sidebar-extra>
        <slot name="sidebar-extra"
          :state="displayedState"
          :game-view="gameView"
          :players="displayedPlayers"
        ></slot>
      </template>

      <template #player-token-extra="{ player }">
        <slot
          name="player-token-extra"
          :player="player"
          :game-view="gameView"
          :player-seat="playerSeat"
        ></slot>
      </template>

      <template v-if="$slots['player-strip-extra']" #player-strip-extra="{ player }">
        <slot
          name="player-strip-extra"
          :player="displayedPlayerAt(player.seat)"
          :game-view="gameView"
          :player-seat="playerSeat"
        ></slot>
      </template>

      <template #player-stats="{ player }">
        <slot
          name="player-stats"
          :player="displayedPlayerAt(player.seat)"
          :game-view="gameView"
          :players="displayedPlayers"
          :player-seat="playerSeat"
          :is-my-turn="gatedIsMyTurn"
          :available-actions="gatedAvailableActions"
          :action-controller="actionController"
        ></slot>
      </template>

      <template #controls>
        <ControlsMenu
          class="actionbar-controls"
          :play="{ autoEndTurn, zoom: zoomLevel, canUndo: gatedCanUndo }"
          @update:auto-end-turn="autoEndTurn = $event"
          @update:zoom="setZoom"
          @reset-zoom="resetZoom"
          :show-hint="showHintProp"
          :hint-disabled="hintDisabledProp"
          :is-demo-running="isDemoRunning"
          :is-heatmap-visible="isHeatmapVisibleProp"
          :heatmap-supported="heatmapSupportedProp"
          :has-action-help="hasHelpToShow"
          :teaching-disabled="teachingDisabledProp"
          :preferences="preferences"
          :panel-preference="panelPreference"
          :commands="menuCommands.commands.value"
          @undo="handleUndo"
          @teaching-action="handleTeachingAction"
        />
      </template>

      <template #action-panel>
        <slot name="action-panel" :board-failed="boardFailed">
          <ActionPanel
            :available-actions="gatedAvailableActions"
            :action-metadata="gatedActionMetadata"
            :is-action-help-visible="isActionHelpVisible"
            :disabled-actions="gatedDisabledActions"
            :is-my-turn="gatedIsMyTurn"
            :completed="myCompleted"
            :can-undo="gatedCanUndo"
            :messages="gameMessages"
            :current-player-name="currentPlayerName"
            :current-player-color="currentPlayerColor"
            :awaiting-players="awaitingPlayerNames"
            :board-failed="boardFailed"
            :format-turn-deadline="props.formatTurnDeadline"
            @undo="handleUndo"
          />
        </slot>
      </template>

      <template #actionbar-extra>
        <div v-if="isViewingHistory" class="time-travel-banner">
          <span class="time-travel-icon">⏰</span>
          Viewing historical state (action {{ timeTravelActionIndex }}) - Actions disabled
        </div>
      </template>

      <template v-if="isDevBuild && devDebugAvailable" #debug>
    <DebugPanel
      v-if="isDevBuild && devDebugAvailable"
      :state="state"
      :player-seat="playerSeat"
      :history-has-messages="historyPanel?.hasMessages ?? false"
      v-model:expanded="debugExpanded"
      @switch-player="handleSwitchPlayer"
      @restart-game="handleRestartGame"
      @time-travel="handleTimeTravel"
      @highlight-element="handleHighlightElement"
      @copy-history="() => historyPanel?.copyHistory()"
      @clear-history="() => historyPanel?.clearHistory()"
    />
      </template>

    </PlayShell>

    <ZoomPreviewOverlay :preview-state="previewState" />

    <DisabledReasonTooltip />
    <Toast />
  </div>
</template>

<!-- Global (non-scoped) a11y primitives owned by GameShell — covers all
     descendant components including those in slots and child trees. -->
<style>
:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--bsg-bg), 0 0 0 4px var(--bsg-accent);
  border-radius: var(--bsg-r-sm);
}

.vh {
  position: absolute !important;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

.sr-skip {
  position: fixed;
  top: calc(8px + var(--bsg-safe-top));
  left: calc(8px + var(--bsg-safe-left));
  z-index: 200;
  background: var(--bsg-surface);
  color: var(--bsg-ink);
  border: 1px solid var(--bsg-line-2);
  border-radius: var(--bsg-r-sm);
  padding: 10px 14px;
  font-weight: 700;
  transform: translateY(calc(-100% - 8px - var(--bsg-safe-top)));
  transition: transform .15s;
  text-decoration: none;
}

.sr-skip:focus {
  transform: none;
}

.bsg-first-turn-tip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--bsg-s2, 8px);
  padding: 6px 10px 6px calc(12px + var(--bsg-rail-toggle-reach, 0px));
  background: var(--bsg-surface-2);
  border-bottom: 1px solid var(--bsg-line-2);
  border-left: 3px solid var(--bsg-accent);
  color: var(--bsg-ink);
  font-family: var(--bsg-font);
  font-size: var(--bsg-text-sm, 0.875rem);
  line-height: 1.35;
  min-width: 0;
  box-sizing: border-box;
}

.bsg-first-turn-tip__body {
  margin: 0;
  min-width: 0;
  flex: 1;
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 10px;
  overflow-wrap: break-word;
}

.bsg-first-turn-tip__text {
  color: var(--bsg-ink);
}

.bsg-first-turn-tip__help {
  background: none;
  border: none;
  padding: 0;
  color: var(--bsg-accent);
  font: inherit;
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
  white-space: nowrap;
}

@media (hover: hover) {
  .bsg-first-turn-tip__help:hover {
    opacity: 0.85;
  }
}

.bsg-first-turn-tip__dismiss {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 32px;
  min-height: 32px;
  padding: 0;
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--bsg-r-sm, 6px);
  color: var(--bsg-ink-2);
  font-size: 0.9rem;
  line-height: 1;
  cursor: pointer;
}

@media (pointer: coarse) {
  .bsg-first-turn-tip__dismiss {
    min-width: var(--bsg-tap-min, 44px);
    min-height: var(--bsg-tap-min, 44px);
  }
}

@media (hover: hover) {
  .bsg-first-turn-tip__dismiss:hover {
    background: var(--bsg-selectable);
    border-color: var(--bsg-line-2);
    color: var(--bsg-ink);
  }
}

[data-bs-first-turn-pulse]:not(:focus-visible) {
  animation: bsg-first-turn-pulse 1.8s var(--bsg-ease, ease-in-out) infinite;
}

svg [data-bs-first-turn-pulse]:not(:focus-visible) {
  animation: bsg-first-turn-pulse-svg 1.8s var(--bsg-ease, ease-in-out) infinite;
  box-shadow: none;
}

@keyframes bsg-first-turn-pulse {
  0%,
  100% {
    box-shadow: 0 0 0 1px var(--bsg-accent), 0 0 0 2px color-mix(in srgb, var(--bsg-accent) 32%, transparent);
  }
  50% {
    box-shadow: 0 0 0 2px var(--bsg-accent), 0 0 0 6px color-mix(in srgb, var(--bsg-accent) 0%, transparent);
  }
}

@keyframes bsg-first-turn-pulse-svg {
  0%,
  100% {
    filter: drop-shadow(0 0 2px var(--bsg-accent));
  }
  50% {
    filter: drop-shadow(0 0 7px var(--bsg-accent));
  }
}

.bs-reduce-motion [data-bs-first-turn-pulse]:not(:focus-visible) {
  animation: none;
  box-shadow: 0 0 0 2px var(--bsg-accent);
}

.bs-reduce-motion svg [data-bs-first-turn-pulse]:not(:focus-visible) {
  animation: none;
  box-shadow: none;
  filter: drop-shadow(0 0 3px var(--bsg-accent));
}

@media (prefers-reduced-motion: reduce) {
  [data-bs-first-turn-pulse]:not(:focus-visible) {
    animation: none;
    box-shadow: 0 0 0 2px var(--bsg-accent);
  }

  svg [data-bs-first-turn-pulse]:not(:focus-visible) {
    animation: none;
    box-shadow: none;
    filter: drop-shadow(0 0 3px var(--bsg-accent));
  }
}
</style>

<style scoped>
/* An iframe's document defaults to opaque white, so a transparent shell would show white, not the host. */
.game-shell {
  min-height: 100%;
  height: 100vh; /* fallback: browsers without dvh support */
  height: 100dvh;
  font-family: var(--bsg-font);
  background: var(--bsg-bg);
  color: var(--bsg-ink);
}

.game-shell .game-shell__game {
  min-height: 100%;
  height: 100%;
}

.game-shell--outside-host {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}
.outside-host {
  max-width: 36rem;
  font-size: 1.1rem;
  line-height: 1.5;
  text-align: center;
}

.bsg-show-result {
  position: absolute;
  bottom: calc(var(--bsg-bar-clearance) + 12px);
  left: 50%;
  transform: translateX(-50%);
  z-index: 34;
  min-height: 44px;
  padding: 0 18px;
  background: var(--bsg-surface-2);
  border: 1px solid var(--bsg-line-2);
  border-radius: var(--bsg-r-pill, 999px);
  box-shadow: var(--bsg-shadow);
  color: var(--bsg-ink);
  font-size: 0.95rem;
  cursor: pointer;
}
@media (hover: hover) {
  .bsg-show-result:hover {
    border-color: var(--bsg-accent);
    background: var(--bsg-selectable);
  }
}
.bsg-demo-controls {
  position: fixed;
  bottom: calc(var(--bsg-bar-clearance) + var(--bsg-panel-gap));
  left: 50%;
  transform: translateX(-50%);
  z-index: 34;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  background: var(--bsg-surface-2);
  border: 1px solid var(--bsg-line-2);
  border-radius: var(--bsg-r-pill, 999px);
  box-shadow: var(--bsg-shadow);
}
.bsg-demo-controls__speeds {
  display: flex;
  gap: 4px;
}
.bsg-demo-controls__sep {
  width: 1px;
  align-self: stretch;
  margin: 2px 2px;
  background: var(--bsg-line-2);
}
.bsg-demo-btn {
  min-height: 36px;
  min-width: 36px;
  padding: 0 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--bsg-surface-3);
  border: 1px solid var(--bsg-line);
  border-radius: var(--bsg-r-md, 8px);
  color: var(--bsg-ink);
  font-size: 0.95rem;
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s;
}
@media (hover: hover) {
  .bsg-demo-btn:hover:not(:disabled) {
    border-color: var(--bsg-accent);
    background: var(--bsg-selectable);
  }
}
.bsg-demo-btn--speed {
  font-size: 0.8rem;
  padding: 0 10px;
}
.bsg-demo-btn--speed.is-active {
  background: var(--bsg-accent);
  color: var(--bsg-accent-ink);
  border-color: var(--bsg-accent);
}
.bsg-demo-btn--play {
  font-size: 1.05rem;
}
.bsg-demo-btn--stop {
  font-size: 0.8rem;
  color: var(--bsg-ink-2);
}
.bsg-demo-btn:disabled {
  background: var(--bsg-disabled-surface);
  color: var(--bsg-disabled-ink);
  border-color: var(--bsg-line);
  cursor: not-allowed;
}
.time-travel-banner {
  background: color-mix(in srgb, var(--bsg-warn) 20%, transparent);
  border: 1px solid var(--bsg-warn);
  color: var(--bsg-warn);
  padding: 8px 16px;
  border-radius: 6px;
  margin-top: 8px;
  font-size: 0.9rem;
  display: flex;
  align-items: center;
  gap: 8px;
}

.time-travel-icon {
  font-size: 1.1rem;
}

.empty-game-area {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  min-height: 300px;
  color: var(--bsg-ink-2);
  background: var(--bsg-field);
  border-radius: 12px;
}
</style>
