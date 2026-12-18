import { computed, provide, ref, type ComputedRef, type InjectionKey, type Ref } from 'vue';
import type { FollowUpOffer, TutorialStepView } from '../../engine/index.js';
import type { ActionMetadata as WireActionMetadata } from '../../types/protocol.js';
import { BOARD_INTERACTION_KEY, type BoardInteraction } from './useBoardInteraction.js';
import type {
  EnrichedActionMetadata,
  UseActionControllerOptions,
  UseActionControllerReturn,
} from './useActionControllerTypes.js';
import { useActionController } from './useActionController.js';
import { useBoardActionBridge, type RunnerIdentity } from './useBoardActionBridge.js';
import { useDrawnBoardElements } from './useDrawnBoardElements.js';
import { ACTION_HOLDS_KEY, createActionHolds, withHolds } from './actionHolds.js';

/**
 * The fields of a seat's published state this wiring reads.
 * `PlayerGameState` (what the host publishes to a seat) satisfies it.
 */
export interface TableSeatState {
  actionMetadata?: Record<string, WireActionMetadata>;
  /** The follow-up the server holds for this seat (see `UseActionControllerOptions.heldFollowUp`). */
  followUp?: FollowUpOffer;
  disabledActions?: Record<string, string>;
  tutorial?: TutorialStepView;
  gameInstanceId?: string;
  restoreEpoch?: number;
}

/**
 * The controller options that are not read off the seat state. `autoFill` and
 * `autoExecute` are not among them: a table fills one-answer picks unless
 * `fillOneAnswerPicks` is false, and always executes once every pick is filled.
 */
type ControllerTransportOptions = Omit<
  UseActionControllerOptions,
  'actionMetadata' | 'heldFollowUp' | 'disabledActions' | 'tutorialStep' | 'autoFill' | 'autoExecute' | 'isViewingHistory' | 'isMyTurn' | 'playerSeat' | 'availableActions'
>;

export interface TableActionWiringOptions extends ControllerTransportOptions {
  /** This seat's latest published state. `null`/`undefined` until the first one arrives. */
  seatState: Ref<TableSeatState | null | undefined>;
  /** Reactive: the action names this seat may take now. */
  availableActions: Ref<string[]> | ComputedRef<string[]>;
  /** Reactive: is it this seat's turn. */
  isMyTurn: Ref<boolean> | ComputedRef<boolean>;
  /** This seat's player number (1-indexed). */
  playerSeat: Ref<number>;
  /** The board substrate the bridge feeds. Created with `createBoardInteraction()`. */
  boardInteraction: BoardInteraction;
  /** Auto end turn: auto-start a lone action and auto-execute a no-pick action. One-answer picks fill either way. */
  autoEndTurn: Ref<boolean>;
  /** Fill a pick that has one possible answer for the player (default true). A hidden-information scan turns it off so every pick is drawn. */
  fillOneAnswerPicks?: boolean;
  /** True while a debug view shows historical state; nothing commits to the live game then. */
  isViewingHistory: Ref<boolean>;
}

export interface TableActionWiring {
  controller: UseActionControllerReturn;
  /** Read off the seat state: an empty record until an action has metadata. Feed the Action Panel this. */
  actionMetadata: ComputedRef<Record<string, EnrichedActionMetadata>>;
  /** Read off the seat state, with the board's holds added: action name to the reason it is disabled. Feed the Action Panel this. */
  disabledActions: ComputedRef<Record<string, string> | undefined>;
  /** The board interaction this wiring was built with. */
  boardInteraction: BoardInteraction;
  /** What the board injects from this wiring: the board interaction and the action holds. Publish with {@link provideTableActionWiring}. */
  provisions: readonly Provision[];
  /** Number of lone no-pick bridge auto-executions currently in flight for this seat. */
  bridgeAutoExecutingCount: Ref<number>;
}

/** One value a board below can inject, under its key. */
export type Provision = readonly [key: InjectionKey<unknown>, value: unknown];

export function useTableActionWiring(opts: TableActionWiringOptions): TableActionWiring {
  const { seatState, boardInteraction, autoEndTurn, fillOneAnswerPicks = true, isViewingHistory, availableActions, isMyTurn, playerSeat, ...transport } = opts;

  const actionMetadata = computed<Record<string, EnrichedActionMetadata>>(() => seatState.value?.actionMetadata ?? {});
  const actionHolds = createActionHolds();
  const disabledActions = withHolds(computed(() => seatState.value?.disabledActions), actionHolds);
  const tutorialStep = computed(() => seatState.value?.tutorial);
  const heldFollowUp = computed(() => seatState.value?.followUp);
  const runnerIdentity = computed<RunnerIdentity | undefined>(() => {
    const published = seatState.value;
    if (published?.gameInstanceId === undefined || published.restoreEpoch === undefined) return undefined;
    return { gameInstanceId: published.gameInstanceId, restoreEpoch: published.restoreEpoch };
  });

  let sentFrom: TableSeatState | null | undefined;
  const moving = <A extends unknown[], R>(send: (...args: A) => Promise<R>) => (...args: A) => {
    sentFrom = seatState.value;
    return send(...args);
  };
  const { fetchPickChoices: ask, sendAction, pickStep, cancelPendingAction } = transport;
  const fetchPickChoices: UseActionControllerOptions['fetchPickChoices'] = ask && (async (actionName, selectionName, player, currentArgs) => {
    const first = actionMetadata.value[actionName]?.selections[0];
    const carried = first?.choices ?? first?.validElements;
    if (first?.name !== selectionName || !carried || Object.keys(currentArgs).length > 0 || seatState.value === sentFrom) {
      return ask(actionName, selectionName, player, currentArgs);
    }
    return { success: true, choices: first.choices, validElements: first.validElements, multiSelect: first.multiSelect, orderedList: first.orderedList };
  });

  const controller = useActionController({
    ...transport,
    fetchPickChoices,
    sendAction: moving(sendAction),
    pickStep: pickStep && moving(pickStep),
    cancelPendingAction: cancelPendingAction && moving(cancelPendingAction),
    actionMetadata,
    heldFollowUp,
    disabledActions,
    heldActions: actionHolds.held,
    tutorialStep,
    availableActions,
    isMyTurn,
    playerSeat,
    autoFill: fillOneAnswerPicks,
    autoExecute: true,
    isViewingHistory,
  });

  const bridgeAutoExecutingCount = ref(0);

  useBoardActionBridge({
    controller,
    boardInteraction,
    isMyTurn,
    autoEndTurn,
    actionMetadata,
    availableActions,
    disabledActions,
    isViewingHistory,
    completed: transport.completed,
    runnerIdentity,
    onAutoExecute: (phase) => {
      bridgeAutoExecutingCount.value = phase === 'start'
        ? bridgeAutoExecutingCount.value + 1
        : Math.max(0, bridgeAutoExecutingCount.value - 1);
    },
  });

  const provisions: Provision[] = [
    [BOARD_INTERACTION_KEY, boardInteraction],
    [ACTION_HOLDS_KEY, actionHolds],
  ];

  return { controller, actionMetadata, disabledActions, boardInteraction, provisions, bridgeAutoExecutingCount };
}

/**
 * Provide a wiring's {@link TableActionWiring.provisions} to the board below, and report what
 * `board` (the element that holds the board) draws to the wiring's board interaction, so the
 * Action Panel can hand a long pick to the board. Call it in `setup`.
 */
export function provideTableActionWiring(wiring: TableActionWiring, board: Ref<HTMLElement | null | undefined>): void {
  for (const [key, value] of wiring.provisions) provide(key, value);
  useDrawnBoardElements(wiring.boardInteraction, board);
}
