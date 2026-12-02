import { computed, provide, type ComputedRef, type Ref } from 'vue';
import type { GameState } from '../../client/types.js';
import { dueSeats as dueSeatsOf } from '../../engine/flow/seat-activity.js';
import type { GameRootView } from '../types.js';
import type { BoardInteraction } from './useBoardInteraction.js';
import { ANIMATION_EVENTS_KEY, createAnimationEvents, type UseAnimationEventsReturn } from './useAnimationEvents.js';
import { ANNOUNCER_KEY, createLiveRegion, type LiveRegion, type UseAnnouncerReturn } from './useAnnouncer.js';
import { GAME_OVER_HOLDS_KEY, createGameOverReveal } from './useGameOverReveal.js';
import { MENU_COMMANDS_KEY, createMenuCommands } from './menuCommands.js';
import { HIDE_CHROME_KEY, createHideChrome } from './hideChrome.js';
import { REQUEST_HOST_STATE_KEY } from './requestHostState.js';
import { gameContextProvisions, type GameContextPlayer, type TimeTravelDiff } from './useGameContext.js';
import type { TurnDeadline } from './useTurnDeadline.js';
import type { EnrichedActionMetadata } from './useActionControllerTypes.js';
import { useTableActionWiring, type Provision, type TableActionWiring, type TableActionWiringOptions } from './useTableActionWiring.js';

type SeatTransport = Omit<
  TableActionWiringOptions,
  | 'seatState'
  | 'boardInteraction'
  | 'autoEndTurn'
  | 'isViewingHistory'
  | 'availableActions'
  | 'isMyTurn'
  | 'playerSeat'
  | 'gameView'
  | 'completed'
  | 'animationEvents'
>;

interface TableSeatOptions extends SeatTransport {
  state: Ref<GameState | null>;
  gameView: ComputedRef<GameRootView | null>;
  playerSeat: Ref<number>;
  isMyTurn: Ref<boolean> | ComputedRef<boolean>;
  boardInteraction: BoardInteraction;
  autoEndTurn: Ref<boolean>;
  isViewingHistory: Ref<boolean>;
  timeTravelDiff: Ref<TimeTravelDiff | null>;
  platformRequest: (op: string, payload: Record<string, unknown>) => Promise<Record<string, unknown>>;
  requestHostState: () => void;
  presentation: Ref<unknown>;
  debugHighlight: Ref<number | null>;
  turnDeadline: ComputedRef<TurnDeadline | null>;
}

export interface TableSeat extends TableActionWiring {
  availableActions: ComputedRef<string[]>;
  gatedIsMyTurn: ComputedRef<boolean>;
  gatedAvailableActions: ComputedRef<string[]>;
  gatedActionMetadata: ComputedRef<Record<string, EnrichedActionMetadata>>;
  gatedDisabledActions: ComputedRef<Record<string, string> | undefined>;
  gatedCanUndo: ComputedRef<boolean>;
  completed: ComputedRef<boolean>;
  dueSeats: ComputedRef<number[]>;
  players: ComputedRef<GameContextPlayer[]>;
  myPlayer: ComputedRef<GameContextPlayer | undefined>;
  animationEvents: UseAnimationEventsReturn;
  announcer: UseAnnouncerReturn;
  liveRegion: LiveRegion;
  gameOverRevealed: ComputedRef<boolean>;
  gameOverHeld: ComputedRef<boolean>;
  showGameOverResult(): void;
  menuCommands: ReturnType<typeof createMenuCommands>;
  hideChrome: ReturnType<typeof createHideChrome>;
  provisions: readonly Provision[];
}

export function useTableSeat(opts: TableSeatOptions): TableSeat {
  const {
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
    presentation,
    debugHighlight,
    turnDeadline,
    ...transport
  } = opts;

  const flowState = computed(() => state.value?.flowState);
  const myAwaiting = computed(() =>
    flowState.value?.awaitingPlayers?.find((entry) => entry.playerIndex === playerSeat.value),
  );

  const availableActions = computed<string[]>(() => state.value?.state.availableActions ?? []);
  const completed = computed(() => (flowState.value?.awaitingPlayers?.length ? !!myAwaiting.value?.completed : false));
  const dueSeats = computed(() => dueSeatsOf(flowState.value));
  const players = computed<GameContextPlayer[]>(() => state.value?.state.players ?? []);
  const myPlayer = computed(() => players.value.find((player) => player.seat === playerSeat.value));

  const animationEvents = createAnimationEvents({ frame: () => state.value?.state });

  const { liveRegion, announcer } = createLiveRegion();

  const gameOver = createGameOverReveal(() => flowState.value?.complete === true);
  const menuCommands = createMenuCommands();
  const hideChrome = createHideChrome();

  const wiring = useTableActionWiring({
    ...transport,
    seatState: computed(() => state.value?.state),
    boardInteraction,
    autoEndTurn,
    isViewingHistory,
    availableActions,
    isMyTurn,
    completed,
    gameView,
    playerSeat,
    animationEvents,
  });

  const gatedIsMyTurn = computed(() => isMyTurn.value && !isViewingHistory.value);
  const gatedAvailableActions = computed<string[]>(() => (isViewingHistory.value ? [] : availableActions.value));
  const gatedActionMetadata = computed<Record<string, EnrichedActionMetadata>>(() =>
    isViewingHistory.value ? {} : wiring.actionMetadata.value,
  );
  const gatedDisabledActions = computed(() => (isViewingHistory.value ? undefined : wiring.disabledActions.value));
  const gatedCanUndo = computed(() => !isViewingHistory.value && (state.value?.state.canUndo ?? false));

  const provisions: Provision[] = [
    ...wiring.provisions,
    [ANIMATION_EVENTS_KEY, animationEvents],
    [ANNOUNCER_KEY, announcer],
    [GAME_OVER_HOLDS_KEY, gameOver.holds],
    [MENU_COMMANDS_KEY, menuCommands],
    [HIDE_CHROME_KEY, hideChrome],
    [REQUEST_HOST_STATE_KEY, requestHostState],
    ...gameContextProvisions({
      gameState: state,
      gameView,
      players,
      myPlayer,
      playerSeat,
      isMyTurn: gatedIsMyTurn,
      isViewingHistory,
      dueSeats,
      availableActions: gatedAvailableActions,
      actionController: wiring.controller,
      timeTravelDiff,
      platformRequest,
      presentation,
      debugHighlight,
      turnDeadline,
    }),
  ];

  return {
    ...wiring,
    availableActions,
    gatedIsMyTurn,
    gatedAvailableActions,
    gatedActionMetadata,
    gatedDisabledActions,
    gatedCanUndo,
    completed,
    dueSeats,
    players,
    myPlayer,
    animationEvents,
    announcer,
    liveRegion,
    gameOverRevealed: gameOver.revealed,
    gameOverHeld: gameOver.held,
    showGameOverResult: gameOver.showResult,
    menuCommands,
    hideChrome,
    provisions,
  };
}

export function provideTableSeat(seat: TableSeat): void {
  for (const [key, value] of seat.provisions) provide(key, value);
}
