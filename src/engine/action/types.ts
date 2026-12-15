import type { GameElement } from '../element/game-element.js';
import type { Game, PlayerOf } from '../element/game.js';
// Type only: boardsmith/world imports the engine at runtime, so a value import here would close the cycle.
import type { WorldActionBlock } from '../../world/action.js';
import type { ElementClass } from '../element/types.js';
import type { ActionMetadata, ElementRef, PickFilter, PickSubject, RefWithRole, ValidElement } from '../../types/protocol.js';
import type { TextPattern } from './text-rules.js';
import type { SubjectBinding, SubjectType } from './subject-type.js';
import type { JsonValue } from '../flow/types.js';
export type { PickFilter, RefWithRole };

/**
 * Selection types for action arguments
 */
export type SelectionType = 'element' | 'choice' | 'elements' | 'text' | 'number';

/**
 * A choice annotated with its disabled status.
 * Returned by getChoices() for all selection types.
 */
export type AnnotatedChoice<T> = {
  /** The actual choice value */
  value: T;
  /** The label a `{ value, label }` choice carried, when it carried one. */
  label?: string;
  /**
   * Disabled reason string, or false if selectable.
   * No bare `true` -- forces a reason string for good UX.
   */
  disabled: string | false;
};

/**
 * Base selection configuration
 */
export interface BaseSelection<T = unknown> {
  /** Selection name (becomes key in args) */
  name: string;
  /**
   * User-facing prompt. Can be a static string or a function that returns a string.
   * Functions are evaluated at render time with the current game state. A
   * function's prompt is not shown when `args` holds a card the player cannot see.
   */
  prompt?: string | ((context: ActionContext) => string);
  /**
   * Per-value gate for THIS selection, checked when the value is submitted.
   * Receives the value, the args collected so far (earlier selections are
   * present; later ones are not), and the action context.
   *
   * Contract: the same three returns as the action-level
   * {@link ActionDefinition.validate}:
   * - `true` → accepted
   * - `false` → rejected, with a generic `Invalid <name>` message
   * - a string → rejected, and the string IS the player-facing message, unless
   *   the value or `args` holds a card the player cannot see: then the generic
   *   message is shown and the string goes to the dev log
   *
   * Any other return value (notably a `{ valid, message }` object) is a
   * programming error and is reported as one; it is never silently treated as
   * a rejection.
   *
   * For a rule that spans SELECTIONS, use the action-level `.validate()`
   * instead: hanging a whole-submission rule on one field breaks the moment the
   * selection order changes or that selection is optional and skipped.
   */
  validate?: (value: T, args: Record<string, unknown>, context: ActionContext) => boolean | string;
}

/**
 * Board references for a choice — generalised array form.
 */
export interface ChoiceBoardRefs {
  refs: RefWithRole[];
}

/**
 * Configuration for multi-select choices.
 * Renders checkboxes instead of radio buttons, allowing multiple selections at once.
 */
export interface MultiSelectConfig {
  /** Minimum selections required (default: 1) */
  min?: number;
  /** Maximum selections allowed (default: unlimited) */
  max?: number;
  /**
   * With `min === max`, wait for the player to press Done after the last tick
   * instead of sending the pick on it, so the pick can still be changed.
   */
  confirm?: boolean;
}

/**
 * Configuration for an ORDERED, REPEATABLE list of choices.
 *
 * The bounds count ENTRIES, not distinct identities: `{ min: 0, max: 121 }`
 * takes up to 121 entries, and the same identity may fill as many of them as
 * the rules allow. Each occurrence is validated against the same authoritative
 * choice set, and the handler receives the entries in the order submitted.
 *
 * A `multiSelect` is a SET: order is incidental, a repeated identity is
 * refused, and the panel draws checkboxes. An `orderedList` is a SEQUENCE:
 * order is the rule, a repeat is a second instruction, and the panel draws a
 * list being built.
 */
export interface OrderedListConfig {
  /** Fewest entries the list may carry (default: 1) */
  min?: number;
  /** Most entries the list may carry (default: unlimited) */
  max?: number;
  /** Per-value occurrence caps. Values omitted from this list can repeat freely. */
  limits?: readonly { value: unknown; max: number }[];
}

/**
 * State for a pending action.
 * Tracked by the session to support step-by-step selection flow.
 */
export interface PendingActionState {
  /** Action being executed */
  actionName: string;
  /** Player seat number */
  playerPosition: number;
  /** Collected args for completed selections */
  collectedArgs: Record<string, unknown>;
  /** Index of current selection in action.selections */
  currentSelectionIndex: number;
  /**
   * Whether the action's `condition` held right after this seat's latest pick
   * of it. Absent before the first pick. Tells a condition another seat took
   * away (refused) from one the action's own picks ended (allowed).
   */
  conditionHeld?: boolean;
  /**
   * This seat's own picks that were still on offer right after its latest pick
   * that left the action open.
   */
  picksOnOffer?: string[];
  /**
   * The picks another action took since this seat made them, which
   * `executePendingAction` checks are still on offer before running.
   */
  stalePicks?: string[];
}

/**
 * Which of a selection's choices are offered but not selectable, and why
 * (`chooseFrom`, `chooseElement`, `chooseElements`).
 */
export interface DisabledRule<T> {
  /**
   * Work shared by every `disabled` call of ONE evaluation of the choices.
   * Runs once each time the engine evaluates them, before the first
   * `disabled` call, and its result is passed to each `disabled` call as
   * `prepared`. It is never kept between evaluations, so it always sees the
   * game as it is now. The builder refuses `prepare` without `disabled`.
   */
  prepare?: (context: ActionContext) => unknown;
  /**
   * Check if a choice should be disabled (visible but not selectable).
   * Returns a reason string if disabled, or false if selectable.
   * Only runs on items that passed filter (filter = visibility, disabled = selectability).
   * `prepared` is what `prepare` returned for this evaluation (undefined without one).
   * The reason is not shown for a choice the player cannot see, or while
   * `args` holds one; the choice stays disabled.
   */
  disabled?: (choice: T, context: ActionContext, prepared: unknown) => string | false;
}

/**
 * What the player is told when the value they submitted is no longer among a
 * selection's choices (`chooseFrom`, `chooseElement`, `chooseElements`).
 */
export interface UnavailableRule {
  /**
   * The player-facing refusal for a submitted value that is no longer listed:
   * someone else took the offer, the auction settled, a second tab acted first.
   * `disabled` covers a value still listed; this covers one that is gone.
   *
   * `value` is what was submitted, so it is `unknown`: for a choice, the value
   * sent; for an element, the element if it still exists and the player can
   * see it, otherwise the id the player knows it by, or `undefined` for an id
   * the player may no longer use, such as a card's old id sent after the card
   * was hidden again. Return the sentence the player reads, saying what
   * happened and what to do next. Without it the player reads a plain default,
   * and the engine's detailed text (the value and the current choices) goes to
   * the dev log. The default is also shown when `context.args` holds a card the
   * player cannot see.
   */
  unavailable?: (value: unknown, context: ActionContext) => string;
}

// Only the choosers fetch their choices against earlier picks, so only they may answer optional per move.
export interface OptionalRule {
  optional?: boolean | string | ((context: ActionContext) => boolean | string);
}

/**
 * Whether a lone enabled choice of this pick (`chooseFrom`, `chooseElement`,
 * `chooseElements`) is filled for the player.
 */
export interface AutoFillRule {
  /**
   * `false` keeps this pick from being filled when it offers one enabled
   * choice, so the player takes it with a press, while the action's other
   * picks still fill. Unlike `optional`, the pick cannot be skipped; unlike
   * `.manual()`, it holds back only this pick.
   */
  autoFill?: false;
}

/**
 * A chooseFrom choice that carries its own label. Its value is `value`, and
 * `label` is what the player reads.
 *
 * Only an object with `value` and nothing but an optional string `label` has
 * this shape. Any other object, such as `{ value: 'go', cost: 3 }`, is a value
 * in its own right and reaches every callback whole.
 */
export type LabelledChoice<V> = { value: V; label?: string };

/**
 * The value a chooseFrom choice `T` delivers: `V` for a {@link LabelledChoice},
 * and `T` itself for anything else. Distributes over a union, so
 * `'pass' | { value: 'go'; label: string }` delivers `'pass' | 'go'`.
 */
export type ChoiceValue<T> = T extends LabelledChoice<infer V>
  ? [Exclude<keyof T, 'value' | 'label'>] extends [never] ? V : T
  : T;

/**
 * Select from a list of choices. `T` is the value every callback receives; the
 * choices themselves are values or {@link LabelledChoice}s, which the engine
 * reads where the choices are built.
 */
export interface ChoiceSelection<T = unknown> extends BaseSelection<T>, DisabledRule<T>, UnavailableRule, AutoFillRule, OptionalRule {
  type: 'choice';
  /** Choices - can be static array or function. Each is a value or a {@link LabelledChoice}. */
  choices: unknown[] | ((context: ActionContext) => unknown[]);
  /**
   * Display function for choices. Not shown for a choice that is or holds a card the player cannot
   * see.
   */
  display?: (choice: T) => string;
  /**
   * The Action Panel category path for a choice, outermost first, as `.group()` places an action;
   * `[]` for the top level.
   */
  group?: (choice: T) => readonly string[];
  /** The subject type a value is a thing of. */
  subject?: SubjectBinding<T, ActionContext>;
  /** Get board element references for highlighting (source/target) */
  boardRefs?: (choice: T, context: ActionContext) => ChoiceBoardRefs;
  /** Keep the choices whose `key` equals an earlier pick's value; that pick must answer with one value, not a list. */
  filterBy?: PickFilter;
  /**
   * Name of a previous selection this choice depends on.
   * When specified, choices are computed for each possible value of the
   * dependent selection and sent to the client as a map.
   * Use this when choices are dynamically generated based on previous selections.
   */
  dependsOn?: string;
  /**
   * Enable multi-select mode with checkboxes instead of radio buttons.
   * Result will be an array of selected values.
   *
   * Can be:
   * - A number: shorthand for { min: 1, max: N }
   * - A config object: { min?: number, max?: number }
   * - A function: evaluated against the current state, returns a number or a
   *   config. It always returns one, so the value is always an array; return
   *   `{ min: 1, max: 1 }` for a single pick.
   *
   * @example
   * // Select up to 2 targets
   * multiSelect: 2
   *
   * @example
   * // Select exactly 3 items
   * multiSelect: { min: 3, max: 3 }
   *
   * @example
   * // Select 1 or more (no upper limit)
   * multiSelect: { min: 1 }
   *
   * @example
   * // Dynamic based on game state
   * multiSelect: (ctx) => ({ min: 1, max: ctx.game.activeDuel?.maxTargets ?? 1 })
   */
  multiSelect?: number | MultiSelectConfig | ((context: ActionContext) => number | MultiSelectConfig);
  /**
   * Ask for an ORDERED, REPEATABLE list of choices instead of a set.
   *
   * The value is an array in the order the player built it, and one identity may
   * appear more than once; each occurrence is a separate instruction validated
   * against the same choices. `min`/`max` count ENTRIES.
   *
   * Mutually exclusive with `multiSelect`; declaring both is refused by the
   * builder. See {@link OrderedListConfig}.
   *
   * @example
   * // Repair up to 121 buildings, in the order given, a damaged one twice if
   * // the resources left after the first pass still allow it.
   * orderedList: { min: 0, max: 121 }
   *
   * @example
   * // Up to N, where N is a fact about an earlier pick.
   * orderedList: (ctx) => ({ min: 1, max: Number(ctx.args.budget) })
   */
  orderedList?: number | OrderedListConfig | ((context: ActionContext) => number | OrderedListConfig);
}

/**
 * Select an element from the board
 */
export interface ElementSelection<T extends GameElement = GameElement> extends BaseSelection<T>, DisabledRule<T>, UnavailableRule, AutoFillRule, OptionalRule {
  type: 'element';
  /**
   * Elements to choose from (alternative to filter/from pattern).
   * Used by chooseElement() when candidates are precomputed.
   */
  elements?: T[] | ((context: ActionContext) => T[]);
  /** Filter which elements can be selected */
  filter?: (element: GameElement, context: ActionContext) => boolean;
  /** Limit selection to elements of this class */
  elementClass?: ElementClass<T>;
  /** Starting point for the search (defaults to game) */
  from?: GameElement | ((context: ActionContext) => GameElement);
  /**
   * Custom display function for the element's label (for UI buttons). If not
   * provided, uses the element's notation or name, numbered when several
   * elements share it. Not shown when a candidate or `args` holds a card the
   * player cannot see.
   */
  display?: (element: T, context: ActionContext, allElements: T[]) => string;
  /**
   * The Action Panel category path for an element, outermost first, as `.group()` places an action;
   * `[]` for the top level.
   */
  group?: (element: T, context: ActionContext) => readonly string[];
  /** The subject type a value is a thing of. */
  subject?: SubjectBinding<T, ActionContext>;
  /** Get board element reference for highlighting */
  boardRef?: (element: T, context: ActionContext) => ElementRef;
  /**
   * Name of a previous selection this element selection depends on.
   * When specified, elements are computed for each possible value of the
   * dependent selection and sent to the client as a map.
   * Use this when elements are dynamically filtered based on previous selections.
   */
  dependsOn?: string;
}

/**
 * Select multiple game elements (produced by chooseElements()).
 *
 * Like {@link ElementSelection} but the resolved value is an array of Element
 * objects. Values on the wire are element IDs (numbers), display names
 * auto-disambiguate, and custom UIs send IDs directly.
 *
 * @example
 * ```typescript
 * action('discard')
 *   .chooseElements('cards', {
 *     elements: (ctx) => [...ctx.player.hand.all(Card)],
 *     multiSelect: { min: 0, max: 2 },
 *   })
 *   .execute(({ cards }) => {
 *     for (const card of cards) card.discard();
 *   });
 * ```
 */
export interface ElementsSelection<T extends GameElement = GameElement> extends BaseSelection<T>, DisabledRule<T>, UnavailableRule, AutoFillRule, OptionalRule {
  type: 'elements';
  /**
   * Elements to choose from - can be static array or function.
   * The value sent to the server will be the element's ID (number).
   */
  elements: T[] | ((context: ActionContext) => T[]);
  /**
   * Custom display function. If not provided, uses element.name with
   * automatic disambiguation (e.g., "Guards #1", "Guards #2"). Not shown
   * when a candidate or `args` holds a card the player cannot see.
   */
  display?: (element: T, context: ActionContext, allElements: T[]) => string;
  /** Get board element reference for highlighting */
  boardRef?: (element: T, context: ActionContext) => ElementRef;
  /**
   * Enable multi-select mode with checkboxes.
   * Result will be an array of elements.
   */
  multiSelect?: number | MultiSelectConfig | ((context: ActionContext) => number | MultiSelectConfig);
  /**
   * Name of a previous selection this element selection depends on.
   * When specified, elements are computed for each possible value of the
   * dependent selection and sent to the client as a map.
   * Use this when elements are dynamically filtered based on previous selections.
   */
  dependsOn?: string;
}

/**
 * The `maxLength` `enterText()` applies when a game does not set its own.
 *
 * There is no unbounded option: player text is copied into every retained undo
 * checkpoint and every seat's view, so a field costs its length times the
 * action count and the seat count (see `docs/state-size.md`). Games that want
 * prose should raise it knowingly.
 */
export const DEFAULT_TEXT_MAX_LENGTH = 256;

export interface TextSelection extends BaseSelection<string> {
  /** Make this selection optional. If a string, shows that text instead of "Skip". */
  optional?: boolean | string;
  /**
   * The text names a thing of this type that no list may show. A typed pick has no list to
   * describe, so its context is never read.
   */
  subject?: SubjectType<string, never>;
  type: 'text';
  /** Pattern the text must match, and the sentence a player is shown when it does not. */
  pattern?: TextPattern;
  /** Min length */
  minLength?: number;
  /**
   * Max length. Always set: `enterText()` applies {@link DEFAULT_TEXT_MAX_LENGTH}
   * when the game does not, so no text selection is unbounded.
   */
  maxLength: number;
  /**
   * The most UTF-8 bytes the text may add to a world partition, measured as the
   * partition store measures. Optional: a character costs at most three bytes,
   * so `maxLength` already bounds the bytes at three times itself. Set this when
   * the text is sized against a byte budget, such as a partition that holds many
   * posts.
   */
  maxBytes?: number;
  /**
   * Ask for the text in a resizable box rather than on a single line.
   *
   * Presentation, plus one rule: a multiline field admits line feed and tab,
   * and a single-line field refuses both, as it refuses every other control
   * character. They count toward the length like any other character. The value
   * is otherwise the same string, under the same `minLength`, `maxLength`,
   * `pattern` and `validate`.
   *
   * Set it when the field is prose the player has to read back as well as
   * write: a description, a message, a log entry.
   */
  multiline?: boolean;
}

/**
 * Enter a number
 */
export interface NumberSelection extends BaseSelection<number> {
  /** Make this selection optional. If a string, shows that text instead of "Skip". */
  optional?: boolean | string;
  type: 'number';
  /** Minimum value */
  min?: number;
  /** Maximum value */
  max?: number;
  /** Must be integer */
  integer?: boolean;
  /**
   * The value the field opens on. Not a default for an omitted answer: an
   * optional pick the player skips is still absent. The player may change or
   * clear it.
   *
   * Checked against this pick's own `min`, `max` and `integer` when the action
   * is declared.
   */
  initial?: number;
  /**
   * What the value the player is on means, matching the callback the choice
   * kinds take.
   *
   * Evaluated once per value in the range when the pick's metadata is built, so
   * the pick must have an enumerable range (`min`, `max`, `integer: true`) of at
   * most 200 values, which `enterNumber` enforces.
   */
  display?: (value: number) => string;
}

/**
 * Union of all selection types
 */
export type Selection =
  | ChoiceSelection
  | ElementSelection
  | ElementsSelection
  | TextSelection
  | NumberSelection;

/**
 * Context passed to selection functions, validators, and execute handlers.
 *
 * Generic over the concrete game type `G` so that `ctx.game` is fully typed
 * (no `as MyGame` cast needed). When created via `Action.create<MyGame>(...)`,
 * the game type threads through every callback in the builder chain.
 *
 * @typeParam Args - What `args` holds. The action builder types it from the
 *   chain: the picks declared so far and any `.followUpArgs<...>()`, so a key
 *   nothing declared is an error. Untyped code sees a plain record.
 */
export interface ActionContext<G extends Game = Game, Args extends Record<string, unknown> = Record<string, unknown>> {
  /** The game instance, typed as the concrete game class. */
  game: G;
  /**
   * The player taking the action, typed as the game's own Player subclass
   * (see {@link PlayerOf}), derived from `G`.
   */
  player: PlayerOf<G>;
  /** Arguments collected so far */
  args: Args;
}

/**
 * A condition predicate function that checks if an action is available.
 *
 * @typeParam G - The concrete Game subclass, so `ctx.game` is fully typed.
 * @typeParam Args - What `ctx.args` holds; see {@link ActionContext}.
 */
export type ConditionPredicate<G extends Game = Game, Args extends Record<string, unknown> = Record<string, unknown>> =
  (context: ActionContext<G, Args>) => boolean;

/**
 * Object-based condition where keys are human-readable labels and values are predicates.
 * This format enables automatic debug tracing - each label appears in debug output
 * when its condition fails.
 *
 * @example
 * ```typescript
 * {
 *   'has cards in hand': (ctx) => ctx.player.hand.count() > 0,
 *   'is current player': (ctx) => ctx.player === ctx.game.currentPlayer
 * }
 * ```
 */
export type ObjectCondition<G extends Game = Game, Args extends Record<string, unknown> = Record<string, unknown>> =
  Record<string, ConditionPredicate<G, Args>>;

/**
 * Condition configuration using object format with labeled predicates.
 *
 * Each key is a human-readable label that appears in debug output when
 * the condition fails. All predicates must pass for the action to be available.
 *
 * @example
 * ```typescript
 * .condition({
 *   'has cards in hand': (ctx) => ctx.player.hand.count() > 0,
 *   'is current player': (ctx) => ctx.player === ctx.game.currentPlayer
 * })
 * ```
 */
export type ConditionConfig<G extends Game = Game, Args extends Record<string, unknown> = Record<string, unknown>> =
  ObjectCondition<G, Args>;

/**
 * Definition of an action
 */
export interface ActionDefinition {
  /** Unique action name */
  name: string;
  /** User-facing prompt, evaluated for the seat when metadata is built. */
  prompt?: string | ((context: ActionContext) => string);
  /** Selections required for this action */
  selections: Selection[];
  /**
   * Condition for when this action is available: an object of labelled
   * predicates, `{ 'label': predicate }`, all of which must pass. A failing
   * label appears in debug output.
   *
   * @see ConditionConfig for details and examples
   */
  condition?: ConditionConfig;
  /**
   * Offer the action, but greyed out, with the reason why.
   *
   * Return a reason string to disable the action's button, or `false` to leave
   * it enabled. The only way to disable an action is to say why, so a player
   * never meets a dead button with no explanation. Same `string | false`
   * contract as a selection's `disabled` (see {@link ChoiceSelection.disabled}).
   *
   * Choose between this and `condition`:
   * - `condition`: the action is irrelevant here. It vanishes from the panel
   *   ("play a card" during someone else's turn).
   * - `disabled`: the action is relevant but currently blocked, and the player
   *   would otherwise wonder why ("Build" while you are two wood short).
   *
   * Enforced server-side: a disabled action is refused with its reason even if
   * a client submits it anyway.
   *
   * Runs at availability time with empty args (`ctx.args` is `{}`), like
   * `condition`; a rule that needs the resolved selections belongs in
   * `validate`. Set via `.disabled(fn)`.
   */
  disabled?: (context: ActionContext) => string | false;
  /**
   * Whole-action gate, checked at submit time with every selection already
   * resolved: the place for a rule that spans selections ("play at least two
   * cards", "the total must not exceed your action points") and needs to say
   * why it refused.
   *
   * Same contract as the per-selection `validate` (see
   * {@link BaseSelection.validate}):
   * - `true`: the action may proceed
   * - `false`: refused, with a generic message
   * - a string: refused, and the string is the player-facing message, unless
   *   `args` holds a card the player cannot see: then the generic message is
   *   shown and the string goes to the dev log
   *
   * Any other return value (such as a `{ valid, message }` object) is a
   * programming error: the action is refused and the engine explains the real
   * contract.
   *
   * Runs after `condition` and after every selection validates, and only at
   * submit time; it never affects whether the action is offered. Set via
   * `.validate(fn)`.
   */
  validate?: (args: Record<string, unknown>, context: ActionContext) => boolean | string;
  /** The effect to execute */
  execute: (args: Record<string, unknown>, context: ActionContext) => ExecuteResult | void;
  /**
   * Whether this action can be undone (default: true).
   * Set to false for actions that reveal hidden information (e.g., drawing cards),
   * involve randomness (e.g., dice rolls), or shouldn't be undoable for game reasons.
   * Undo cannot go back past a non-undoable action.
   */
  undoable?: boolean;
  /**
   * In a step declared `seatUndo: true`, its seat may take it back on its own
   * although it changed the shared board, until another seat's action changes
   * or picks an element it changed. Set via `.seatUndoable()`.
   */
  seatUndoable?: true;
  /**
   * When true, a sole no-selection action is still auto-started (surfaced to the
   * player) but is never auto-executed for them: the player must take the beat
   * themselves (e.g. a draw). Default false, which auto-executes a sole
   * no-selection action. Set via `.manual()`. A human-UI hint only: a bot seat
   * still plays a sole legal move unconditionally.
   */
  manual?: boolean;
  /** Things the action is about without picking them, for one seat now; set via `.about()`. */
  about?: ((context: ActionContext) => PickSubject[])[];
  /**
   * This verb permanently ends something, so the Action Panel draws it apart
   * from the rest. Set via `.destructive()`.
   *
   * Presentation only: it changes nothing about availability, validation or
   * what the rules do.
   */
  destructive?: boolean;
  /**
   * The Action Panel menu path this action's start button sits at, outermost
   * first. Absent means the top level. Set via `.group()`.
   *
   * Arrangement only: a path decides where a button is drawn and nothing about
   * whether the action is offered, enabled, or accepted. Each segment is both
   * the group's label and its identity.
   */
  group?: readonly string[];
  /**
   * Sort key for this action's start button within its menu level.
   * Absent sorts as `0`. Set via `.order()`.
   */
  order?: number;
  /**
   * Help text shown to players on hover/tap. Display-only; never used as a predicate.
   * Set via the `.help(text)` builder method. Propagates into ActionMetadata for both
   * initial and followUp actions.
   */
  help?: string;
  /**
   * Set when the action chain ended with `.build()` without ever calling
   * `.execute(fn)`, so `execute` is still the builder's no-op default.
   * `Game#registerAction()` throws on such a definition: `.build()` output is
   * for inspection only unless the chain later calls `.execute(fn)`.
   */
  handlerless?: boolean;
  /**
   * The world-owned block of an action. Present on every action a world bundle
   * registers, because `worldAction()` builds one; absent on every action a
   * table registers, and nothing on a table reads it.
   */
  world?: WorldActionBlock;
}

/**
 * Configuration for a follow-up action that should automatically chain
 * after this action completes.
 */
export interface FollowUpAction {
  /** Name of the action to chain to */
  action: string;
  /** Args to pre-fill in the follow-up action (e.g., element IDs, context) */
  args?: Record<string, unknown>;
  /**
   * Display strings for args shown in the action panel.
   * Use this to provide user-friendly names for ID-based args. An element pick
   * pre-filled by id needs none: it is labelled as that pick's choices are.
   * @example
   * ```typescript
   * followUp: {
   *   action: 'collectEquipment',
   *   args: { heroId: hero.id, roomId: room.id },
   *   display: { heroId: 'Brann', roomId: 'Silver Mine' },
   * }
   * ```
   */
  display?: Record<string, string>;
}

/**
 * A follow-up as a player's client receives it: the {@link FollowUpAction} the
 * game returned, plus the metadata of the action it names.
 *
 * The session attaches `metadata` because a follow-up action is usually not in
 * the player's available actions (it is gated by the chain), so the client has
 * nowhere else to read its picks from. `TElement` is the element shape inside
 * those picks: the wire shape by default, the UI's enriched shape once the
 * action controller has resolved it.
 */
export interface FollowUpOffer<TElement extends ValidElement = ValidElement> extends FollowUpAction {
  /** Metadata for the follow-up action, absent when it could not be built for this player. */
  metadata?: ActionMetadata<TElement>;
}

/**
 * What an action's `execute()` may return. The engine-only flags are typed
 * `never` so game code cannot set them; the engine also drops them at run time.
 */
export interface ExecuteResult {
  /** Whether the action succeeded */
  success: boolean;
  /** Error message if failed */
  error?: string;
  partiallyApplied?: never;
  notSimulable?: never;
  rulesError?: never;
  /** Additional data to return */
  data?: Record<string, unknown>;
  /** Message to log */
  message?: string;
  /**
   * Optional follow-up action to chain after this action completes.
   * When specified, the follow-up action automatically starts with
   * the provided args pre-filled. This enables seamless multi-phase
   * actions where state changes are visible between phases.
   *
   * @example
   * ```typescript
   * Action.create('explore')
   *   .chooseElement('hero', { ... })
   *   .execute((args, ctx) => {
   *     const room = args.hero.getCurrentRoom();
   *     drawEquipmentToStash(room);
   *     room.explored = true;
   *
   *     return {
   *       success: true,
   *       followUp: room.stashCount > 0 ? {
   *         action: 'collectEquipment',
   *         args: { heroId: args.hero.id, roomId: room.id }
   *       } : undefined
   *     };
   *   });
   * ```
   */
  followUp?: FollowUpAction;
}

/**
 * Result of action execution: what `execute()` returned, plus the flags only the engine sets.
 */
export interface ActionResult extends Omit<ExecuteResult, 'partiallyApplied' | 'notSimulable' | 'rulesError'> {
  /**
   * Set by the engine when the action failed after it may have changed the
   * game: `execute()` or a pick's callback threw. The runner then rolls the
   * game back to the pre-action checkpoint, so a failed action did nothing.
   * Never set by game code.
   */
  partiallyApplied?: boolean;
  /**
   * Set when the failure was a {@link NotSimulableError}: the game saying this
   * move is legal but cannot be resolved from the information state it has. A
   * bot drops the move from its search rather than counting it as a failure.
   */
  notSimulable?: boolean;
  /**
   * Set when the failure was a crash in the rules: `execute()` threw something
   * that is not a {@link PlayerFacingError}. A refusal never carries it, whatever
   * its words, so a caller can tell the rules saying no from the rules breaking.
   * Never set by game code.
   */
  rulesError?: boolean;
}

/**
 * Serialized action for transmission
 */
export interface SerializedAction {
  /** Action name */
  name: string;
  /** Player position */
  player: number;
  /** Serialized arguments */
  args: Record<string, unknown>;
  /** Whether this action was undoable (false if action.undoable was false) */
  undoable?: boolean;
  /** Set when the host took this action for the seat because its time ran out. Never undoable. */
  timedOut?: true;
}

/**
 * A seat's part of a timed step, ended by the host because the time per turn
 * ran out while the seat held a follow-up the step offered no idle action
 * beside. No action ran: a replay re-applies it through `Game.expireHeldSeat`.
 * It is never undoable, and it counts as one entry in the step's undo window
 * like the actions around it.
 */
export interface SerializedSeatExpiry {
  kind: 'seatExpiry';
  /** The seat whose part ended */
  player: number;
  undoable: false;
}

/**
 * A seat taking back its own last action in a simultaneous step that undoes
 * per seat (`simultaneousActionStep({ seatUndo: true })`). Only that seat's
 * own state went back, so the history grows by this entry instead of being
 * cut back. A replay re-applies it through `GameRunner.undoSeatAction`.
 */
export interface SerializedSeatUndo {
  kind: 'seatUndo';
  /** The seat that took back its action */
  player: number;
  /** Never set: a seat's undo is not something any undo reaches behind. */
  undoable?: undefined;
}

/**
 * The result an `externalResult` step applied, as its `validate` returned it. No seat took it: a
 * replay applies it again to the same pending work. Never undoable.
 */
export interface SerializedExternalResult {
  kind: 'externalResult';
  /** Never set: no seat took it. */
  player?: undefined;
  /** The step's name. */
  step: string;
  /** The pending work it was applied to. */
  id: string;
  result: JsonValue;
  undoable: false;
}

/**
 * A change the debug panel made to the game, outside its rules: move an element
 * into a space, shuffle a space, put an element at another place among its
 * siblings, or set an attribute its class lists in `static debugEditable`.
 */
export type DebugEdit =
  | { type: 'move'; elementId: number; destinationId: number; position?: 'first' | 'last' }
  | { type: 'shuffle'; spaceId: number }
  | { type: 'reorder'; elementId: number; targetIndex: number }
  | { type: 'setAttribute'; elementId: number; attribute: string; value: DebugAttributeValue };

/** A value the debug panel sets an attribute to: a seat number for a `seat` attribute, or null for no seat. */
export type DebugAttributeValue = string | number | boolean | null;

/**
 * A debug panel edit, recorded so undo, rewind and replay treat it as one step
 * of the game: an undo or rewind to before it takes it back, and a replay
 * applies it again.
 */
export interface SerializedDebugEdit {
  kind: 'debugEdit';
  edit: DebugEdit;
  /** Never set: no seat made it. */
  player?: undefined;
  /** Never set: an undo or rewind takes it back like an action. */
  undoable?: undefined;
}

/**
 * One entry of a game's action history: an action a seat took, a timed seat
 * the host closed, a seat's undo in a step that undoes per seat, an external
 * result the host applied, or a debug panel edit. Every consumer that walks the
 * history (replay, undo, the debug timeline) tells them apart with
 * `isSeatExpiry`, `isSeatUndo`, `isExternalResult` and `isDebugEdit`.
 */
export type HistoryEntry = SerializedAction | SerializedSeatExpiry | SerializedSeatUndo | SerializedExternalResult | SerializedDebugEdit;

export function isDebugEdit(entry: HistoryEntry): entry is SerializedDebugEdit {
  return 'kind' in entry && entry.kind === 'debugEdit';
}

/** Whether `entry` records a seat the host closed at a deadline rather than an action. */
export function isSeatExpiry(entry: HistoryEntry): entry is SerializedSeatExpiry {
  return 'kind' in entry && entry.kind === 'seatExpiry';
}

/** Whether `entry` records a seat taking back its own last action rather than an action. */
export function isSeatUndo(entry: HistoryEntry): entry is SerializedSeatUndo {
  return 'kind' in entry && entry.kind === 'seatUndo';
}

/** Whether `entry` records the result an external-result step applied rather than an action. */
export function isExternalResult(entry: HistoryEntry): entry is SerializedExternalResult {
  return 'kind' in entry && entry.kind === 'externalResult';
}

/**
 * Validation result
 */
export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

/** Detail of a condition check for deep tracing. */
export interface ConditionDetail {
  /** Human-readable label (e.g., "hasStash(primaryCrew)") */
  label: string;
  /** The actual value that was checked */
  value: unknown;
  /** Whether this check passed (truthy) */
  passed: boolean;
  /** Nested condition details for complex checks */
  children?: ConditionDetail[];
}

/**
 * Trace information for a pick within an action.
 * A "pick" represents a choice the player must make during action resolution.
 */
export interface PickTrace {
  /** Pick name */
  name: string;
  /** Pick type (choice, player, element, etc.) */
  type: string;
  /** Number of available choices */
  choiceCount: number;
  /** Whether auto-selected (a pick with one possible answer) */
  skipped?: boolean;
  /** Whether this pick is optional. If a string, shows that text instead of "Skip". */
  optional?: boolean | string;
  /** Whether filterBy was applied */
  filterApplied?: boolean;
  /** Name of pick this depends on (if using dependsOn) */
  dependentOn?: string;
  /**
   * This step comes after the one the player is waiting on, so it was not
   * evaluated: its candidates depend on answers that do not exist yet.
   * `choiceCount` is not meaningful on such a step, and it is never the reason
   * an action is or is not offered.
   */
  notYetAskable?: boolean;
}

/**
 * Complete trace of action availability check.
 * Used by debug interface to show why actions are available/unavailable.
 */
export interface ActionTrace {
  /** Action name */
  actionName: string;
  /** Whether the action is available */
  available: boolean;
  /** Result of condition check (true/false/undefined if no condition) */
  conditionResult?: boolean;
  /** Error message if condition threw */
  conditionError?: string;
  /** Detailed condition trace (automatically populated for object-based conditions) */
  conditionDetails?: ConditionDetail[];
  /** Trace of each pick */
  selections: PickTrace[];
}

/**
 * Detailed info about a pick's availability.
 * Used by debugActionAvailability() for human-readable output.
 * A "pick" represents a choice the player must make.
 */
export interface PickDebugInfo {
  /** Pick name */
  name: string;
  /** Number of choices available */
  choices: number;
  /** Whether this pick passed (had choices or was optional) */
  passed: boolean;
  /** Human-readable note explaining the status */
  note?: string;
}

/**
 * Human-readable debug information about why an action is or isn't available.
 *
 * @example
 * ```typescript
 * const debug = game.debugActionAvailability('equipItem', player);
 * if (!debug.available) {
 *   console.log(debug.reason);
 *   // "Selection 'equipment' has no valid choices"
 *
 *   for (const sel of debug.details.selections) {
 *     console.log(`${sel.name}: ${sel.choices} choices - ${sel.note}`);
 *   }
 * }
 * ```
 */
export interface ActionDebugInfo {
  /** Action name */
  actionName: string;
  /** Whether the action is available */
  available: boolean;
  /**
   * Human-readable explanation of why the action is/isn't available.
   * Examples:
   * - "Action is available with 3 choices for 'target'"
   * - "Condition failed: player has no action points"
   * - "Selection 'equipment' has no valid choices"
   */
  reason: string;
  /** Detailed breakdown */
  details: {
    /** Whether the action's condition passed (true if no condition) */
    conditionPassed: boolean;
    /** Condition failure details if available */
    conditionNote?: string;
    /** Info about each pick */
    selections: PickDebugInfo[];
  };
}

