import type { Game } from '../element/game.js';
import type { ElementRef } from '../../types/protocol.js';

// Match precedence mirrors matchesRef in useBoardInteraction: id wins, else notation, else name.
export type { ElementRef };

/**
 * Discriminated union describing what a tutorial annotation points at:
 *   - `'element'` – a board element identified by `ElementRef` (id/notation/name).
 *   - `'action'`  – an action control (button) identified by action name.
 *   - `'panel'`   – the action panel as a whole.
 */
export type AnnotationTarget =
  | { kind: 'element'; ref: ElementRef }
  | { kind: 'action'; actionName: string }
  | { kind: 'panel' };

/**
 * Placement hint for an annotation bubble.
 *
 * `'auto'` (default): anchor near the target element when one is present;
 * fall back to a board-level top/bottom position when no target is set.
 */
export type AnnotationPlacement = 'auto' | 'top' | 'bottom' | 'center';

/**
 * A single annotation attached to a tutorial step.
 *
 * An annotation always carries explanatory `text`, even a ring-only highlight. `target` and
 * `placement` are optional:
 *   - Without `target`: renders as a floating text bubble (no highlight ring).
 *   - Without `placement`: defaults to `'auto'` positioning.
 *
 * A step may carry multiple annotations, one per target plus an optional untargeted prose bubble,
 * so `TutorialStep.content` is an array.
 */
export interface Annotation {
  /** Explanatory text shown in the annotation bubble. Required. */
  text: string;
  /** What to highlight. Omit for a floating bubble with no highlight ring. */
  target?: AnnotationTarget;
  /** Bubble placement hint. Defaults to `'auto'`. */
  placement?: AnnotationPlacement;
}

/**
 * Context passed to a predicate-style TutorialGate.
 *
 * The predicate is evaluated while the engine works out the learner's available actions and
 * choices, and must not mutate state.
 */
export interface TutorialGateContext {
  /** The current game instance. Read-only; do NOT mutate. */
  game: Game;
  /** The seat number of the tutorial learner (1-indexed). */
  seat: number;
}

/**
 * Matches a single selection value against authored criteria.
 *
 * For element selections (type: 'element' | 'elements'): use ElementRef-style
 * fields — id takes precedence, then notation, then name. Match is field
 * equality: `{ id: 5 }` matches any element where `el.id === 5`.
 *
 * For choice selections (type: 'choice') whose choices are objects: field equality
 * on the choice object — `{ toNotation: 'd4' }` matches any choice where
 * `choice.toNotation === 'd4'`. A `{ value, label }` choice (such as
 * `playerChoices()`) delivers its value, so it is matched like the primitives below.
 *
 * For `chooseFrom()` selections whose choices are **primitive strings or numbers**
 * (e.g. `go-fish`'s rank selection returns strings like `'7'`, `'Q'`): use the
 * `{ value: primitiveValue }` form. `{ value: '7' }` matches the primitive string
 * `'7'` with strict (`===`) equality. Number `7` does NOT match string `'7'`.
 *
 * @example
 * // Gate ask-for-rank to the '7' rank (primitive string choice):
 * { rank: { value: '7' } }
 *
 * Supply only the fields you care about; unspecified fields are ignored.
 */
export type SelectionMatcher = Record<string, unknown>;

/**
 * Declarative static allow-list gate.
 *
 * The pit-of-success path for simple on-rails tutorial steps:
 *   - `action`     – the only action name allowed on this step.
 *   - `selections` – optional per-selection value restrictions.
 *
 * When an element-targeted step must leave multiple elements enabled for a
 * teaching beat, use the labeled predicate form (`TutorialGateCondition`) instead.
 */
export interface TutorialGateAllowList {
  /** The single action name the learner must perform on this step. */
  action: string;
  /**
   * Optional per-selection value restrictions.
   *
   * Keys are selection names (matching `selection.name` in the action
   * definition). Values are `SelectionMatcher` objects: each field in the
   * matcher must equal the corresponding field on the value for a match.
   *
   * When absent (or a selection name has no entry), all values for that
   * selection are permitted.
   *
   * @example
   * // Gate the 'piece' selection to element id 42, destination to square e5:
   * { action: 'move', selections: { piece: { id: 42 }, destination: { toNotation: 'e5' } } }
   */
  selections?: Record<string, SelectionMatcher>;
}

/**
 * Declarative allow-list gate for a step where the learner may use any of several actions, each
 * with its own optional per-selection restrictions as in `TutorialGateAllowList.selections`. Every
 * action not named here is blocked.
 *
 * @example
 * // Place only the tank, reposition freely, or check in:
 * { actions: { place: { selections: { piece: { value: 'tank' } } }, reposition: {}, checkIn: {} } }
 */
export interface TutorialGateActionSet {
  actions: Record<string, { selections?: Record<string, SelectionMatcher> }>;
}

/**
 * Labeled predicate gate: each key is a human-readable label describing the condition, and each
 * value is a predicate that returns `true` when permitted.
 *
 * All predicates must return `true` for the gate to pass. The failing label is surfaced in
 * disabled-reason strings, mirroring action `ObjectCondition`.
 *
 * The predicate MUST NOT mutate game state.
 *
 * @example
 * ```typescript
 * { 'must be player turn': (ctx) => ctx.game.currentPlayer?.seat === ctx.seat }
 * ```
 */
export type TutorialGateCondition = Record<string, (ctx: TutorialGateContext) => boolean>;

/**
 * A tutorial gate restricts which actions / choices the learner may perform
 * on a given step. Either a declarative allow-list (pit-of-success) or a
 * labeled predicate condition (escape hatch).
 */
export type TutorialGate = TutorialGateAllowList | TutorialGateActionSet | TutorialGateCondition;

/**
 * Labeled predicate record for `advanceWhen` on a tutorial step. Same shape and evaluation as
 * `TutorialGateCondition`.
 */
export type TutorialAdvanceCondition = Record<string, (ctx: TutorialGateContext) => boolean>;

/**
 * A single step in a tutorial sequence.
 *
 * Game authors declare steps in their `TutorialDefinition.steps` array. Each step carries a `gate`
 * that restricts the learner's action space for that step, and may add annotation `content` and an
 * `advanceWhen` auto-advance.
 *
 * @example
 * ```typescript
 * {
 *   id: 'move-piece-c3',
 *   gate: { action: 'move', selections: { piece: { notation: 'c3' }, destination: { toNotation: 'd4' } } },
 * }
 * ```
 */
export interface TutorialStep {
  /**
   * Unique step identifier within this tutorial. Used as the key in
   * `TutorialProgress.stepId` and surfaced to the client in
   * `TutorialStepView.stepId`.
   */
  id: string;

  /**
   * Gate restricting the learner's legal action set on this step: an allow-list or a labeled
   * predicate record.
   */
  gate: TutorialGate;

  /**
   * Annotation overlay content shown during this step.
   *
   * An array of annotations, each describing a text bubble and an optional element/action/panel
   * highlight. An array lets a single step combine a targeted highlight ring with an independent
   * floating prose bubble.
   *
   * When absent the step shows no annotation overlay.
   */
  content?: Annotation[];

  /**
   * Labeled predicate record that automatically advances the tutorial to the next step when all
   * predicates return `true`.
   *
   * Keys are human-readable labels (surfaced in debug traces when a predicate fails to fire).
   * Values are predicates that MUST NOT mutate game state. Mirrors action `ObjectCondition`, with
   * the same debug traces as gates.
   *
   * @example
   * ```typescript
   * { 'first capture forced': (ctx) => getForcedCaptures(ctx.game, ctx.seat).length > 0 }
   * ```
   */
  advanceWhen?: TutorialAdvanceCondition;

  /**
   * When `true`, the UI suppresses the engine's single-enabled-choice auto-fill for selections on
   * this step.
   *
   * Use when the teaching goal is for the learner to explicitly click a piece or choice: if
   * auto-fill resolves it before the learner interacts, the teaching beat is skipped.
   */
  suppressAutoFill?: boolean;

  /**
   * When set, scopes `suppressAutoFill` to a single named selection.
   *
   * If `suppressAutoFill` is `true` and this field is set to a selection name,
   * only that selection's auto-fill is suppressed. Other selections in the same
   * action still auto-fill normally.
   *
   * If `suppressAutoFill` is `true` and this field is absent, ALL selections
   * in the step are suppressed (step-wide).
   *
   * Example: a two-step move (select piece → select destination) where only
   * the piece selection is taught. Set `suppressAutoFillFor: 'piece'` so the
   * destination still auto-fills to the single valid square.
   */
  suppressAutoFillFor?: string;

  /**
   * The move another seat makes while this step is active, in place of the bot's own choice. Called
   * each time a seat other than the learner is due; return `undefined` to let the bot choose.
   *
   * @example
   * ```typescript
   * scriptedMove: ({ seat }) => (seat === 2 ? { action: 'ask', args: { target: 1, rank: '7' } } : undefined)
   * ```
   */
  scriptedMove?: (ctx: TutorialScriptContext) => TutorialScriptedMove | undefined;
}

/**
 * Context passed to `TutorialStep.scriptedMove`.
 */
export interface TutorialScriptContext {
  /** The current game instance. Read-only; do NOT mutate. */
  game: Game;
  /** The seat due to move (1-indexed), never the learner's. */
  seat: number;
}

/**
 * A move a tutorial scripts for a bot seat, with `args` as an `action` op carries them: an element
 * pick by its id, a choice by its value.
 */
export interface TutorialScriptedMove {
  action: string;
  args: Record<string, unknown>;
}

/**
 * A tutorial definition attached to a `GameDefinition`. Static config, defined once and never
 * serialized.
 *
 * @example
 * ```typescript
 * const definition: GameDefinition = {
 *   gameClass: CheckersGame,
 *   gameType: 'checkers',
 *   minPlayers: 2,
 *   maxPlayers: 2,
 *   tutorial: {
 *     learnerSeat: 1,
 *     steps: [
 *       { id: 'intro', gate: { action: 'move', selections: { piece: { notation: 'c3' } } } },
 *       { id: 'capture', gate: { action: 'move', selections: { piece: { notation: 'd4' } } } },
 *     ],
 *   },
 * };
 * ```
 */
export interface TutorialDefinition {
  /**
   * The seat the learner plays (1-indexed). A game created in tutorial mode
   * seats the learner here and plays every other seat with the game's bot.
   * Required: the presets, gates and predicates a tutorial is written against
   * all assume one seat, so the tutorial names it.
   */
  learnerSeat: number;

  /**
   * The seed a game created in tutorial mode plays from, in place of the
   * table's, so its draws and the bot's replies line up the same way every time.
   */
  seed?: string;

  /** Ordered list of tutorial steps. */
  steps: TutorialStep[];

  /**
   * Optional setup callback run when a game is created in tutorial mode, after the game's own
   * opening and before the first step is activated, to put the board into the tutorial's
   * deterministic starting position, so the board is authoritative for any `advanceWhen`
   * predicates on the first step.
   *
   * @example
   * ```typescript
   * setup: (game) => (game as CheckersGame).resetToTutorialPreset()
   * ```
   */
  setup?: (game: Game) => void;
}

/**
 * One lesson of a `TutorialCourse`: a whole tutorial of its own, with its own learner seat, seed,
 * setup and steps, played in a game of its own. Step ids need only be unique within the lesson.
 */
export interface TutorialLesson extends TutorialDefinition {
  /** Stable id a host starts the lesson by. Unique within the course. */
  id: string;
  /** What the lesson teaches, as a learner reads it in a list of lessons. */
  title: string;
  /** The chapter the lesson belongs to. A chapter's lessons sit next to each other in `lessons`. */
  chapter?: string;
}

/**
 * A tutorial split into independent lessons, in their suggested order. The order is advice only:
 * any lesson can be started first, and finishing one says nothing about the others.
 */
export interface TutorialCourse {
  lessons: TutorialLesson[];
}

/** What a `GameDefinition.tutorial` holds: one tutorial, or a course of lessons. */
export type GameTutorial = TutorialDefinition | TutorialCourse;

/** Which tutorial a game created in tutorial mode plays: `true` for a single tutorial, or one lesson of a course. */
export type TutorialChoice = true | { lesson: string };

/**
 * How a tutorial game stands for its learner. Only `'completed'` is a success: a game that ends
 * before the steps do is `'defeated'`, whoever won it.
 */
export type TutorialOutcome = 'running' | 'completed' | 'defeated' | 'exited';

/**
 * Per-seat tutorial progress, stored in the serialized game state as `Game.tutorialProgress` (seat
 * to progress). JSON-plain (no functions, no element refs), so it round-trips without special
 * handling.
 */
export interface TutorialProgress {
  /**
   * ID of the currently active step. `null` means the tutorial has been
   * started but no step has been set yet (unusual edge case; prefer a
   * concrete first step on `start`).
   */
  stepId: string | null;

  /**
   * Lifecycle status of the tutorial for this seat.
   *   - `'running'`   – tutorial active, gate enforcement applies.
   *   - `'completed'` – learner finished all steps; the game is over.
   *   - `'exited'`    – learner explicitly skipped/exited; the game is over.
   */
  status: 'running' | 'completed' | 'exited';

  /** The lesson being played, when the game's tutorial is a `TutorialCourse`. */
  lessonId?: string;
}

/**
 * The tutorial field projected into `PlayerGameState` for the client: the active step's id plus its
 * authored `content`, `suppressAutoFill` and `suppressAutoFillFor`.
 *
 * Not the same as `TutorialProgress`, which is durable engine state.
 */
export interface TutorialStepView {
  /** ID of the currently active tutorial step. */
  stepId: string;

  /**
   * Annotation overlay content for this step, carried verbatim from `TutorialStep.content`. Absent
   * when the step carries no annotations.
   */
  content?: Annotation[];

  /**
   * Whether the UI should suppress single-enabled-choice auto-fill for selections on this step.
   * Carried from `TutorialStep.suppressAutoFill`.
   */
  suppressAutoFill?: boolean;

  /**
   * When set, scopes `suppressAutoFill` to the named selection only.
   * Carried from `TutorialStep.suppressAutoFillFor`.
   * Other selections in the same action still auto-fill normally.
   */
  suppressAutoFillFor?: string;
}
