import type { Ref, ComputedRef } from 'vue';
import type { GameViewElement } from '../types.js';
import type { UseAnimationEventsReturn } from './useAnimationEvents.js';
import type { TutorialStepView } from '../../engine/tutorial/types.js';
import type { FollowUpOffer } from '../../engine/action/types.js';
import type { SubjectEntry, SubjectIndex } from '../../engine/action/subject-index.js';
import type { MultiSelectBounds, OrderedListBounds, SubjectRef } from '../../types/protocol.js';


import type {
  ElementRef,
  RefWithRole,
  ChoiceWithRefs,
  ValidElement as WireValidElement,
  PickMetadata as WirePickMetadata,
  ActionMetadata as WireActionMetadata,
} from '../../types/protocol.js';
export type { ElementRef, RefWithRole, ChoiceWithRefs };

/**
 * Valid element for element picks, as the UI sees one.
 *
 * The wire shape plus the element's own `gameView` data, which
 * `useGameViewEnrichment` fills in client-side (see docs/element-enrichment.md).
 * That enrichment is the only thing this layer adds, and binding it through
 * `TElement` below is what lets it add it without restating a pick field.
 */
export interface EnrichedValidElement extends WireValidElement {
  /** Full element data from gameView (auto-enriched by actionController) */
  element?: GameViewElement;
}

/**
 * Metadata for a pick (a choice the player must make to complete an action, per
 * nomenclature.md), carrying ENRICHED elements.
 */
export type EnrichedPickMetadata = WirePickMetadata<EnrichedValidElement>;

/** Metadata for an available action, carrying picks over ENRICHED elements. */
export type EnrichedActionMetadata = WireActionMetadata<EnrichedValidElement>;

/**
 * What the action controller resolves an action to: the server's answer, with
 * the follow-up's picks over enriched elements.
 */
export interface ControllerActionResult {
  success: boolean;
  error?: string;
  data?: Record<string, unknown>;
  message?: string;
  /** Follow-up action to automatically start after this action completes */
  followUp?: FollowUpOffer<EnrichedValidElement>;
}

/**
 * Runs just before an action is auto-executed. `run` names this one
 * auto-execution; the after-listeners are told how it ended under the same number.
 */
export type BeforeAutoExecuteHook = (actionName: string, args: Record<string, unknown>, run: number) => void | Promise<void>;

/**
 * Told how an auto-executed action ended: the server's result, or why it was
 * never sent. `run` is the number its before-hooks were given, so an
 * outcome that lands after another action started is not mistaken for that one's.
 */
export type AfterAutoExecuteListener = (result: ControllerActionResult, run: number) => void | Promise<void>;

/** Whether a value filled into a pick was accepted, and why not when it was not. */
export interface PickValidationResult {
  valid: boolean;
  error?: string;
}

/** Result from a pick step */
export interface PickStepResponse {
  success: boolean;
  error?: string;
  actionComplete?: boolean;
  /**
   * `ActionResult.data` from the action this step completed. Present only on
   * the step where `actionComplete` is true, the step on which the server
   * actually ran `execute()`.
   */
  data?: Record<string, unknown>;
  /** `ActionResult.message` from the action this step completed. */
  message?: string;
  followUp?: FollowUpOffer<EnrichedValidElement>;
}

/**
 * An action that has just resolved on the server, with the result verbatim.
 *
 * The one place a UI reads an action's return value, whichever path carried it.
 * `execute()` and `confirm()` return their `ControllerActionResult` to their caller,
 * but a pick-driven action (a held follow-up) completes inside `fill()`, often from
 * an ActionPanel click no board code made, so a return value would reach nobody.
 * Watch `lastActionResult` to cover every path on the same terms.
 *
 * A fresh object is assigned on every resolution, so a `watch` fires even when
 * two consecutive results are value-identical.
 */
export interface ResolvedAction {
  /** Name of the action that resolved. */
  action: string;
  /** Seat that took it. */
  seat: number;
  /** The server's result, verbatim, including `data` and `message`. */
  result: ControllerActionResult;
}

/** Result from fetching pick choices: the pick as resolved server-side, which the controller snapshots */
export interface PickChoicesResult extends Omit<PickSnapshot, 'askedAgainst'> {
  success: boolean;
  error?: string;
}

/**
 * What the game says the draft would cost.
 *
 * `lines` is what to put in front of the player, `null` when the game has
 * nothing to price about this draft yet (an action just opened, a quantity not
 * yet typed). A failure carries `error` and no lines: a price that could not be
 * obtained is never rendered as a price of nothing.
 */
export interface ActionQuoteResult {
  success: boolean;
  lines?: readonly string[] | null;
  error?: string;
}

/** A multiSelect or ordered-list pick's in-progress answer: see `multiSelectDraft`. */
export interface MultiSelectDraft {
  selectionName: string;
  values: unknown[];
  copies: number[];
}

/**
 * Snapshot of a pick's available choices.
 * Frozen when fetched, not affected by server broadcasts.
 */
export interface PickSnapshot {
  /** Choices for choice picks */
  choices?: ChoiceWithRefs[];
  /** Valid elements for element picks */
  validElements?: EnrichedValidElement[];
  /** MultiSelect config (evaluated when fetched) */
  multiSelect?: MultiSelectBounds;
  /** Ordered-list entry bounds, evaluated when fetched */
  orderedList?: OrderedListBounds;
  /** The pick's prompt, evaluated when fetched, for one the metadata could not word yet */
  prompt?: string;
  /** Whether the pick may be skipped, for the answers it was fetched for; absent leaves the metadata's */
  optional?: boolean | string;
  /** The earlier answers it was fetched for: a changed answer leaves it stale until the refetch lands */
  askedAgainst: (CollectedPick | undefined)[];
}

/**
 * A collected pick value with its display text.
 * Display is stored at selection time - single source of truth.
 */
export interface CollectedPick {
  /** The selected value(s) */
  value: unknown;
  /** Display text captured at selection time */
  display: string;
  /** Whether this was explicitly skipped */
  skipped: boolean;
}

/**
 * Complete snapshot of an in-progress action.
 * Created when start() is called, not affected by server broadcasts: the client
 * owns action state once started.
 */
export interface ActionStateSnapshot {
  /** Action name */
  actionName: string;
  /** Full action metadata - frozen at start time */
  metadata: EnrichedActionMetadata;
  /** Pick snapshots indexed by pick name */
  pickSnapshots: Map<string, PickSnapshot>;
  /** Collected picks with value+display stored together */
  collectedPicks: Map<string, CollectedPick>;
  /** Queued fills for future picks - applied when pick becomes active */
  prefills: Map<string, unknown>;
  /**
   * In-flight choice fetches, keyed by selection name. An entry exists only
   * while its request is outstanding, so a second caller joins the same request
   * instead of issuing a duplicate, and anything that needs the choices can
   * await the request rather than racing it. A caller whose earlier answers
   * differ from the entry's `askedAgainst` starts a fresh request instead.
   */
  choiceFetches: Map<string, ChoiceFetch>;
}

/** A choice fetch still out, with the answers to the picks before it that it was asked against. */
export interface ChoiceFetch {
  /** Resolves false when the result was dropped: the action moved on or an earlier answer changed. */
  request: Promise<boolean>;
  askedAgainst: (CollectedPick | undefined)[];
}

export interface UseActionControllerOptions {
  /** Function to send action to server */
  sendAction: (actionName: string, args: Record<string, unknown>) => Promise<ControllerActionResult>;
  /** Available actions (from game state) */
  availableActions: Ref<string[]>;
  /** Action metadata (from game state) */
  actionMetadata: Ref<Record<string, EnrichedActionMetadata> | undefined>;
  /** Is it this player's turn */
  isMyTurn: Ref<boolean>;
  /**
   * The follow-up the server holds for this seat, read off its published state
   * (`PlayerGameState.followUp`). A follow-up normally arrives in the result of
   * the action that returned it and is started from there; this is how a page
   * that never saw that result (a reload mid-chain) gets it back. One that
   * appears while no action is in progress, and that this controller has not
   * already started, is started. One the player cancelled is not restarted, so
   * the player can take another action instead.
   */
  heldFollowUp?: Ref<FollowUpOffer | undefined> | ComputedRef<FollowUpOffer | undefined>;
  /**
   * The acting seat's own `completed` flag for the current simultaneous step
   * (`flowState.awaitingPlayers[playerSeat].completed`; false or undefined
   * outside one). Once true, `execute()`, `confirm()` and auto-execute all refuse,
   * so a seat that already committed this step cannot re-submit through the panel
   * or a custom board, even if `isMyTurn` or `availableActions` are stale.
   */
  completed?: Ref<boolean | undefined> | ComputedRef<boolean | undefined>;
  /**
   * Action name to why it is disabled, from `PlayerGameState.disabledActions`
   * (the action's `.disabled()` rule, or the active tutorial step's gate).
   *
   * `start()` and `execute()` both refuse a disabled action with its reason, so the
   * panel and a custom board share one refusal. A disabled action stays in
   * `availableActions` so the panel can show it greyed out with the reason.
   */
  disabledActions?: Ref<Record<string, string> | undefined> | ComputedRef<Record<string, string> | undefined>;
  /**
   * Action name to why this screen holds it back for now (`useActionHolds`).
   * Pass them in `disabledActions` too; this is only so an open draft of an action
   * that becomes held is cancelled, with the reason as its error.
   */
  heldActions?: Readonly<Ref<Record<string, string>>>;
  /** Game view (for enriching validElements with full element data) */
  gameView?: Ref<GameViewElement | null | undefined>;
  /** Player seat (needed for fetching choices and pick steps) */
  playerSeat?: Ref<number>;
  /** Enable auto-fill for single-choice selections (default: true). Can be reactive. */
  autoFill?: boolean | Ref<boolean>;
  /** Enable auto-execute when all selections filled (default: true). Can be reactive. */
  autoExecute?: boolean | Ref<boolean>;
  /**
   * Function to fetch pick choices from server.
   * Required for choice/element/elements picks.
   */
  fetchPickChoices?: (
    actionName: string,
    selectionName: string,
    player: number,
    currentArgs: Record<string, unknown>
  ) => Promise<PickChoicesResult>;
  /**
   * Ask the game what the draft in front of the player would cost.
   *
   * Called only for an action whose metadata carries `quote: true`. `draftArgs` is
   * what the player has so far, including a number typed into the editor and not
   * yet submitted; a selection they have not answered is absent, so an omitted
   * optional quantity reaches the game as omitted rather than as a zero.
   *
   * Without it an action that quotes cannot be confirmed: the controller refuses
   * to confirm a draft it could not price.
   */
  fetchActionQuote?: (
    actionName: string,
    draftArgs: Record<string, unknown>,
    player: number,
  ) => Promise<ActionQuoteResult>;
  /**
   * Function to process one pick step on the server.
   * Required for follow-up actions.
   */
  pickStep?: (
    player: number,
    selectionName: string,
    value: unknown,
    actionName: string,
    initialArgs?: Record<string, unknown>
  ) => Promise<PickStepResponse>;
  /**
   * Function to cancel a pending action on the server.
   * Called when user cancels an action that has been partially submitted via pickStep.
   */
  cancelPendingAction?: (player: number) => Promise<void>;
  /**
   * Animation events instance for the animation-gated action panel.
   * When provided, `animationsPending` follows its `isAnimating`.
   * If not provided, `animationsPending` is always false, so `showActionPanel` ignores animations.
   */
  animationEvents?: UseAnimationEventsReturn;
  /**
   * Active tutorial step for the current player, from `PlayerGameState.tutorial`.
   *
   * When the step has `suppressAutoFill: true`, the controller does not auto-fill
   * the single enabled choice for a selection, preserving the teaching click.
   * If the step also sets `suppressAutoFillFor`, suppression applies to that
   * named selection only; other selections still auto-fill.
   *
   * Defaults to `undefined` (no tutorial active, normal auto-fill).
   */
  tutorialStep?: Ref<TutorialStepView | undefined>;
  /**
   * True while the debug panel shows a historical (time-traveled) game state.
   * While true, `start()`, `fill()`, `execute()`, `confirm()` and auto-execute all
   * refuse, so nothing reaches the live game. A follow-up that arrives meanwhile
   * starts when it turns false. Defaults to `false`.
   */
  isViewingHistory?: Ref<boolean>;
}

/** An action's opening element pick and the candidates it offers. */
export interface StartCandidates {
  pick: string;
  elements: EnrichedValidElement[];
}

/** A thing to select, with the label and related things a board knows when no offered pick lists it. */
export interface SubjectChoice extends SubjectRef {
  label?: string;
  related?: readonly SubjectRef[];
}

/** A selection a game keeps in its own state: read from its view, written through its own actions. */
export interface SubjectSelectionBinding {
  read: () => SubjectChoice | null;
  write: (thing: SubjectChoice | null) => void;
  /** The game's actions that change the selection, so starting one is never judged a mismatch. */
  selects: readonly string[];
}

/** How `start` opens an action. */
export interface StartOptions {
  /** Picks to fill at once. */
  args?: Record<string, unknown>;
  /** Picks to fill when each becomes the open one. */
  prefill?: Record<string, unknown>;
  /**
   * The thing the verb acts on: it fills the pick that lists it, narrows a pick to the rows that
   * belong to it, or is carried to the later pick that takes it.
   */
  subject?: SubjectRef;
}

export interface UseActionControllerReturn {
  /** Currently active action name */
  currentAction: Ref<string | null>;
  /** Args collected so far for current action (read-only; use fill/start/clear to change) */
  currentArgs: Readonly<Ref<Readonly<Record<string, unknown>>>>;
  /** The open action's metadata, including a followUp's that is not in availableActions (undefined with no action open) */
  currentActionMeta: ComputedRef<EnrichedActionMetadata | undefined>;
  /** Current pick that needs user input (null if all filled or no action) */
  currentPick: ComputedRef<EnrichedPickMetadata | null>;
  /**
   * Valid elements for the current selection (reactive).
   * Use this in custom UIs instead of getValidElements() for automatic reactivity.
   * Returns empty array if current selection is not an element type or choices haven't loaded.
   */
  validElements: ComputedRef<EnrichedValidElement[]>;
  /**
   * Reactive choices for the current pick; re-runs when fetched choices arrive.
   * Use getChoices(pick) for any other pick.
   */
  currentChoices: ComputedRef<ChoiceWithRefs[]>;
  /**
   * With no action open, what a board click or drag can start: each
   * available, enabled action that opens with an element pick, in
   * `availableActions` order, with that pick's candidates. Empty off turn.
   */
  startCandidates: ComputedRef<ReadonlyMap<string, StartCandidates>>;
  /** Whether all selections are filled and action is ready */
  isReady: ComputedRef<boolean>;
  /** Whether the current seat has an action out to the server */
  isExecuting: Readonly<Ref<boolean>>;
  /** Name of the action the current seat has out to the server, or null when none is */
  executingAction: Readonly<Ref<string | null>>;
  /** Last validation error */
  lastError: Ref<string | null>;
  /**
   * Monotonic counter bumped on EVERY failure that sets lastError — including a
   * repeat of the identical error message (fill()-path failures never null-clear
   * lastError between attempts, so a plain watch on lastError would not re-fire
   * for a retried identical failure). Watch this to surface each failure exactly
   * once; read the message from lastError inside the watcher.
   */
  errorTick: Readonly<Ref<number>>;
  /**
   * Why the open action was just cancelled by a hold on this screen
   * (`useActionHolds`), a new object each time. Not a failure, so the shells
   * show it as a notice, never through `lastError`.
   */
  holdNotice: Readonly<Ref<{ readonly reason: string } | null>>;
  /** Whether choices are being fetched from server */
  isLoadingChoices: Ref<boolean>;
  /**
   * Whether a followUp action is pending (scheduled but not yet started).
   * Check it before starting a new action: `currentAction` is null for the
   * moment before a queued followUp starts.
   */
  pendingFollowUp: Ref<boolean>;

  /**
   * True while the current action is server-pending: a followUp the server holds.
   * These are never in `availableActions`, so do not cancel the current action
   * because it is missing from there.
   */
  pendingOnServer: Readonly<Ref<boolean>>;
  /**
   * True while a pick step of the current action (a follow-up's pick) is on its way to the server and its reply has not landed. The server
   * may already hold the action then, so `cancel()` tells the server too.
   */
  stepOutstanding: Readonly<Ref<boolean>>;
  /**
   * The follow-up the server holds for this seat (the `heldFollowUp` option),
   * or `undefined`. While it is held the seat keeps its turn, so a UI that lets
   * the player cancel it must offer a way to start it again: `resumeFollowUp`.
   */
  heldFollowUp: ComputedRef<FollowUpOffer | undefined>;
  /** Start the held follow-up, even one started and cancelled before. A no-op while another action is in progress. */
  resumeFollowUp: () => Promise<void>;

  /**
   * Increments each time a pick step completes an action that hands back no further
   * follow-up: the end of a server-held chain. An action completed by `execute()`,
   * `confirm()` or auto-execute does not bump it. Distinct from the dev-build
   * `boardsmith:action-resolved` event, which fires on every action resolution.
   */
  actionCompletedTick: Readonly<Ref<number>>;

  /**
   * Increments each time an action starts (`start()`, or a followUp the server
   * handed back), including when the action that just finished starts again.
   * `currentAction` names the action, and this names the start: the same action
   * can finish and restart inside one Vue flush, so a watch on `currentAction`
   * alone sees no change. Anything that mirrors the current action watches both.
   */
  actionStartTick: Readonly<Ref<number>>;

  /**
   * The most recently resolved action and its server result, `null` until one
   * resolves. Set on every resolution, by any path, on failure as well as success,
   * so a board reads an action's `data` and `message` the same way whichever path
   * ran it. See `ResolvedAction`.
   */
  lastActionResult: ComputedRef<ResolvedAction | null>;

  /**
   * Execute an action with all args at once.
   * - Validates args against action's selections
   * - Auto-fills single-choice selections
   * - Returns actual server result
   */
  execute: (actionName: string, args?: Record<string, unknown>) => Promise<ControllerActionResult>;

  /**
   * Begin wizard mode for an action. With every pick in `args` the action runs at once and
   * this resolves to the server's answer, as `execute` does. Otherwise the resolved
   * ControllerActionResult reflects ONLY start()'s synchronous pre-checks (action
   * availability, metadata presence) — `{ success: true }` means wizard mode began, NOT
   * that the action has been executed. The eventual server outcome arrives later via the auto-execute
   * watcher, observable through `lastError`, not through this return value.
   */
  start: (actionName: string, options?: StartOptions) => Promise<ControllerActionResult>;
  /** Fill a selection with a value (async for picks the server takes step by step) */
  fill: (selectionName: string, value: unknown) => Promise<PickValidationResult>;
  /** Skip an optional selection */
  skip: (selectionName: string) => void;
  /** Clear a selection's value and the value of every selection after it, since those were answered against the old value. False, with lastError set, when refused because the name is not one of the action's picks (a follow-up's server-bound value, say), because a pick step still awaits the server, or because the server holds an answer to it or a later pick (a pick the held follow-up answered included). */
  clear: (selectionName: string) => boolean;
  /** Whether clear() would take this value back now, by the same rules it refuses by. Draw a clear control only where this is true, as the action panel does. */
  canClear: (selectionName: string) => boolean;
  /** Cancel the current action */
  cancel: () => void;

  /**
   * In-progress multiSelect draft: the shared source of truth for an accumulating
   * multiSelect selection, read by both the auto ActionPanel and custom UIs so
   * they stay in parity. Separate from currentArgs: currentArgs[name] stays undefined
   * until confirmMultiSelect() fills the pick with the complete array.
   * `copies[i]` is which copy of its value `values[i]` is: for a multiSelect,
   * which offered entry it holds; for an orderedList, which repeat of the value it is.
   */
  multiSelectDraft: Ref<MultiSelectDraft | null>;

  /**
   * What the player has entered into the current number or text editor and not
   * yet submitted, or `null` when they have entered nothing.
   *
   * Shared for the same reason as {@link multiSelectDraft}: the panel and a custom
   * UI read one state, and the draft survives the panel unmounting.
   *
   * Separate from `currentArgs`, which receives the value only when the player
   * submits it. A draft belongs to one action asking one selection, and reads
   * as `null` outside that, so a value typed into one field can never open
   * another one prefilled.
   */
  currentPickDraft: ComputedRef<string | number | null>;
  /**
   * Record what the player has entered into the current editor, or `null` to
   * clear it. `string` for a text pick and `number` for a number pick; anything
   * else is refused with a devWarn rather than stored, as is a draft written
   * while no editor is being asked for.
   */
  setPickDraft: (value: string | number | null) => void;

  /**
   * What the game says the draft on screen would cost, or `null`.
   *
   * The action panel renders these lines and a custom UI reads the same ref, so
   * the two cannot show different prices for one draft.
   *
   * `null` whenever no price is true right now: no quoted action open, the game
   * had nothing to say about this draft, the answer for the live draft has not
   * arrived yet, or the world refused. A quote is stamped with the draft it was
   * computed for and withdrawn as soon as the draft moves, so a stale price is
   * never shown.
   */
  actionQuote: ComputedRef<readonly string[] | null>;
  /** True while the price of the CURRENT draft is still being worked out. What a
   *  surface says instead of showing the previous draft's price. */
  quotePending: ComputedRef<boolean>;
  /** Why the world could not price this draft, or `null`. Stamped like the quote:
   *  an error about a draft the player has moved past is not shown. */
  quoteError: ComputedRef<string | null>;
  /**
   * True when the draft is complete and the player has not confirmed it yet.
   * Only ever true for an action whose metadata carries `quote`.
   */
  awaitingConfirmation: ComputedRef<boolean>;
  /** Why confirming is refused right now, or `null` when it is allowed. A
   *  surface binds this to its confirm control rather than deciding for itself. */
  confirmDisabledReason: ComputedRef<string | null>;
  /**
   * Send the open action to the server with its picks so far.
   *
   * A quoted action is refused until every pick is answered AND the price on
   * screen is the price of that draft (see {@link confirmDisabledReason}).
   */
  confirm: () => Promise<ControllerActionResult>;

  /**
   * The group path the player has navigated to in the action hierarchy,
   * or an empty array at the top level.
   *
   * Held here so it survives the panel being unmounted. The controller never
   * reads it, and writing it can start nothing, take no turn and change no game
   * state. The panel resolves it against the menu on every read, so a path into
   * a group that has gone away lands on the deepest level that is still there.
   */
  actionMenuPath: Ref<readonly string[]>;
  /**
   * True while the panel shows its ordinary menu though a thing is selected: a world's selection is
   * never empty, so Back only looks away from it.
   */
  actionMenuAway: Ref<boolean>;
  /**
   * The things the offered verbs take, inverted from their first-pick lists, each verb with its
   * action's disabled reason.
   */
  subjects: ComputedRef<SubjectIndex>;
  /** The one thing the board and the panel have selected, with its verbs, or null. */
  selection: ComputedRef<SubjectEntry | null>;
  /** Select a thing, or nothing, for the board and the panel alike. */
  select: (thing: SubjectChoice | null) => void;
  /** Keep the shared selection in the game's own state instead of the controller's; null unbinds. */
  bindSubjectSelection: (binding: SubjectSelectionBinding | null) => void;
  /**
   * Toggle a value in the in-progress multiSelect draft for a selection. Respects the selection's
   * max; auto-confirms when min === max and the exact count is reached (running fill →
   * auto-execute), unless the pick declares `confirm: true`. No-op (with devWarn) if the selection
   * isn't active or isn't a multiSelect.
   *
   * A value the choices list offers more than once is one slot per entry: `copy`
   * (from 0) names which, so ticking copy 1 of a held value adds a second copy
   * instead of removing the first. With no `copy`, a held copy is removed,
   * else copy 0 is added.
   */
  toggleMultiSelect: (selectionName: string, value: unknown, copy?: number) => Promise<void>;
  /**
   * Confirm the in-progress multiSelect draft, filling the pick with its array. With no
   * draft for the named pick, and that pick current, it fills the pick with `[]`. Returns
   * the fill result, or void when the named pick is neither drafted nor the current list pick.
   */
  confirmMultiSelect: (selectionName: string) => Promise<PickValidationResult | void>;
  /** Whether the multiSelect draft for the given selection holds that `copy` of a value, or with no `copy`, any copy. */
  isMultiSelectSelected: (selectionName: string, value: unknown, copy?: number) => boolean;

  /**
   * Append one entry to the in-progress draft for an `orderedList` selection.
   *
   * Not `toggleMultiSelect`, because a toggle cannot say "again": pressing the
   * same option twice in a set removes it. Appends past the selection's `max`
   * are ignored. No-op (with a devWarn) when the selection is not an ordered list.
   *
   * Writes {@link multiSelectDraft}, the same draft the Action Panel and a custom
   * board read. Confirm it with {@link confirmMultiSelect}.
   */
  appendListEntry: (selectionName: string, value: unknown) => Promise<void>;
  /**
   * Drop the entry at `index` from the in-progress ordered-list draft.
   *
   * BY INDEX, because with repeats allowed "remove the university" does not name
   * one entry. An index outside the draft is ignored with a devWarn.
   */
  removeListEntry: (selectionName: string, index: number) => void;

  /** Get available choices for a pick (handles filterBy; a dependsOn pick's choices come from the server fetch) */
  getChoices: (pick: EnrichedPickMetadata) => ChoiceWithRefs[];
  /** Get valid elements for an element/elements pick from cache */
  getValidElements: (pick: EnrichedPickMetadata) => EnrichedValidElement[];
  /** Get metadata for an action */
  getActionMetadata: (actionName: string) => EnrichedActionMetadata | undefined;

  /** Frozen action state - contains metadata for followUp actions not in availableActions */
  actionSnapshot: Ref<ActionStateSnapshot | null>;
  /** Get a collected pick by name (value + display) */
  getCollectedPick: (name: string) => CollectedPick | undefined;

  /**
   * Add a hook that runs just before an action is auto-executed.
   * Use this to capture element positions for animations: GameShell creates
   * the controller, so a board registers its hook from its own setup().
   *
   * @example
   * ```typescript
   * // In the board component's <script setup>
   * const props = defineProps<{ actionController: UseActionControllerReturn }>();
   *
   * const startRects = new Map<string, DOMRect>();
   * props.actionController.onBeforeAutoExecute((actionName) => {
   *   if (actionName !== 'discard') return;
   *   // The DOM still shows the state before the action: capture positions here.
   *   for (const el of document.querySelectorAll<HTMLElement>('[data-bs-el-id]')) {
   *     startRects.set(el.dataset.bsElId!, el.getBoundingClientRect());
   *   }
   * });
   * ```
   *
   * `onAfterAutoExecute` is told how each such action ended.
   *
   * Each call adds a hook; it never replaces an earlier one. Hooks run in
   * registration order, and an awaited hook finishes before the next starts.
   * Call the returned function to unregister this hook.
   *
   * The hooks run only when a pick completes an action under auto-execute
   * (the last selection fills in). They do not run for an explicit
   * `execute()` call, for actions the server completes step by step
   * (follow-up actions), or while viewing history.
   *
   * When called inside a component/effect scope (the normal case, a board
   * component registering in setup()), the hook is removed automatically when
   * that scope disposes, so remounts (dev UI switcher, HMR) never accumulate
   * stale hooks. A registration made outside any scope stays until the
   * returned function is called.
   */
  onBeforeAutoExecute: (hook: BeforeAutoExecuteHook) => () => void;

  /**
   * Add a listener told how each auto-executed action ended, once per action,
   * after its `onBeforeAutoExecute` hooks: the server's result, or a failure
   * when the action was never sent (cancelled or replaced during the hooks).
   * Use it to undo whatever a before-hook changed when the action fails.
   * Same lifetime rules as `onBeforeAutoExecute`; call the returned function to
   * unregister. A listener that throws or rejects is logged, never fatal.
   */
  onAfterAutoExecute: (listener: AfterAutoExecuteListener) => () => void;

  /**
   * Whether animations are currently pending/playing.
   * True when animationEvents.isAnimating is true.
   * Always false if animationEvents not provided.
   */
  animationsPending: ComputedRef<boolean>;

  /**
   * Whether to show the action panel to the user.
   * True when: isMyTurn && !animationsPending && !pendingFollowUp
   * Use this to gate ActionPanel visibility/interactivity.
   */
  showActionPanel: ComputedRef<boolean>;
}

/**
 * The controller as a board is handed it: every member but `execute`,
 * which would take an action the panel never showed. A board starts a verb with
 * `start`, so the panel follows it and the shared selection is judged.
 */
export type BoardActionController = Omit<UseActionControllerReturn, 'execute'>;
