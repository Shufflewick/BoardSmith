/**
 * Standard error codes for programmatic error handling.
 * Use these instead of matching error strings.
 *
 * This is the single source of truth for error codes across all layers
 * (runtime, session, server). The error originates where it is detected and
 * carries its own `ErrorCode` outward — never re-inferred from prose.
 *
 * @example
 * ```typescript
 * import { ErrorCode } from 'boardsmith/session';
 *
 * const result = await session.performAction('move', player, args);
 * if (!result.success) {
 *   switch (result.errorCode) {
 *     case ErrorCode.NOT_YOUR_TURN:
 *       showToast('Please wait for your turn');
 *       break;
 *     case ErrorCode.ACTION_NOT_AVAILABLE:
 *       refreshActions();
 *       break;
 *     default:
 *       showToast(result.error || 'An error occurred');
 *   }
 * }
 * ```
 */
export enum ErrorCode {
  INVALID_PLAYER = 'INVALID_PLAYER',
  NOT_YOUR_TURN = 'NOT_YOUR_TURN',

  ACTION_NOT_FOUND = 'ACTION_NOT_FOUND',
  ACTION_NOT_AVAILABLE = 'ACTION_NOT_AVAILABLE',
  /**
   * The host has no handler for this op at all: a table without
   * teaching support, say. Clients recognise it by this code, never the text.
   */
  UNKNOWN_OP = 'UNKNOWN_OP',
  /**
   * The host did not send the request on, because it is not connected to the table. The shell
   * holds back its toast while the connection dot shows stale, since the dot already says so.
   */
  NOT_CONNECTED = 'NOT_CONNECTED',
  INVALID_PICK = 'INVALID_PICK',
  PICK_NOT_FOUND = 'PICK_NOT_FOUND',
  /**
   * The step was reached and has nothing to pick: a dead end, said to
   * the player rather than drawn as an empty list.
   */
  PICK_HAS_NO_CANDIDATES = 'PICK_HAS_NO_CANDIDATES',

  NOT_AWAITING_INPUT = 'NOT_AWAITING_INPUT',
  INVALID_ACTION_INDEX = 'INVALID_ACTION_INDEX',
  NO_ACTIONS_TO_UNDO = 'NO_ACTIONS_TO_UNDO',
  CANNOT_REWIND_FORWARD = 'CANNOT_REWIND_FORWARD',
  UNDO_NOT_ALLOWED = 'UNDO_NOT_ALLOWED',
  /**
   * A submission named a round that has since closed. Normal, not a
   * fault: the round resolved without it, and the seat can act in the current
   * one. Hosts tell it apart from every other refusal by this code, never by
   * the message.
   */
  STALE_SUBMISSION = 'STALE_SUBMISSION',
  /** An external-result step's `validate` refused the reported result. */
  INVALID_REPORT = 'INVALID_REPORT',

  /**
   * A pick's `choices()` threw a PlayerFacingError: the rules saying no. A crash there is
   * ENGINE_ERROR.
   */
  CHOICES_EVALUATION_ERROR = 'CHOICES_EVALUATION_ERROR',
  /**
   * A pick's `elements()` threw a PlayerFacingError: the rules saying no. A crash there is
   * ENGINE_ERROR.
   */
  ELEMENTS_EVALUATION_ERROR = 'ELEMENTS_EVALUATION_ERROR',

  ENGINE_ERROR = 'ENGINE_ERROR',
  ACTION_EXECUTION_ERROR = 'ACTION_EXECUTION_ERROR',
}

/**
 * What every game option may declare. A game declares its options in one
 * place, the `gameOptions` list of `boardsmith.json`, each entry one of these
 * with an `id`. Every option has a `default`, which every selection and
 * every `start` fills in when nobody chose the option, so a game reads
 * `options.x` and never repeats the default in code.
 *
 * `designerOnly: true` marks a knob for the game's designer, a balance scale for
 * instance: `boardsmith build` leaves it out of the manifest, so no lobby, preset
 * or platform offers it, and `selectGameOptions` refuses a player's selection
 * naming it. Only `boardsmith simulate` (`--game-option`, `--compare`) and the dev
 * host's table setup set it, through `selectDesignerGameOptions`; every real game
 * is played at its default, which the rules bundle carries.
 */
interface GameOptionBase {
  label: string;
  description?: string;
  designerOnly?: true;
}

/** Number option definition */
export interface NumberOption extends GameOptionBase {
  type: 'number';
  default: number;
  min?: number;
  max?: number;
  step?: number;
}

/** Select option definition. Values are strings, the only ones the platform's lobby carries. */
export interface SelectOption extends GameOptionBase {
  type: 'select';
  default: string;
  choices: Array<{ value: string; label: string }>;
}

/** Boolean option definition */
export interface BooleanOption extends GameOptionBase {
  type: 'boolean';
  default: boolean;
}

/** Union type for game-level options */
export type GameOptionDefinition = NumberOption | SelectOption | BooleanOption;

/**
 * One seat's configuration, as a host passes it in the game's `playerConfigs` constructor option.
 */
export interface PlayerConfig {
  name?: string;
  isBot?: boolean;
  botLevel?: string;
  /** Custom player options (color, role, etc.) */
  [key: string]: unknown;
}

/**
 * Reference to a board element for highlighting and identification.
 * Used in action selections and UI highlighting.
 *
 * Matching is precedence-based wherever a ref is resolved (`matchesRef` in
 * useBoardInteraction, and the tutorial overlay): id wins, else notation, else
 * name. At least one field must be set to form a meaningful ref.
 */
export interface ElementRef {
  /** Element ID (for direct lookup) */
  id?: number;
  /** Element name (for display) */
  name?: string;
  /** Chess-style notation (e.g., "A1", "e4") */
  notation?: string;
}

/** A board element reference with a role indicating its highlight purpose. */
export interface RefWithRole {
  ref: ElementRef;
  role: 'source' | 'target' | 'highlight';
}

/** Which thing of a declared subject type: the type's name and the key its one key function gave. */
export interface SubjectRef {
  type: string;
  key: string;
}

/** The thing a candidate row is, as its subject type describes it. */
export interface PickSubject extends SubjectRef {
  /** The thing's own name, not a verb's wording for it. Absent only in a world offer that did not hydrate what names it. */
  label?: string;
  /** The board element the thing is, when it is one. */
  element?: number;
  /** Category path for a long list, outermost first; at most two levels. */
  category?: readonly string[];
  /** Other things whose verbs belong with this one: a pack's unit type. */
  related?: readonly SubjectRef[];
  /** The thing this one belongs to: a blueprint's tower. */
  within?: SubjectRef;
}

/** A subject type a pick binds. */
export interface PickSubjectType {
  name: string;
  /** Every thing of the type is a piece the player already has on the board. */
  onBoard: boolean;
}

/** An orderedList pick's resolved bounds, counting entries; `max` is absent when unbounded. */
export type OrderedListBounds = { min: number; max?: number };

/** A multiSelect pick's resolved bounds, as the seat is sent them. */
export interface MultiSelectBounds {
  /** Minimum selections required (default: 1) */
  min: number;
  /** Maximum selections allowed (undefined = unlimited) */
  max?: number;
  /** A fixed count waits for Done instead of sending on the last tick. */
  confirm?: true;
}

/** What every candidate a pick offers can carry, a choice or an element. */
interface PickCandidate {
  /** Board element references with roles (source/target/highlight); an element's are typically [{ ref, role: 'highlight' }] */
  refs?: RefWithRole[];
  /** Disabled reason string, present only when the candidate is disabled */
  disabled?: string;
  /** The Action Panel category path, outermost first; absent at the top level. */
  group?: readonly string[];
  /** The thing this candidate is, when the pick binds a subject type. */
  subject?: PickSubject;
}

/**
 * Choice with optional board references for highlighting.
 */
export interface ChoiceWithRefs extends PickCandidate {
  value: unknown;
  display: string;
  /** Most times this value may appear in an ordered list. Absent when unlimited. */
  maxOccurrences?: number;
}

/**
 * Valid element for element selection.
 */
export interface ValidElement extends PickCandidate {
  id: number;
  /** Display label for this element */
  display?: string;
}

/**
 * Filter configuration for dependent picks.
 */
export interface PickFilter {
  /** Key in the choice value object to filter by */
  key: string;
  /** Name of the previous pick to match against */
  selectionName: string;
}

/**
 * A structured warning raised when a game callback (e.g. `boardRefs()`, `display()`, `boardRef()`)
 * throws but the pick or op still succeeds with a fallback. `message` is a sanitized,
 * human-readable summary; it never carries `error.stack` or other implementation details.
 */
export interface WarningEntry {
  /** Stable machine-readable code (e.g. 'BOARD_REFS_ERROR', 'DISPLAY_ERROR'). */
  code: string;
  /** Sanitized, human-readable summary. Never error.stack or a file path. */
  message: string;
  /** Where the warning originated (e.g. 'boardRefs(...)', 'display(...)'). */
  source: string;
}

/**
 * Pick metadata for auto-UI generation.
 * A pick is a choice the player makes while resolving an action.
 *
 * `TElement` lets the UI bind each candidate to its enriched element type
 * (see `ValidElement` in `useActionControllerTypes.ts`).
 */
export interface PickMetadata<TElement extends ValidElement = ValidElement> {
  name: string;
  type: 'choice' | 'element' | 'elements' | 'number' | 'text';
  prompt?: string;
  /** If true, shows "Skip" button. If a string, shows that text instead. */
  optional?: boolean | string;
  /** `optional` is a function of earlier picks not bound here, so it is known only once the pick is fetched. */
  optionalFollowsAnswers?: true;
  /** `false`: a lone enabled choice is left for the player to take, never filled for them. */
  autoFill?: false;
  /** The subject types this pick's values are things of. */
  subjectTypes?: readonly PickSubjectType[];
  /** For choice picks: available choices */
  choices?: ChoiceWithRefs[];
  /** For choice picks: filter choices based on a previous pick */
  filterBy?: PickFilter;
  /** The pick whose answer this pick's choices are fetched against. */
  dependsOn?: string;
  /** For multi-select choice picks: min/max selection configuration */
  multiSelect?: MultiSelectBounds;
  /** The list bounds read earlier answers, so these, resolved before any, hold only until the pick is fetched. */
  boundsFollowAnswers?: true;
  /**
   * For ordered, repeatable choice picks: how many entries the list may carry.
   *
   * Present instead of `multiSelect`, never alongside it, which tells a host to draw a list
   * built one entry at a time with repeats allowed and order kept. An absent `max` means no
   * upper bound, because `Infinity` becomes `null` in JSON.
   */
  orderedList?: OrderedListBounds;
  /** For element picks: CSS class name of selectable elements */
  elementClassName?: string;
  /** For element picks: list of valid element IDs the user can select */
  validElements?: TElement[];
  /** For number inputs: minimum value */
  min?: number;
  /** For number inputs: maximum value */
  max?: number;
  /** For number inputs: integer only */
  integer?: boolean;
  /**
   * For number picks: the value the field opens on.
   *
   * Absent unless the action declared one. It is a starting value, not a default
   * for an omitted answer: a player may change or clear it, and an optional pick
   * they skip is still absent. It always satisfies `min`/`max`/`integer`; the
   * builder refuses a declaration where it would not.
   */
  initial?: number;
  /**
   * For number picks: what each value in the range means, keyed by the value as a string.
   *
   * The numeric twin of a choice's `display`. The action's `display` callback is evaluated
   * once per value when the pick is built. Present only when the action declared a
   * `display`, and then only over an enumerable integer range, so every integer between
   * `min` and `max` has a key.
   */
  valueLabels?: Record<string, string>;
  /**
   * For text inputs: the regex the text must match, as its source and flags,
   * and the sentence a player is shown when it does not. Compile it as
   * `new RegExp(source, flags)`: without its flags a `u` or `i` pattern
   * refuses text the server accepts.
   */
  pattern?: { source: string; flags: string; message: string };
  /** For text inputs: minimum length */
  minLength?: number;
  /** For text inputs: maximum length */
  maxLength?: number;
  /** For text inputs: the most UTF-8 bytes the text may take when stored. Absent when unset. */
  maxBytes?: number;
  /**
   * For text picks: draw a resizable box instead of a single line.
   *
   * Presentation only, and absent unless the action asked for it. The value is
   * the same string and `minLength`/`maxLength`/`pattern` bind it the same way.
   */
  multiline?: boolean;
}

/** Action metadata for auto-UI generation. */
export interface ActionMetadata<TElement extends ValidElement = ValidElement> {
  name: string;
  prompt?: string;
  /** Help text shown to players on hover/tap. Display-only; never a predicate. */
  help?: string;
  /**
   * When true, the shell never plays this action for the player: a sole no-selection
   * action is not auto-executed, and one with selections is auto-started but no choice
   * is auto-filled. See `ActionBuilder.manual()`.
   */
  manual?: boolean;
  /**
   * This verb permanently ends something. Set via `ActionBuilder.destructive()`.
   *
   * The Action Panel paints it from the destructive token pair and adds a ring, a
   * marker glyph and a screen-reader label. Presentation only: it is not a
   * confirmation or a permission, and changes nothing about availability or
   * validation. A custom board should read it from this same record.
   */
  destructive?: boolean;
  /**
   * The Action Panel menu path this action's start button sits at, outermost
   * first; absent means the top level. Set via `ActionBuilder.group()`.
   * Arrangement only: it changes neither availability nor executability.
   */
  group?: readonly string[];
  /** Things the action is about without picking them, declared with `.about()`. */
  about?: readonly PickSubject[];
  /** Sort key within the action's menu level; absent sorts as `0`. */
  order?: number;
  /**
   * This action prices its own draft, so ask before submitting it. Set by a world
   * action's `.quote()`.
   *
   * The draft is quoted as it changes, including a number typed but not yet
   * submitted, through the controller's `fetchActionQuote`. Auto-execute is off:
   * the player sees the price and confirms. The quote lines are not carried here.
   */
  quote?: boolean;
  selections: PickMetadata<TElement>[];
}

/**
 * Response from the getPickChoices endpoint, used to fetch any pick's choices on demand.
 * Its `multiSelect`/`orderedList` bounds are the pick's bounds evaluated at request time.
 */
export interface PickChoicesResponse {
  success: boolean;
  error?: string;
  /** Programmatic error code for switch statements. See ErrorCode enum. */
  errorCode?: ErrorCode;
  /** For choice picks: formatted choices with display strings and board refs */
  choices?: ChoiceWithRefs[];
  /** For element/elements picks: valid elements the user can select */
  validElements?: ValidElement[];
  /** Multi-select configuration (evaluated at request time for function-based configs) */
  multiSelect?: MultiSelectBounds;
  /**
   * Ordered-list entry bounds, evaluated at request time like `multiSelect`'s, since a
   * bound that reads an earlier pick's value is known only once that value is bound.
   */
  orderedList?: OrderedListBounds;
  /** Whether the pick may be skipped, for the picks asked against: `optional` may be a function of them. */
  optional?: boolean | string;
  /**
   * Warnings from callbacks that threw (`boardRefs()`, `display()`, `boardRef()`); the
   * choice or element is still returned with a fallback and `success` stays true.
   * Absent, not an empty array, when there are none.
   */
  warnings?: WarningEntry[];
}
