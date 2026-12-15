// A world action is an ordinary ActionDefinition plus a `world` block, so table and world share one registry and enumeration.
import { Action } from "../engine/index.js";
import type {
  ActionContext,
  ActionDefinition,
  ExecuteResult,
  ChoiceBoardRefs,
  ElementRef,
  Game,
  GameElement,
  Player,
  PlayerOf,
  Selection,
} from "../engine/index.js";
import type { ChoiceValue, ConditionConfig, MultiSelectConfig, OrderedListConfig } from "../engine/action/types.js";
import type { TextPattern } from "../engine/action/text-rules.js";
import type { SubjectBinding, SubjectType } from "../engine/action/subject-type.js";
import { finishedActionMessage, type AddArg } from "../engine/action/action-builder.js";
import type { WorldBudgets } from "./budgets.js";
import type { ScheduleArm } from "./schedule-api.js";
import type { DeclaredSeatActivity, SeatActivity, WorldNarrationLine } from "./contract.js";
// Type only, so the cycle with engine.ts does not exist at runtime.
import type { WorldDeclarationFacilities } from "./engine.js";
import { PlayerFacingError } from "../engine/errors.js";
import { worldRefusal } from "./refusals.js";
import type { WorldNoticeBox, WorldNoticeRequest } from "./notices.js";

/**
 * What a world gives an action that a table cannot, on the `world` property of the ordinary action
 * context.
 */
export interface WorldFacilities {
  /**
   * When this is happening, according to the host.
   *
   * A player's action gets its stamped arrival instant and a scheduled event its own `due`, so a
   * world drained late computes exactly what a punctual one would. Use this rather than
   * `Date.now()`, which is the execution instant and diverges from arrival when the world is busy.
   */
  readonly now: number;
  /**
   * A scheduled event's timing, or null for a seat's action.
   *
   * `missedCount` is how many occurrences of a recurrence got no call of their
   * own and were folded into this one; this call is not one of them, so
   * integrate with `1 + timing.missedCount`.
   */
  readonly timing: { readonly due: number; readonly missedCount: number } | null;
  /**
   * Which seats hold an open connection right now, as stamped by the host. Derived at this instant
   * and never stored.
   */
  readonly presence: ReadonlySet<number>;
  /**
   * How long the seat this dispatch belongs to has been silent.
   *
   * The host's durable per-seat watermark. Write a deadline against `world.now -
   * world.activity.inactiveSince`; see `SeatActivity` for what counts as activity and why
   * `inactiveSince` rather than `at` is the field to subtract.
   *
   * Null when there is no seat, as on the world's own clock events. A handler that needs one should
   * refuse on null rather than default.
   */
  readonly activity: SeatActivity | null;
  /** The resident root of a partition this step's declaration named. */
  partition(name: string): GameElement;
  /**
   * Read-only work shared across one offer pass.
   *
   * Answers `compute(world.partition(name))`. On an offer, pick or quote read, every action's
   * `condition`, `disabled` and first-pick `choices`/`elements` in one pass get the answer the
   * first call computed for the same `name` and `key`, and the next pass computes afresh. Inside a
   * dispatch it computes on every call, because `execute` changes the live root in place. `name` is
   * refused unless this step declared it, as `partition()` is. `compute` should read only the root
   * it is handed: an answer that read another partition would reach an action that never declared
   * it.
   */
  passMemo<T>(name: string, key: string, compute: (root: GameElement) => T): T;
  /**
   * Say what just happened, and where.
   *
   * `scope` is either the reserved `"world"` (everybody in this world) or the name of a partition
   * this action declared, whose audience is the seats that can see it. Any other scope is refused
   * with `undeclared-partition`, loaded or not. Use this rather than `game.message()`: the message
   * log lives outside every partition, so nothing checkpoints it and nobody who was not connected
   * would see it.
   *
   * Who can see a scope is the engine's answer, not the game's.
   *
   * Refused outside a real dispatch, for the reason `schedule` is.
   *
   * `narration` is the log line, in the shape `GameHistory` takes; `payload` is read only by the
   * game's own UI. Omitted means no line in the log, which is the common case.
   */
  emit(scope: string, payload: unknown, narration?: WorldNarrationLine): void;
  /**
   * Leave a lasting notice for one seat, without loading its partition.
   *
   * Appends to the seat's notice box, which the host keeps beside the partitions. The game empties
   * it with `takeNotices` when that seat next does something the game chooses; the presence
   * `onArrive` hook is the usual place.
   *
   * `whenFull` is required. `"dropOldest"` evicts the oldest waiting notice and counts it in the
   * box's `dropped`; `"refuse"` refuses this whole command with `notice-box-full`, and needs the
   * box declared with `.noticeBox()` so the engine knows how full it is.
   *
   * A connected seat also receives the line at once, as an event on the reserved `"notice"` scope
   * addressed to that seat alone.
   *
   * Refused outside a real dispatch, for the reason `schedule` is.
   */
  notify(seat: number, notice: WorldNoticeRequest): void;
  /**
   * What is waiting in a seat's notice box, without taking it. Includes what this dispatch has
   * already sent to it. Refused for a box no `.noticeBox()` round declared.
   */
  notices(seat: number): WorldNoticeBox;
  /**
   * Take everything waiting in a seat's notice box, and empty it.
   *
   * The box empties in the same write as this command's checkpoint, so a command that is refused
   * takes nothing. Refused for a box no `.noticeBox()` round declared.
   */
  takeNotices(seat: number): WorldNoticeBox;
  /**
   * Ask the host to wake this world later.
   *
   * The request rides home on this action's result, and the host stamps the owner, enforces the cap
   * and inserts it. It throws when the request cannot be taken, so the whole action unwinds and the
   * world is left unchanged.
   *
   * Refused outside a real dispatch, such as on an offer, because a schedule escapes the tree and
   * cannot be rolled back with it.
   */
  schedule(request: ScheduleArm): void;
  /**
   * Ask the host to forget a timer this seat armed.
   *
   * The inverse of `schedule`, and a request in the same way. A pending event is addressed by
   * `(owner, key)` and the owner is stamped from the acting seat, so a seat cannot cancel another's
   * timer. An unkeyed event cannot be cancelled at all.
   *
   * Idempotent: cancelling a key nothing holds does nothing, so for a deadline a seat can beat,
   * whoever arrives first clears it and the other finds it cleared.
   *
   * Refused outside a real dispatch, for the reason `schedule` is.
   */
  cancel(key: string): void;
  /** Declare this season over. Refused outside a real dispatch, for the reason `schedule` is. */
  complete(): void;
  /**
   * Turn platform credits into this game's own currency.
   *
   * Not implemented: it refuses every time with `credit-conversion-unavailable`. It is declared so
   * a game that wants to sell its own currency calls the platform's boundary rather than building
   * payments itself. Credits are whole numbers and conversion is one-way: nothing converts game
   * currency back into credits.
   */
  convertCredits(request: CreditConversion): never;
  /**
   * Whether `convertCredits` can answer; read it before calling.
   *
   * The same value on the offer path and in a dispatch, so a `condition` on it hides a credit-only
   * action rather than offering a button that always refuses. Currently false. It comes from the
   * engine the bundle carries, so a world sees it change only once it is rebuilt.
   */
  readonly creditConversionAvailable: boolean;
}

/**
 * What a game asks for when converting credits.
 *
 * `credits` is a whole number of platform credits to spend. The amount of game currency is
 * deliberately absent: the platform sets the rate, not the game.
 */
export interface CreditConversion {
  /** Whole platform credits to spend. One-way: this buys game currency, and
   *  nothing converts game currency back. */
  readonly credits: number;
}

/**
 * The context every callback of a SEATED world action receives.
 *
 * `ActionContext` unchanged, plus the one property that says this is a world.
 */
export interface WorldActionContext<G extends Game = Game> extends ActionContext<G> {
  readonly world: WorldFacilities;
}

/**
 * The context a seatless action's `execute` receives.
 *
 * There is no `player`, since nobody is acting. The occurrence is on `world.timing`: the `due` this
 * call is for, and how many occurrences of the recurrence were folded into it. This call is not one
 * of them, so a handler that produces at a rate integrates with `1 + timing.missedCount`; its
 * declaration reads the same field.
 */
export interface WorldClockContext<G extends Game = Game> {
  readonly game: G;
  readonly args: Record<string, unknown>;
  readonly world: WorldClockFacilities;
}

/**
 * What the world's own clock can do that a seat cannot.
 *
 * Everything a seated action reaches, plus the watermark of a chair this phase named. A seated
 * action's facilities do not carry it.
 */
export interface WorldClockFacilities extends WorldFacilities {
  /**
   * The watermark for a chair this phase declared.
   *
   * Refused for a seat no `.about()` round asked about, as `partition()` is for an undeclared
   * partition.
   *
   * Branch on `tenancy` before anything irreversible: an empty chair's watermark was deleted with
   * the chair, so on the numbers alone it looks like a seat that has been quiet since recording
   * began.
   */
  activityOf(seat: number): DeclaredSeatActivity;
  /**
   * Finish this chair's vacancy, so the host may hand the seat on.
   *
   * The last step of a world-owned teardown, and the only way a chair comes back without its holder
   * sending anything. Only the verb this world declared as `world.vacateByClock` may call it; any
   * other action is refused.
   *
   * The chair must be one this phase declared with `.about()` and the host answered, as for
   * `activityOf`. The engine resolves the holder itself, so a bundle names only a seat.
   *
   * Idempotent against a retry: if the host already answers the chair as `empty`, this does
   * nothing.
   *
   * One chair per dispatch. Naming the same chair twice is the same release; naming a second,
   * different one is refused.
   */
  vacate(seat: number): void;
}

/**
 * How many of a thing a world's choice takes.
 *
 * A `multiSelect` always resolves to an array, never `undefined`, so the argument's type is known
 * from the call. For exactly one, write `{ min: 1, max: 1 }` and receive an array of one.
 */
export type WorldMultiSelect<G extends Game = Game> =
  | number
  | MultiSelectConfig
  | ((context: WorldActionContext<G>) => number | MultiSelectConfig);

/**
 * How many entries a world's ordered list takes.
 *
 * Like `WorldMultiSelect`, it always resolves to bounds, so the argument is always an array. The
 * bounds count entries, and the same identity may fill more than one of them, unlike `multiSelect`,
 * where a repeat is refused.
 */
export type WorldOrderedList<G extends Game = Game> =
  | number
  | OrderedListConfig
  | ((context: WorldActionContext<G>) => number | OrderedListConfig);

/**
 * Everything a world's `chooseFrom` takes apart from `multiSelect` and `orderedList`, which live in
 * the overloads because they decide whether the argument is a value or an array.
 *
 * `T` is one entry of `choices`, a value or `{ value, label }`; every callback receives
 * `ChoiceValue<T>`, the value the engine delivers, except `validate`, which judges the whole pick
 * and so receives `V`: the array, for a `multiSelect` or `orderedList`. `O` is the declared
 * `optional`.
 */
export interface WorldChoiceOptions<G extends Game, T, P = undefined, O = boolean | string, V = ChoiceValue<T>> {
  prompt?: WorldPrompt<G>;
  needs?: (context: WorldNeedsContext<G>) => readonly string[];
  choices: T[] | ((context: WorldActionContext<G>) => T[]);
  display?: (choice: ChoiceValue<T>) => string;
  /**
   * The Action Panel category a choice sits under; see the engine's `chooseFrom`. Not on a
   * `multiSelect` or `orderedList`.
   */
  group?: (choice: ChoiceValue<T>) => readonly string[];
  /**
   * The subject type a choice is a thing of; see the engine's `chooseFrom`. Not on a `multiSelect`
   * or `orderedList`.
   */
  subject?: SubjectBinding<ChoiceValue<T>, WorldActionContext<G>>;
  optional?: O | ((context: WorldActionContext<G>) => O);
  validate?: (
    value: V,
    args: Record<string, unknown>,
    context: WorldActionContext<G>,
  ) => boolean | string;
  boardRefs?: (choice: ChoiceValue<T>, context: WorldActionContext<G>) => ChoiceBoardRefs;
  /** Work every `disabled` call of one evaluation shares; see the engine's `chooseFrom`. */
  prepare?: (context: WorldActionContext<G>) => P;
  disabled?: (choice: ChoiceValue<T>, context: WorldActionContext<G>, prepared: P) => string | false;
  /**
   * The player-facing refusal for a submitted value that is no longer listed, such as when another
   * seat took the offer or a second tab acted first. `value` is what was submitted; see the
   * engine's `unavailable`. Without it the player reads a plain default.
   */
  unavailable?: (value: unknown, context: WorldActionContext<G>) => string;
  /**
   * The player-facing refusal for a list past this host's `maxCandidatesPerSelection` when the
   * panel asks for it, such as "Too many players match that name. Type more of it." A submitted
   * command is still checked against the whole list, so it may name any one valid choice. Without
   * it the panel reads the host's own sentence.
   */
  tooMany?: string;
}

/**
 * Everything both element selections take, apart from `validate` -- whose value
 * is a `T` on the singular form and a `T[]` on the plural -- and the plural's
 * `multiSelect`. The same split `WorldChoiceOptions` makes, for the same
 * reason: what differs is exactly what decides the argument's type.
 */
export interface WorldElementOptions<G extends Game, T extends GameElement, P = undefined, O = boolean | string> {
  prompt?: WorldPrompt<G>;
  needs?: (context: WorldNeedsContext<G>) => readonly string[];
  elements: T[] | ((context: WorldActionContext<G>) => T[]);
  optional?: O | ((context: WorldActionContext<G>) => O);
  display?: (element: T, context: WorldActionContext<G>, all: T[]) => string;
  boardRef?: (element: T, context: WorldActionContext<G>) => ElementRef;
  /** Work every `disabled` call of one evaluation shares; see the engine's `chooseFrom`. */
  prepare?: (context: WorldActionContext<G>) => P;
  disabled?: (element: T, context: WorldActionContext<G>, prepared: P) => string | false;
  /**
   * The player-facing refusal for a submitted value that is no longer listed, such as when another
   * seat took the offer or a second tab acted first. `value` is what was submitted; see the
   * engine's `unavailable`. Without it the player reads a plain default.
   */
  unavailable?: (value: unknown, context: WorldActionContext<G>) => string;
}

/** What a seated step's declaration may read: the seat, and whatever earlier
 *  rounds made resident. */
export interface WorldNeedsContext<G extends Game = Game> {
  readonly game: G;
  readonly player: PlayerOf<G>;
  readonly args: Record<string, unknown>;
  /**
   * What an earlier round made resident, by name.
   *
   * The same accessor `execute` and a bundle's `view(seat, world)` receive. Reaching the same root
   * through `game` instead walks the resident tree.
   *
   * Read-only, as `game` is: a declaration runs before the platform has decided what this command
   * may change, so a write here could not be checkpointed. It also carries `now`, the instant this
   * dispatch is happening at.
   */
  readonly world: WorldDeclarationFacilities;
}

/** What a seatless step's declaration may read. `seat` is null and there is no
 *  `player` to reach for. */
export interface WorldClockNeedsContext<G extends Game = Game> {
  readonly game: G;
  readonly seat: null;
  readonly args: Record<string, unknown>;
  /**
   * As `WorldNeedsContext.world`. A clock's `now` is the event's own `due`, and its `timing` is the
   * whole occurrence, so a catch-up can name one partition per folded occurrence: a handler may
   * write only what its declaration named.
   */
  readonly world: WorldDeclarationFacilities;
}

/**
 * One round of the walk, and the step it comes before.
 *
 * Discriminated by `kind`: a round names partitions, one chair's activity, or one seat's notice
 * box, and the engine runs them all in the order the author wrote them. Interleaving is the point:
 * an audit reads its cursor out of a partition, names the chair the cursor points at, then names
 * that seat's own partition.
 */
export type WorldNeedsRound = WorldPartitionsRound | WorldActivityRound | WorldNoticeBoxRound;

/**
 * Where a round is asked: before the selection at this index, or before `execute`. An action with
 * no selections has one numbered place, 0, which is what its offer reads; its `execute` place is
 * never walked by an offer.
 */
export type WorldRoundPosition = number | "execute";

/** A round that names partitions. */
export interface WorldPartitionsRound {
  readonly kind: "partitions";
  readonly before: WorldRoundPosition;
  readonly declare: WorldNeeds;
  /**
   * Named by `.reads()`: loaded but never saved, and a write to it refuses the command. A name some
   * writable round also gives stays writable.
   */
  readonly readOnly: boolean;
}

/**
 * A round that names one chair whose watermark this phase will read.
 *
 * Only on a seatless action; any other is refused at engine construction, so a player's command has
 * no way to read another seat's watermark.
 */
export interface WorldActivityRound {
  readonly kind: "activity";
  readonly before: WorldRoundPosition;
  /** The chair this round is about, or null for a phase that has nobody to ask
   *  about -- the last occurrence of a sweep that ran off the end of its
   *  roster. */
  readonly about: WorldSeatNeeds;
}

/**
 * A round that names one seat whose notice box this dispatch will read, take, or send a `refuse`
 * notice to.
 *
 * Allowed on a seated action and on the clock's. One seat per round, so the number of boxes a
 * dispatch reads is set by the action's own source.
 */
export interface WorldNoticeBoxRound {
  readonly kind: "notices";
  readonly before: WorldRoundPosition;
  /** The seat whose box this round names, or null for nobody. */
  readonly box: WorldNoticeSeatNeeds;
}

/** What every declaration reads once its author's typing is erased. */
interface ErasedNeedsContext {
  readonly game: Game;
  readonly args: Record<string, unknown>;
  readonly world: WorldDeclarationFacilities;
}

/** Either road's context: a seated step has a `player`, a seatless one has none. */
interface EitherRoadNeedsContext extends ErasedNeedsContext {
  readonly player: Player | null;
  readonly seat: number | null;
}

/** A notice-box declaration, with its author's typing erased. */
export type WorldNoticeSeatNeeds = (context: EitherRoadNeedsContext) => number | null;

/** A seatless step's activity declaration, with its author's typing erased. */
export type WorldSeatNeeds = (context: ErasedNeedsContext & { readonly seat: null }) => number | null;

/** A partition declaration, with its author's typing erased. */
export type WorldNeeds = (context: EitherRoadNeedsContext) => readonly string[];

/**
 * The one world-owned block on an `ActionDefinition`: the single optional slot a world adds to it,
 * typed in `boardsmith/world`.
 */
export interface WorldActionBlock {
  /**
   * Nobody acts this: it is the world's own clock.
   *
   * A scheduled event runs an action from the same registry a player's actions come from, so this
   * keeps such a handler off the panel. It is enforced both where a seat's offer is built and on
   * the submit path.
   */
  readonly seatless?: boolean;
  /**
   * The ordered walk, in the order the author wrote it.
   *
   * A round is one declaration: a function answered read-only, whose names are made resident before
   * the next thing happens. `before` says which selection this round must precede, or `"execute"`.
   *
   * The array is in source order and `before` never decreases, so the walk runs the rounds in
   * order, runs selection `i` once every round whose `before` is `i` has been hydrated, then the
   * `"execute"` rounds.
   *
   * Several rounds may share a `before`, which is the shape a chain needs: `.needs(a).needs(b)` on
   * an action with no selections is two rounds, `a` answered with nothing resident and `b` with
   * what `a` loaded.
   */
  readonly needs: readonly WorldNeedsRound[];
  /**
   * What the draft in front of the player will cost, answered by the game.
   *
   * One function of the args drafted so far, run on the read path under the same read-only
   * facilities and projection an offer runs under, and re-run every time the draft moves.
   *
   * Its args are partial: every selection is `undefined` until the player binds it, and an omitted
   * optional number reaches both this and `execute` as `undefined`.
   *
   * Declaring it takes the auto-commit away: an action that quotes is confirmed rather than
   * auto-committed. See `ActionMetadata.quote`.
   */
  readonly quote?: WorldQuote;
  /** Each pick's `tooMany` sentence, by selection name. */
  readonly tooMany?: Readonly<Record<string, string>>;
}

/**
 * A QUOTE, AS THE ENGINE HOLDS IT.
 *
 * The args are whatever the player has drafted, so every value is optional; the
 * answer is the lines to show them, or `null` for a draft there is nothing to
 * say about yet.
 */
export type WorldQuote = (
  args: Readonly<Record<string, unknown>>,
  context: ActionContext<Game>,
) => readonly string[] | null;

// Symbol.for, not a WeakMap: the game's bundle and the host load separate copies of this module and share only the game.
const FACILITIES_KEY = Symbol.for("boardsmith.world.facilities");

type FacilitiesHolder = { [FACILITIES_KEY]?: WorldClockFacilities };

export function bindWorldFacilities(game: Game, facilities: WorldClockFacilities | null): void {
  const holder = game as unknown as FacilitiesHolder;
  if (facilities === null) delete holder[FACILITIES_KEY];
  else holder[FACILITIES_KEY] = facilities;
}

// Refused here so a world action on a table game names the mistake instead of a TypeError inside library code.
function worldFacilitiesOf(game: Game): WorldClockFacilities {
  const facilities = (game as unknown as FacilitiesHolder)[FACILITIES_KEY];
  if (facilities === undefined) {
    throw worldRefusal(
      "not-in-a-world",
      "This action reached `ctx.world`, which only exists while a persistent world is running " +
        "it. An action built with `worldAction()` belongs to a game whose definition exports a " +
        "`world` block; registered on a table it has no partitions, no clock and no schedule to " +
        "reach for.",
    );
  }
  return facilities;
}

// Sound because the runtime always passes the game this chain was written for.
type AnyContext = ActionContext<Game>;

function withWorld<G extends Game>(context: AnyContext): WorldActionContext<G> {
  return {
    game: context.game as G,
    player: context.player as PlayerOf<G>,
    args: context.args,
    world: worldFacilitiesOf(context.game),
  };
}

type NoArgs = Record<never, never>;

/** A prompt as either half of the pair the core builder accepts, re-typed. */
type WorldPrompt<G extends Game> = string | ((context: WorldActionContext<G>) => string);

function forwardPrompt<G extends Game>(
  prompt: WorldPrompt<G> | undefined,
): string | ((context: AnyContext) => string) | undefined {
  if (typeof prompt !== "function") return prompt;
  return (context: AnyContext) => prompt(withWorld<G>(context));
}

// Shared by chooseElement and chooseElements so they cannot drift; multiSelect belongs only on chooseElements.
function forwardElementOptions<G extends Game, T extends GameElement, P, O>(
  options: WorldElementOptions<G, T, P, O>,
) {
  return {
    prompt: forwardPrompt<G>(options.prompt),
    elements:
      typeof options.elements === "function"
        ? (context: AnyContext) =>
            (options.elements as (c: WorldActionContext<G>) => T[])(withWorld<G>(context))
        : options.elements,
    optional: forwardOption<G, O>(options.optional),
    display: options.display
      ? (element: T, context: AnyContext, all: T[]) =>
          options.display!(element, withWorld<G>(context), all)
      : undefined,
    boardRef: options.boardRef
      ? (element: T, context: AnyContext) => options.boardRef!(element, withWorld<G>(context))
      : undefined,
    prepare: options.prepare
      ? (context: AnyContext) => options.prepare!(withWorld<G>(context))
      : undefined,
    disabled: options.disabled
      ? (element: T, context: AnyContext, prepared: P) =>
          options.disabled!(element, withWorld<G>(context), prepared)
      : undefined,
    unavailable: forwardUnavailable<G>(options.unavailable),
  };
}

// An offer hydrates only what its action needs, so a thing's name may not be resident (#1640).
function forwardSubject<G extends Game, V>(
  subject: SubjectBinding<V, WorldActionContext<G>> | undefined,
): SubjectBinding<V, AnyContext> | undefined {
  if (subject === undefined) return undefined;
  return { types: subject.types, describe: (value, context) => subject.describe(value, withWorld<G>(context), true) };
}

function forwardUnavailable<G extends Game>(
  unavailable: ((value: unknown, context: WorldActionContext<G>) => string) | undefined,
): ((value: unknown, context: AnyContext) => string) | undefined {
  if (unavailable === undefined) return undefined;
  return (value, context) => unavailable(value, withWorld<G>(context));
}

function forwardValidate<G extends Game, V>(
  validate: ((value: V, args: Record<string, unknown>, context: WorldActionContext<G>) => boolean | string) | undefined,
): ((value: V, args: Record<string, unknown>, context: AnyContext) => boolean | string) | undefined {
  if (validate === undefined) return undefined;
  return (value, args, context) => validate(value, args, withWorld<G>(context));
}

function forwardOption<G extends Game, C>(
  config: C | ((context: WorldActionContext<G>) => C) | undefined,
): C | ((context: AnyContext) => C) | undefined {
  if (typeof config !== "function") return config;
  const evaluate = config as (context: WorldActionContext<G>) => C;
  return (context: AnyContext) => evaluate(withWorld<G>(context));
}

/**
 * One world action, under construction.
 *
 * Every method forwards to the core `Action` builder with the callback's context re-typed, so an
 * author writes the engine's own builder with `ctx.world` in scope and `.needs()` added. It does
 * not expose the core builder's `from`/`filter`/`elementClass` element form, `dependsOn` or
 * `filterBy`: each makes an enumeration whose size depends on the resident tree rather than the
 * declaration. `assertWorldAction` refuses them on a definition built any other way.
 */
/*
 * The methods below are the AUTHORING SURFACE, and its callers are world
 * bundles in other repositories -- `~/BoardSmithGames`, a publisher's own
 * project, the template `boardsmith init --world` writes. The pinned fallow
 * (3.28.0) counts this repository's own calls and needs no `fallow-ignore`
 * marker on them; the markers an older fallow needed were removed in #545. If a
 * later fallow reports the builder as unused, that is the documented false
 * positive for this library's public API, not dead code.
 */
export class WorldAction<G extends Game = Game, A extends Record<string, unknown> = NoArgs> {
  private readonly definition: ActionDefinition;
  private roundsBeforeCondition = Infinity;
  private finished = false;

  private constructor(
    private readonly inner: Action<G, Record<string, unknown>>,
    private readonly seatless: boolean,
  ) {
    this.definition = inner.build();
    this.definition.world = seatless ? { needs: [], seatless: true } : { needs: [] };
  }

  /** Start a world action. `worldAction()` is the exported door. */
  static create<G2 extends Game>(name: string, seatless: boolean): WorldAction<G2, NoArgs> {
    return new WorldAction<G2, NoArgs>(
      Action.create<G2>(name) as Action<G2, Record<string, unknown>>,
      seatless,
    );
  }

  /**
   * What this step needs resident, evaluated before the step runs.
   *
   * Called before any selection it is round one, answered with nothing loaded. Called after the
   * last selection it is the execute round. With no selections, a call after `.condition()` is the
   * execute round, which an offer never walks, so declare what the condition, `disabled` and the
   * prompt read before it. A command missing a required pick is refused before any round runs, and
   * so is a re-asked pick missing a required pick before it, but a quote's walk runs on the draft,
   * where any pick may be absent. Between them, put the declaration on the selection it belongs to
   * (`needs:` in its options), so the order in the source is the order the engine walks.
   */
  needs(declare: (context: WorldNeedsContext<G>) => readonly string[]): this {
    // Called twice it is two rounds, and the second may read what the first loaded.
    this.declareAt("needs", this.definition.selections.length, declare as unknown as WorldNeeds, false);
    return this;
  }

  /**
   * What this step only looks at: a round like `.needs()`, at the same position, whose partitions
   * are loaded but never saved. A write to one refuses the command with `read-only-write` and keeps
   * nothing it changed. A partition another round names with `.needs()` stays writable.
   */
  reads(declare: (context: WorldNeedsContext<G>) => readonly string[]): this {
    this.declareAt("reads", this.definition.selections.length, declare as unknown as WorldNeeds, true);
    return this;
  }

  private refuseIfFinished(method: string): void {
    if (this.finished) throw worldRefusal("invalid-world-action", finishedActionMessage(this.definition.name, method));
  }

  /** Append one partitions round of the walk. */
  declareAt(method: string, before: number, declare: WorldNeeds, readOnly: boolean): void {
    this.refuseIfFinished(method);
    (this.definition.world!.needs as WorldNeedsRound[]).push({
      kind: "partitions",
      before,
      declare,
      readOnly,
    });
  }

  /**
   * Append one activity round of the walk. Reached through `worldClockAction`'s `.about()`;
   * `assertWorldAction` refuses the round on a seated definition.
   */
  askAbout(method: string, before: number, about: WorldSeatNeeds): void {
    this.refuseIfFinished(method);
    (this.definition.world!.needs as WorldNeedsRound[]).push({
      kind: "activity",
      before,
      about,
    });
  }

  /**
   * Name one seat whose notice box this action reads.
   *
   * A round of the same walk `.needs()` appends to, at the same position, answered by the host with
   * a point read of that seat's box, never its partition. Inside `execute`,
   * `ctx.world.notices(seat)` and `ctx.world.takeNotices(seat)` then answer for this seat, and a
   * `whenFull: "refuse"` notice to it can be refused at the line.
   *
   * One seat, or `null` for nobody: the number of boxes a dispatch reads is the number of
   * `.noticeBox()` calls in its source.
   *
   * ```ts
   * worldAction<G>('read')
   *   .needs(({ player }) => [`room:${player.seat}`])
   *   .noticeBox(({ player }) => player.seat)
   *   .execute((_args, { world, player }) => {
   *     const { entries, dropped } = world.takeNotices(player.seat);
   *     // ... move them into the seat's own state
   *   });
   * ```
   */
  noticeBox(declare: (context: WorldNeedsContext<G>) => number | null): this {
    this.askNoticeBox("noticeBox", this.definition.selections.length, declare as unknown as WorldNoticeSeatNeeds);
    return this;
  }

  /** Append one notice-box round of the walk. */
  askNoticeBox(method: string, before: number, box: WorldNoticeSeatNeeds): void {
    this.refuseIfFinished(method);
    (this.definition.world!.needs as WorldNeedsRound[]).push({ kind: "notices", before, box });
  }

  prompt(prompt: WorldPrompt<G>): this {
    this.refuseIfFinished("prompt");
    this.inner.prompt(forwardPrompt<G>(prompt)!);
    return this;
  }

  help(text: string): this {
    this.refuseIfFinished("help");
    this.inner.help(text);
    return this;
  }

  /** Offer this action only when the world says it is relevant here. */
  condition(config: Record<string, (context: WorldActionContext<G>) => boolean>): this {
    this.refuseIfFinished("condition");
    const forwarded: Record<string, (context: AnyContext) => boolean> = {};
    for (const [label, predicate] of Object.entries(config)) {
      forwarded[label] = (context: AnyContext) => predicate(withWorld<G>(context));
    }
    this.inner.condition(forwarded as ConditionConfig<G>);
    this.roundsBeforeCondition = this.definition.world!.needs.length;
    return this;
  }

  /** Offer it greyed out, with the reason why. */
  disabled(fn: (context: WorldActionContext<G>) => string | false): this {
    this.refuseIfFinished("disabled");
    this.inner.disabled((context) => fn(withWorld<G>(context as AnyContext)));
    return this;
  }

  // Only .execute() knows no selection follows, so only it can place the trailing rounds.
  private placeExecuteRounds(): void {
    const rounds = this.definition.world!.needs as WorldNeedsRound[];
    const selections = this.definition.selections.length;
    rounds.forEach((round, index) => {
      if (round.before !== selections) return;
      if (selections === 0 && index < this.roundsBeforeCondition) return;
      rounds[index] = { ...round, before: "execute" };
    });
  }

  /** The whole-action gate, checked at submit with every selection resolved. */
  validate(fn: (args: A, context: WorldActionContext<G>) => boolean | string): this {
    this.refuseIfFinished("validate");
    this.inner.validate(((args: Record<string, unknown>, context: AnyContext) =>
      fn(args as A, withWorld<G>(context))) as never);
    return this;
  }

  /**
   * What the draft will cost, before the player pays it.
   *
   * The lines the standard panel shows beside the pick it is asking for, and that a custom UI reads
   * off the same controller state, recomputed by this function every time the draft moves. One line
   * per fact: the price, and what the player gets for it.
   *
   * ```ts
   * worldAction<Empire>("boost")
   *   .needs(({ player }) => [empireOf(player.seat)])
   *   .enterNumber("weeks", { min: 0, integer: true, optional: "skip for one week" })
   *   .chooseFrom("resource", { choices: ["food", "storage"] })
   *   .quote(({ weeks, resource }, { game, world }) => {
   *     if (resource === undefined) return null;       // nothing to price yet
   *     const paid = weeks ?? 1;                        // omitted is the default
   *     return [`${paid * 5} Essentia`, `until ${ends(world.now, paid)}`];
   *   })
   *   .execute(({ weeks, resource }, ctx) => { ... });  // the same arithmetic
   * ```
   *
   * It is not a gate: it decides nothing, `validate` is still the rule, and the price may change
   * between the quote and the submit. It is not a write: it runs on the read path, so a quote that
   * assigns to the world is refused. It is not a receipt: `world.emit` covers what happened.
   *
   * An action that quotes is confirmed, never auto-committed: filling the last selection shows the
   * quote and waits.
   */
  quote(fn: (args: Partial<A>, context: WorldActionContext<G>) => readonly string[] | null): this {
    this.refuseIfFinished("quote");
    (this.definition.world as { quote?: WorldQuote }).quote = (args, context) =>
      fn(args as Partial<A>, withWorld<G>(context as AnyContext));
    return this;
  }

  /** The shell never starts or plays this action for the player; see `ActionBuilder.manual()`. */
  manual(): this {
    this.refuseIfFinished("manual");
    this.inner.manual();
    return this;
  }

  /**
   * This verb permanently ends something, so the Action Panel draws it apart: a different plate, an
   * inset ring, a marker glyph and a screen-reader label. Presentation only; it confirms nothing on
   * its own.
   */
  destructive(): this {
    this.refuseIfFinished("destructive");
    this.inner.destructive();
    return this;
  }

  /**
   * Put this action's start button inside a named Action Panel menu group, one label per level,
   * outermost first. Navigation only: opening a group sends no command and dirties no partition.
   */
  group(...path: string[]): this {
    this.refuseIfFinished("group");
    this.inner.group(...path);
    return this;
  }

  /** Place its button within its menu level; lower sorts earlier. */
  order(order: number): this {
    this.refuseIfFinished("order");
    this.inner.order(order);
    return this;
  }

  /**
   * A choice between values the game names.
   *
   * `choices` is a precomputed list, for the reason `elements` is: a world's
   * enumeration must be bounded by what the declaration named, and the
   * declaration is authored, finite and readable.
   */
  // Two overloads because multiSelect decides whether the argument is a value or an array.
  chooseFrom<K extends string, T, P = undefined, O extends boolean | string = false>(
    name: K,
    options: WorldChoiceOptions<G, T, P, O, ChoiceValue<T>[]> & {
      multiSelect: WorldMultiSelect<G>;
      orderedList?: never;
      group?: never;
    },
  ): WorldAction<G, AddArg<A, K, ChoiceValue<T>[], O>>;
  // `orderedList?: never` on the other overloads makes both a compile error, not a refusal at first submission (#249).
  chooseFrom<K extends string, T, P = undefined, O extends boolean | string = false>(
    name: K,
    options: WorldChoiceOptions<G, T, P, O, ChoiceValue<T>[]> & {
      orderedList: WorldOrderedList<G>;
      multiSelect?: never;
      group?: never;
    },
  ): WorldAction<G, AddArg<A, K, ChoiceValue<T>[], O>>;
  chooseFrom<K extends string, T, P = undefined, O extends boolean | string = false>(
    name: K,
    options: WorldChoiceOptions<G, T, P, O> & { multiSelect?: undefined; orderedList?: undefined },
  ): WorldAction<G, AddArg<A, K, ChoiceValue<T>, O>>;
  chooseFrom<K extends string, T, P = undefined, O extends boolean | string = false>(
    name: K,
    options: WorldChoiceOptions<G, T, P, O, ChoiceValue<T> | ChoiceValue<T>[]> & {
      multiSelect?: WorldMultiSelect<G>;
      orderedList?: WorldOrderedList<G>;
    },
  ): WorldAction<G, AddArg<A, K, ChoiceValue<T> | ChoiceValue<T>[], O>> {
    this.declareSelection("chooseFrom", options.needs);
    if (options.tooMany !== undefined) {
      const selection = `The "${this.definition.name}" action's "${name}" selection`;
      if (this.definition.selections.length === 0) {
        throw worldRefusal(
          "invalid-world-action",
          `${selection} is the first, so the player has nothing earlier to narrow it with and ` +
            "its tooMany sentence could only ever refuse the whole offer. Ask an earlier selection " +
            "the player can narrow it with, such as an enterText, or drop tooMany.",
        );
      }
      if (options.tooMany.trim() === "") {
        throw worldRefusal(
          "invalid-world-action",
          `${selection} has an empty tooMany, which would show the player a blank refusal. ` +
            "Say what to do instead, such as \"Too many players match that name. Type more of it.\"",
        );
      }
      const world = this.definition.world as { tooMany?: Record<string, string> };
      world.tooMany = { ...world.tooMany, [name]: options.tooMany };
    }
    this.inner.chooseFrom<K, T, P, O>(name, {
      multiSelect: forwardOption<G, number | MultiSelectConfig>(options.multiSelect),
      orderedList: forwardOption<G, number | OrderedListConfig>(options.orderedList),
      prompt: forwardPrompt<G>(options.prompt),
      choices:
        typeof options.choices === "function"
          ? (context) => (options.choices as (c: WorldActionContext<G>) => T[])(withWorld<G>(context))
          : options.choices,
      display: options.display,
      group: options.group,
      subject: forwardSubject<G, ChoiceValue<T>>(options.subject),
      optional: forwardOption<G, O>(options.optional),
      validate: forwardValidate(options.validate),
      boardRefs: options.boardRefs
        ? (choice, context) => options.boardRefs!(choice, withWorld<G>(context))
        : undefined,
      prepare: options.prepare
        ? (context) => options.prepare!(withWorld<G>(context))
        : undefined,
      disabled: options.disabled
        ? (choice, context, prepared) => options.disabled!(choice, withWorld<G>(context), prepared)
        : undefined,
      unavailable: forwardUnavailable<G>(options.unavailable),
    });
    return this as unknown as WorldAction<G, AddArg<A, K, ChoiceValue<T> | ChoiceValue<T>[], O>>;
  }

  /**
   * One element off the board, from a list this step's declaration named.
   *
   * A `Holding` is a `GameElement`, so the board bridge wires the click straight through with no
   * `boardRefs` mapping to write, and the wire carries only the candidates the declaration named.
   */
  chooseElement<K extends string, T extends GameElement, P = undefined, O extends boolean | string = false>(
    name: K,
    options: WorldElementOptions<G, T, P, O> & {
      validate?: (
        value: T,
        args: Record<string, unknown>,
        context: WorldActionContext<G>,
      ) => boolean | string;
      /** The Action Panel category an element sits under; see the engine's `chooseElement`. */
      group?: (element: T, context: WorldActionContext<G>) => readonly string[];
      /** The subject type an element is a thing of; see the engine's `chooseElement`. */
      subject?: SubjectBinding<T, WorldActionContext<G>>;
    },
  ): WorldAction<G, AddArg<A, K, T, O>> {
    this.declareSelection("chooseElement", options.needs);
    const group = options.group;
    this.inner.chooseElement<K, T, P, O>(name, {
      ...forwardElementOptions<G, T, P, O>(options),
      group: group ? (element, context) => group(element, withWorld<G>(context)) : undefined,
      subject: forwardSubject<G, T>(options.subject),
      validate: forwardValidate(options.validate),
    });
    return this as unknown as WorldAction<G, AddArg<A, K, T, O>>;
  }

  /**
   * A group of elements off the board, from a list this step's declaration named. The plural of
   * `chooseElement`.
   *
   * `elements:` is required, as on the singular form: a board search would find a set whose size
   * depends on what other players left resident. The candidates are authored; the count is
   * `multiSelect`.
   */
  chooseElements<K extends string, T extends GameElement, P = undefined, O extends boolean | string = false>(
    name: K,
    options: WorldElementOptions<G, T, P, O> & {
      multiSelect?: WorldMultiSelect<G>;
      validate?: (
        value: T[],
        args: Record<string, unknown>,
        context: WorldActionContext<G>,
      ) => boolean | string;
    },
  ): WorldAction<G, AddArg<A, K, T[], O>> {
    this.declareSelection("chooseElements", options.needs);
    this.inner.chooseElements<K, T, P, O>(name, {
      ...forwardElementOptions<G, T, P, O>(options),
      multiSelect: forwardOption<G, number | MultiSelectConfig>(options.multiSelect),
      validate: forwardValidate(options.validate),
    });
    return this as unknown as WorldAction<G, AddArg<A, K, T[], O>>;
  }

  /**
   * Free text, bounded by the engine's own `maxLength`, and by `maxBytes` when the text is sized
   * against a partition's byte budget. A world's text lives in a partition for months, and a
   * partition is refused on its bytes.
   *
   * `multiline:` asks for a resizable box rather than a single line. Presentation only, and
   * forwarded to the engine's `enterText`.
   */
  enterText<K extends string, O extends boolean | string = false>(
    name: K,
    options: {
      prompt?: WorldPrompt<G>;
      needs?: (context: WorldNeedsContext<G>) => readonly string[];
      minLength?: number;
      maxLength?: number;
      maxBytes?: number;
      multiline?: boolean;
      pattern?: TextPattern;
      /** The text names a thing of this type that no list may show; see the engine's `enterText`. */
      subject?: SubjectType<string, WorldActionContext<G>>;
      optional?: O;
      validate?: (
        value: string,
        args: Record<string, unknown>,
        context: WorldActionContext<G>,
      ) => boolean | string;
    } = {},
  ): WorldAction<G, AddArg<A, K, string, O>> {
    this.declareSelection("enterText", options.needs);
    this.inner.enterText<K, O, WorldActionContext<G>>(name, {
      prompt: forwardPrompt<G>(options.prompt),
      minLength: options.minLength,
      maxLength: options.maxLength,
      maxBytes: options.maxBytes,
      multiline: options.multiline,
      pattern: options.pattern,
      subject: options.subject,
      optional: options.optional,
      validate: forwardValidate(options.validate),
    });
    return this as unknown as WorldAction<G, AddArg<A, K, string, O>>;
  }

  /**
   * A number, bounded where the game knows the bound.
   *
   * `initial:` is the value the field opens on and `display:` says what the value the player is on
   * means. Both are forwarded to the engine's own `enterNumber`, which checks them and builds the
   * labels.
   */
  enterNumber<K extends string, O extends boolean | string = false>(
    name: K,
    options: {
      prompt?: WorldPrompt<G>;
      needs?: (context: WorldNeedsContext<G>) => readonly string[];
      min?: number;
      max?: number;
      integer?: boolean;
      initial?: number;
      display?: (value: number) => string;
      optional?: O;
      validate?: (
        value: number,
        args: Record<string, unknown>,
        context: WorldActionContext<G>,
      ) => boolean | string;
    } = {},
  ): WorldAction<G, AddArg<A, K, number, O>> {
    this.declareSelection("enterNumber", options.needs);
    this.inner.enterNumber<K, O>(name, {
      prompt: forwardPrompt<G>(options.prompt),
      min: options.min,
      max: options.max,
      integer: options.integer,
      initial: options.initial,
      display: options.display,
      optional: options.optional,
      validate: forwardValidate(options.validate),
    });
    return this as unknown as WorldAction<G, AddArg<A, K, number, O>>;
  }

  private declareSelection(
    method: string,
    declare: ((context: WorldNeedsContext<G>) => readonly string[]) | undefined,
  ): void {
    this.refuseIfFinished(method);
    if (declare === undefined) return;
    // Called before the push, so selections.length is this selection's own index.
    this.declareAt(method, this.definition.selections.length, declare as unknown as WorldNeeds, false);
  }

  /**
   * What this action does, and the end of the chain.
   *
   * A SEATLESS action's execute receives no `player`, because there is nobody
   * acting; a seated one receives the ordinary action context with `ctx.world`
   * added.
   */
  execute(
    fn: (args: A, context: WorldActionContext<G>) => ExecuteResult | void,
  ): ActionDefinition {
    this.refuseIfFinished("execute");
    this.placeExecuteRounds();
    this.finished = true;
    const handler = fn as unknown as (
      args: A,
      context: WorldActionContext<G> | WorldClockContext<G>,
    ) => ExecuteResult | void;
    return this.inner.execute(((args: Record<string, unknown>, context: AnyContext) =>
      handler(
        args as A,
        this.seatless
          ? {
              game: context.game as G,
              args: context.args,
              world: worldFacilitiesOf(context.game),
            }
          : withWorld<G>(context),
      )) as never);
  }
}

/**
 * A seatless world action: the clock's own, and no player may issue it.
 *
 * Two rules, both refused at engine construction rather than when a scheduled event comes due:
 *
 *   It declares no selections, since there is nobody to ask. Take arguments from the schedule row.
 *   Its declaration reads `args` and `seat: null`, and there is no `player`.
 */
export class WorldClockAction<G extends Game = Game> {
  private readonly action: WorldAction<G, NoArgs>;

  constructor(name: string) {
    this.action = WorldAction.create<G>(name, true);
  }

  prompt(prompt: string): this {
    this.action.prompt(prompt);
    return this;
  }

  needs(declare: (context: WorldClockNeedsContext<G>) => readonly string[]): this {
    // A seatless action has no selections, so every round comes before execute.
    this.action.declareAt("needs", 0, declare as unknown as WorldNeeds, false);
    return this;
  }

  /** As `WorldAction.reads()`: a round whose partitions are loaded but never saved. */
  reads(declare: (context: WorldClockNeedsContext<G>) => readonly string[]): this {
    this.action.declareAt("reads", 0, declare as unknown as WorldNeeds, true);
    return this;
  }

  /**
   * Say which chair this phase is about.
   *
   * One round of the same walk `.needs()` appends to, in the same order, answered by the host as a
   * point read: `ctx.world.activityOf(seat)` inside `execute` then reads that chair's watermark and
   * refuses any other.
   *
   * One seat, or `null` for a phase with nobody to ask about. It is not a list: the number of
   * chairs a dispatch reads is the number of `.about()` calls in this action's source.
   *
   * A later round may name a chair an earlier one could not. Put `.needs()` first and whatever
   * decides who this occurrence is about is resident by the time this runs.
   */
  about(declare: (context: WorldClockNeedsContext<G>) => number | null): this {
    this.action.askAbout("about", 0, declare as unknown as WorldSeatNeeds);
    return this;
  }

  /**
   * Name one seat whose notice box this phase reads.
   *
   * `WorldAction.noticeBox` on the clock's road, where it is usually written: the presence
   * `onArrive` hook names the arriving seat and moves what was waiting for it into its own state.
   *
   * ```ts
   * worldClockAction<G>('arrive')
   *   .needs(({ args }) => [`room:${Number(args.seat)}`])
   *   .noticeBox(({ args }) => Number(args.seat))
   *   .execute((args, { world }) => { world.takeNotices(Number(args.seat)); ... });
   * ```
   */
  noticeBox(declare: (context: WorldClockNeedsContext<G>) => number | null): this {
    this.action.askNoticeBox("noticeBox", 0, declare as unknown as WorldNoticeSeatNeeds);
    return this;
  }

  execute(
    fn: (args: Record<string, unknown>, context: WorldClockContext<G>) => ExecuteResult | void,
  ): ActionDefinition {
    return this.action.execute(
      fn as unknown as (args: NoArgs, context: WorldActionContext<G>) => ExecuteResult | void,
    );
  }
}

function numberedPositions(definition: ActionDefinition): readonly number[] {
  return [...Array(Math.max(1, definition.selections.length)).keys()];
}

// A `through` of selections.length includes execute, so quotes and commands walk it and offers do not.
export function positionsThrough(definition: ActionDefinition, through: number): readonly WorldRoundPosition[] {
  const numbered = numberedPositions(definition).filter((position) => position <= through);
  return through >= definition.selections.length ? [...numbered, "execute"] : numbered;
}

/**
 * Start a world action a seat may take.
 *
 * ```ts
 * worldAction<MudGame>('move')
 *   .needs(({ player }) => [WANDERERS_PARTITION])
 *   .chooseElement('to', {
 *     needs: ({ game, player }) => exitsOf(roomOf(game, player)).map(roomPartition),
 *     elements: ({ game, player }) => exitsOf(roomOf(game, player)),
 *   })
 *   .execute(({ to }, ctx) => { ... });
 * ```
 */
export function worldAction<G extends Game = Game>(name: string): WorldAction<G, Record<never, never>> {
  return WorldAction.create<G>(name, false);
}

/**
 * Start the world's own clock action: no seat, no selections, reachable only
 * by a scheduled event naming it.
 */
export function worldClockAction<G extends Game = Game>(name: string): WorldClockAction<G> {
  return new WorldClockAction<G>(name);
}

/**
 * Refuse a world action that cannot be offered, or cannot be bounded.
 *
 * Checked at engine construction, before the world is built, so a bundle whose declaration is wrong
 * is refused once rather than on whichever player first asked what they could do. Most of the rules
 * keep an offer's cost bounded by the declaration rather than by the resident tree, whose size
 * depends on what every other player recently touched.
 */
export function assertWorldAction(definition: ActionDefinition): void {
  const block = definition.world;
  if (block === undefined) {
    throw worldRefusal(
      "invalid-world-action",
      `The "${definition.name}" action is registered as one of this world's verbs but was not ` +
        "built with `worldAction()`. A world action declares which partitions each of its steps " +
        "needs resident; one built with `Action.create()` declares nothing, so the world would " +
        "have to load everything before offering it. Import `worldAction` from `boardsmith/world`.",
    );
  }

  if (block.seatless === true && definition.selections.length > 0) {
    throw worldRefusal(
      "invalid-world-action",
      `The "${definition.name}" action is the world's own clock and declares ` +
        `${definition.selections.length} selection(s). A selection is a question and there is ` +
        "nobody to ask: a clock action runs when the event scheduled for it comes due, whether " +
        "or not anybody is here. Take its arguments from the schedule row instead.",
    );
  }

  // ActionDefinition is structural, so a bundle can put a quote on a seatless block by hand; nobody would hold it (#248).
  if (block.quote !== undefined && block.seatless === true) {
    throw worldRefusal(
      "invalid-world-action",
      `The "${definition.name}" action quotes a draft and is the world's own clock. A quote is ` +
        "what a player is told before they commit, and a scheduled event has nobody to tell: it " +
        "runs when its event comes due, whether or not anybody is here. Put the quote on the " +
        "seated action a player actually presses.",
    );
  }

  for (const round of block.needs) {
    // A seated command that reads another seat's watermark would let a client ask about somebody else (ShufflewickPub #423).
    if (round.kind === "activity" && block.seatless !== true) {
      throw worldRefusal(
        "invalid-world-action",
        `The "${definition.name}" action declares which seat it is about, and it is not the ` +
          "world's own clock. A chair's activity watermark is the host's answer about a person, " +
          "and only a seatless action may ask for one: a seat's verb asking about another seat " +
          "is a player asking the platform how idle somebody else is. Build the phase with " +
          "`worldClockAction()` and let a scheduled event run it.",
      );
    }
    if (round.before === "execute" || numberedPositions(definition).includes(round.before)) continue;
    throw worldRefusal(
      "invalid-world-action",
      `The "${definition.name}" action declares what it needs before a step it does not have. ` +
        `It has ${definition.selections.length} selection(s), so a round comes before one of ` +
        `them (0 when it has none) or before "execute".`,
    );
  }

  for (const selection of definition.selections) {
    assertWorldSelection(definition.name, selection);
  }
}

type WorldSelectionShape = Selection & {
  from?: unknown;
  filter?: unknown;
  elementClass?: unknown;
  elements?: unknown;
  dependsOn?: unknown;
  filterBy?: unknown;
};

function assertWorldSelection(action: string, selection: Selection): void {
  assertNamedCandidates(action, selection as WorldSelectionShape);
  assertIndependentSelection(action, selection as WorldSelectionShape);
}

function assertNamedCandidates(action: string, shape: WorldSelectionShape): void {
  const selection = shape;
  // Walking the resident tree costs what other players recently touched: slow and nondeterministic (260 KB per view at 500 seats).
  if (selection.type === "element" || selection.type === "elements") {
    if (shape.from !== undefined || shape.filter !== undefined || shape.elementClass !== undefined) {
      throw worldRefusal(
        "invalid-world-action",
        `The "${action}" action's "${selection.name}" selection searches the board with ` +
          "`from`/`filter`/`elementClass`. A world holds only the partitions its declaration " +
          "named, and everything ELSE that anybody happened to leave resident, so a search finds " +
          "a set whose size is a fact about other players. Name your candidates: give the " +
          "selection an `elements:` list computed from what this step's `needs` declared.",
      );
    }
    if (shape.elements === undefined) {
      throw worldRefusal(
        "invalid-world-action",
        `The "${action}" action's "${selection.name}" selection names no candidates. A world ` +
          "action's element selection must supply `elements:`, because the alternative is a " +
          "search of the resident tree.",
      );
    }
  }

}

function assertIndependentSelection(action: string, shape: WorldSelectionShape): void {
  const selection = shape;
  // dependsOn computes candidates per value of another pick, which in a world is a declaration and hydration per candidate.
  if (shape.dependsOn !== undefined || shape.filterBy !== undefined) {
    throw worldRefusal(
      "invalid-world-action",
      `The "${action}" action's "${selection.name}" selection depends on another selection. A ` +
        "world offers a seat every selection's candidates at once, so a dependent selection " +
        "would have to be enumerated once per value of the one it depends on -- a hydration per " +
        "candidate. Split it into one action per shape, each with its own declaration.",
    );
  }
}

// Checked at enumeration: a 500-seat roster is one honest declaration yet yields 500 candidates.
export function assertCandidateBudget(
  action: string,
  selection: string,
  count: number,
  budgets: WorldBudgets,
  tooMany: string | undefined,
): void {
  if (count <= budgets.maxCandidatesPerSelection) return;
  if (tooMany !== undefined) throw new PlayerFacingError(tooMany);
  throw worldRefusal(
    "invalid-world-action",
    `The "${action}" action's "${selection}" selection offers ${count} candidates, and this ` +
      `host allows ${budgets.maxCandidatesPerSelection} per selection. Every candidate is ` +
      "evaluated on the READ path, so an unbounded selection is paid by every watcher rather " +
      "than by whoever acted. Narrow it with an earlier selection -- offer the exits of the " +
      "room the player is in, not the rooms of the world.",
  );
}
