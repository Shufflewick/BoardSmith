import type { Schema, StateOf, Views, ViewsOf, WorldViewsOf } from './schema.js';
import { telling, type Effects, type EventTypes, type Told } from './events.js';
import { ending, type TableEnd, type WorldEnd } from './ending.js';
import { revealed } from './reveal.js';
import { applyChanges, createState, edit, type Change, type DeepReadonly, type Draft, type Json, type SetupTools, type State, type Tools, isEnded, isSeat, seatRefusal, type WorldState } from './state.js';
import { checkOptions, checkSeatOptions, chooseOptions, chooseSeatOptions, type GameOptions, type OptionValues, type SeatOptions, type SeatOptionValues, type SeatPicks } from './options.js';
import { checkDrawn } from './drawn.js';
import { pure } from './pure.js';
import { checkWorld } from './partitions.js';
import { carriedIn, carriedOut, checkCarry, CarryRefused, type Carried, type CarriedTools, type Carry } from './carry.js';
import { checkReferral, type Referral, type Referring } from './referral.js';
import { clocked, joined, WakeRefused, type AfterClockOf, type AnyClock, type ClockOf, type Presence, type PresenceChange, type Wakes, type Wake, type WakeOptions, type WakeTypes } from './clock.js';

declare const MOVE: unique symbol;
declare const PICKS: unique symbol;

/** What `when` and each pick stage read: the state, the seat asking, and how many seats the game has. */
export interface MoveContext<T> {
  readonly state: DeepReadonly<T>;
  readonly seat: number;
  readonly seats: number;
}

export interface PickContext<T, P> extends MoveContext<T> {
  /** The picks made so far, in stage order. */
  readonly picks: P;
}

export interface ApplyContext<T, P, E = never> extends Tools, Effects<E> {
  readonly draft: Draft<T>;
  readonly seat: number;
  readonly picks: P;
}

/** A move, made only by `rulesFor(schema).move`, with the picks it takes. */
export interface Move<T, P = unknown> {
  readonly [MOVE]: T;
  readonly [PICKS]?: P;
}

/** A game's moves by name. */
export type Moves<T> = Readonly<Record<string, Move<T>>>;

/** A move either may stop undo with a reason, or is passed over by undo; never both. */
type UndoOption<T> =
  | {
      /** Why the rules forbid taking this move back, when they do: told to a seat that tries. A function is asked in the position before the move, and returns undefined when the move may be taken back. */
      readonly irreversible?: string | ((context: MoveContext<T>) => string | undefined);
      readonly skipsUndo?: never;
    }
  | {
      /** Undo passes over it: it is never taken back, and the seat may still take back its earlier moves unless the move depends on them. */
      readonly skipsUndo: true;
      readonly irreversible?: never;
    };

export type MoveOptions<T, Phase> = MoveBase<T, Phase> & UndoOption<T>;

interface MoveBase<T, Phase> {
  /** The move's name in the action panel. */
  readonly label: string;
  readonly prompt?: string;
  /** The menu group the action panel lists it under. */
  readonly group?: string;
  /** Where it sorts among a seat's moves, lowest first. */
  readonly order?: number;
  /** The phase it belongs to; a move with none belongs to every phase. */
  readonly phase?: Phase;
  /** The seat or seats that may make it. Several seats make it a simultaneous choice: each seat makes its own. */
  readonly who: (state: DeepReadonly<T>, seats: number) => number | readonly number[];
  /** Whether the seat may make it now: true, or the reason it may not, shown on the greyed-out move. */
  readonly when?: (context: MoveContext<T>) => true | string;
  /** No seat is waited on for it: a host asks a bot to move only for a seat with an open move that is not optional. */
  readonly optional?: true;
}

type Picked<P, K extends string, V> = { readonly [Key in keyof P | K]: Key extends K ? V : P[Key & keyof P] };

// The message is written inline, not as a named type, so the compiler prints it rather than a name.
type Stage<V, Built> = [V] extends [never] ? { 'This pick stage can never offer an option: its options are an empty list. Return the items to pick from, with their type (for example `[] as string[]`).': never } : Built;

/** A move being declared: its picks in order, then what it does. `Lent` is what apply is also given: a table's `end`, or a world's `end` and its clock. */
export interface MoveBuilder<T, P, E = never, Lent = TableEnd> {
  /** Pick one of the options. In place of the prompt, give `{ prompt, zone, when }`: `zone` names the zone whose pieces or cells the options are, so they read as names and light up on the table, and `when` returns true, or the reason an option may not be picked now, shown on the greyed-out option. */
  choose<K extends string, V extends Json>(name: K, options: (context: PickContext<T, P>) => readonly V[], prompt?: string | ChooseRule<T, P, NoInfer<V>>): Stage<V, MoveBuilder<T, Picked<P, K, V>, E, Lent>>;
  /** Pick from `min` to `max` different options. In place of the prompt, give `{ prompt, zone }` when they are the pieces or cells of a zone. */
  chooseMany<K extends string, V extends Json>(
    name: K,
    options: (context: PickContext<T, P>) => { readonly from: readonly V[]; readonly min: number; readonly max: number },
    prompt?: string | PickWording<T>,
  ): Stage<V, MoveBuilder<T, Picked<P, K, readonly V[]>, E, Lent>>;
  /** Pick a whole number from `min` to `max`, starting at `initial` when the range gives one. */
  number<K extends string>(name: K, range: (context: PickContext<T, P>) => { readonly min: number; readonly max: number; readonly initial?: number }, prompt?: string): MoveBuilder<T, Picked<P, K, number>, E, Lent>;
  /** Write text from `minLength` to `maxLength` characters long. */
  text<K extends string>(name: K, limits: (context: PickContext<T, P>) => { readonly minLength: number; readonly maxLength: number }, prompt?: string): MoveBuilder<T, Picked<P, K, string>, E, Lent>;
  /** In a world: the partitions this move goes on to reach, loaded together instead of one run of the move at a time. A table holds every partition, so there it does nothing. */
  hint(loads: (context: PickContext<T, P>) => Loads<T>): MoveBuilder<T, P, E, Lent>;
  /** A rule on the whole move, once every pick is made: true, or the reason the picks together are refused. */
  check(rule: (context: PickContext<T, P>) => true | string): MoveBuilder<T, P, E, Lent>;
  /** Why the rules forbid taking the move back, when they do, where that depends on its picks: asked in the position before the move, and returns undefined when the move may be taken back. A move gives this, `irreversible` or `skipsUndo`, never two. */
  irreversible(rule: (context: PickContext<T, P>) => string | undefined): MoveBuilder<T, P, E, Lent>;
  /** What the move does. Nothing changes until it is submitted. It is given `end`, which a table game calls with who won and a world with nothing; in a world with wake moves it is also given the time and the clock. */
  apply(effect: (context: ApplyContext<T, P, E> & Lent) => void): Move<T, P>;
}

/** Partitions of a world to load together: a part of the state by name, or the keys of a part kept as one partition per key or per seat. */
export type Loads<T> = { readonly [K in keyof T]?: true | readonly (string | number)[] };

interface Hint {
  // How many pick stages come before it.
  readonly at: number;
  readonly loads: (context: AnyContext) => Loads<unknown>;
}

/** A pick's prompt, and the zone or zones its options are in: ids of their pieces, or names of a grid's cells. */
interface PickWording<T> {
  readonly prompt?: string;
  readonly zone?: (keyof T & string) | readonly (keyof T & string)[];
}

/** A choose's wording, and whether each option may be picked now: true, or the reason it may not, shown on the greyed-out option. */
interface ChooseRule<T, P, V> extends PickWording<T> {
  readonly when?: (context: PickContext<T, P> & { readonly option: V }) => true | string;
}

/** An option listed but not to be picked now: why, and its place in the list the rules gave. */
interface Unavailable {
  readonly option: Json;
  readonly at: number;
  readonly reason: string;
}

type StageSpec =
  | { readonly kind: 'choose'; readonly options: readonly Json[]; readonly unavailable?: readonly Unavailable[] }
  | { readonly kind: 'chooseMany'; readonly from: readonly Json[]; readonly min: number; readonly max: number }
  | { readonly kind: 'number'; readonly min: number; readonly max: number; readonly initial?: number }
  | { readonly kind: 'text'; readonly minLength: number; readonly maxLength: number };

/** The next pick a move needs, and what may be picked. */
export type PickOffer = { readonly name: string; readonly prompt?: string } & StageSpec;

type AnyContext = PickContext<unknown, Record<string, unknown>>;

interface StageDefinition {
  readonly name: string;
  readonly kind: StageSpec['kind'];
  readonly prompt?: string;
  readonly zone?: string | readonly string[];
  readonly spec: (context: AnyContext) => object;
  readonly when?: ChooseRule<unknown, Record<string, unknown>, Json>['when'];
}

interface MoveDefinition {
  readonly options: MoveOptions<unknown, unknown>;
  readonly stages: readonly StageDefinition[];
  readonly checks: readonly ((context: AnyContext) => true | string)[];
  readonly hints: readonly Hint[];
  readonly effect: (context: ApplyContext<unknown, Record<string, unknown>, unknown> & TableEnd & WorldEnd) => void;
  readonly irreversible?: (context: AnyContext) => string | undefined;
  readonly reaction?: ReactionOptions<unknown>;
}

type Shape = Omit<MoveDefinition, 'effect'>;

function builder(shape: Shape): MoveBuilder<unknown, Record<string, unknown>> {
  const { options, stages, checks, hints } = shape;
  const stage = (kind: StageSpec['kind']) => (name: string, spec: StageDefinition['spec'], given?: string | ChooseRule<unknown, Record<string, unknown>, Json>) => {
    if (stages.some((known) => known.name === name)) throw new Error(`Move "${options.label}" has two picks named ${name}. Give each pick its own name.`);
    const { prompt, when, zone } = typeof given === 'object' ? given : { prompt: given };
    return builder({ ...shape, stages: [...stages, { name, kind, spec, ...(prompt === undefined ? {} : { prompt }), ...(when === undefined ? {} : { when }), ...(zone === undefined ? {} : { zone }) }] });
  };
  const irreversible = (rule: (context: AnyContext) => string | undefined) => {
    if (shape.irreversible !== undefined) throw new Error(`Move "${options.label}" gives .irreversible(...) twice. Give it once.`);
    const given = (['irreversible', 'skipsUndo'] as const).find((option) => options[option] !== undefined);
    if (given !== undefined) throw new Error(`Move "${options.label}" gives ${given} and .irreversible(...). Give one of them.`);
    return builder({ ...shape, irreversible: rule });
  };
  return {
    choose: stage('choose'),
    chooseMany: stage('chooseMany'),
    number: stage('number'),
    text: stage('text'),
    hint: (loads) => builder({ ...shape, hints: [...hints, { at: stages.length, loads: loads as Hint['loads'] }] }),
    check: (rule) => builder({ ...shape, checks: [...checks, rule as MoveDefinition['checks'][number]] }),
    irreversible,
    apply: (effect) => ({ ...shape, effect }) as unknown as Move<unknown>,
  } as MoveBuilder<unknown, Record<string, unknown>>;
}

/** Something the table waits on before anything else goes on: seats asked to react, out of turn. */
export interface ReactionOptions<T> {
  /** What the table waits on, as each paused move's reason reads it: "Waiting on <label>." */
  readonly label: string;
  /** The seat or seats asked now; none (null or empty) while nothing waits on this reaction. */
  readonly asks: (state: DeepReadonly<T>, seats: number) => number | readonly number[] | null;
}

/** A reaction being declared: its moves, made only by the seats it asks. */
export interface Reaction<T, E, Lent = TableEnd> {
  /** Declare one of the answers to this reaction. The seats it asks make it, in any phase. */
  move(options: Omit<MoveBase<T, never>, 'who' | 'phase' | 'optional'> & UndoOption<T>): MoveBuilder<T, {}, E, Lent>;
}

/** What a work's apply is handed: the draft, the result the platform worked out, and the engine's tools. */
export interface WorkContext<T, R, E = never> extends Tools, Effects<E>, TableEnd {
  readonly draft: Draft<T>;
  readonly result: R;
}

/** One bounded unit of work: the progress so far, or the result once it is done. */
export type Advanced<R, G> = { readonly progress: G } | { readonly result: R };

export interface WorkOptions<T, I, R, G, E> {
  /** What the table waits on while the platform works, as each paused move's reason reads it: "Waiting on <label>." */
  readonly label: string;
  /** The input the work starts from while the game waits on it, or null. The host reads it, so it is never sent to a seat. */
  readonly input: (state: DeepReadonly<T>) => I | null;
  /**
   * One bounded unit of the work, from the input alone: from the progress so far (undefined at first),
   * `{ progress }` to go on or `{ result }` when it is done. One object type, not a union, so the result's type is inferred from it.
   */
  readonly advance: (input: I, progress: G | undefined) => { readonly progress?: G; readonly result?: R };
  /** Apply the result, as a move only the platform makes. */
  readonly apply: (context: WorkContext<T, NoInfer<R>, E>) => void;
}

declare const WORK: unique symbol;

/** Work the game hands the platform, made only by `rulesFor(schema).work`. */
export interface Work<T> {
  readonly [WORK]: T;
}

/** The time limit a game is under now: when `seconds` run out the platform makes `idle` for each seat still holding it. A new `window` or `idle` starts the clock again. */
export interface Timer<Idle extends string = string> {
  readonly window: string | number;
  readonly seconds: number;
  readonly idle: Idle;
}

/** The moves that take no picks, which the platform can make for a seat. */
export type IdleMove<M> = { [K in keyof M]: M[K] extends Move<infer _T, infer P> ? ({} extends P ? K : never) : never }[keyof M] & string;

type PhaseKey<T> = { [K in keyof T]-?: T[K] extends string ? K : never }[keyof T] & string;

/** How many seats a game is played with, from `min` to `max`. */
export interface Players {
  readonly min: number;
  readonly max: number;
}

export interface GameRules<T, W extends Views = Views, Shared = unknown, Mine = unknown, E = unknown, M extends Moves<T> = Moves<T>> {
  readonly schema: Schema<T, W>;
  /** Set on a persistent world, declared with `rules.world`, whose host keeps each top-level field as its own partitions. */
  readonly world?: true;
  /** The state field that holds the phase, when the game has phases. */
  readonly phase?: string;
  /** The game's name, as players see it. */
  readonly name: string;
  readonly players: Players;
  readonly options: GameOptions;
  /** The choices each seat makes for itself before the game starts, such as a faction. */
  readonly seatOptions: SeatOptions;
  readonly setup: (tools: SetupTools & { readonly options: Readonly<Record<string, Json>>; readonly seatOptions: SeatPicks; readonly carried?: Carried<unknown, unknown> | null }) => DeepReadonly<T>;
  /** Named start positions a table game may be dealt from in place of its setup, such as a late position to test in `boardsmith dev`. */
  readonly scenarios?: Readonly<Record<string, GameRules<T>['setup']>>;
  /** What a table game carries from one sitting of a campaign to the next, read by setup and produced once the game ends. */
  readonly carry?: Carry<T, unknown, unknown>;
  /** Runs after setup and after every move, for the steps nobody chooses: dealing, passing the turn, starting a round, ending the game. It does not run once the game has ended. */
  readonly after?: (draft: Draft<T>, tools: Tools & Effects<E> & TableEnd) => void;
  readonly moves: M;
  /** Values the UI needs, such as scores or an outcome, computed from what each audience may see. */
  readonly derived?: Derived<W, Shared, Mine>;
  /** The time limit the game is under now, or null when there is none. No clock runs while a reaction or work holds the game; its window starts again once nothing waits. */
  readonly timer?: (state: DeepReadonly<T>) => Timer<IdleMove<M>> | null;
  /** Long work the game hands the platform, by name, whose result the platform applies as its own move. */
  readonly work?: Readonly<Record<string, Work<T>>>;
  /** False in a game where every seat can always act, so the page marks no seat as the one the table waits on. */
  readonly waitingMarker?: false;
  /** How a bot plays this game, when one can. */
  readonly bot?: Bot<T, W, M>;
  /** A tutorial: the moves a learner makes, one step at a time, from a position of its own. */
  readonly tutorial?: Tutorial<T, M>;
  /** A world's wake moves by name, which its clock runs with no seat when a wake a move asked for falls due. */
  readonly wakes?: Readonly<Record<string, unknown>>;
  /** A world's presence handlers, which the host runs for a seat as its pages open and close and when it is given up. */
  readonly presence?: Readonly<Partial<Record<PresenceChange, unknown>>>;
  /** How a world takes the referrals only the platform knows of: the move a referred seat founds with, and the handlers the host runs. */
  readonly referral?: Referring;
}

type PicksOfMove<X> = X extends Move<infer _T, infer P> ? P : never;

type StepOf<M, K extends keyof M & string> = {
  readonly move: K;
  /** What the learner is told: what to do, or what another seat did, and why. */
  readonly text: string;
} & (
  | {
      readonly seat?: undefined;
      /** The picks the learner must make; a pick left out is the learner's to choose. */
      readonly picks?: Partial<PicksOfMove<M[K]>>;
    }
  | ({
      /** Another seat's move, which the host makes for it with every pick named. */
      readonly seat: number;
    } & ({} extends PicksOfMove<M[K]> ? { readonly picks?: PicksOfMove<M[K]> } : { readonly picks: PicksOfMove<M[K]> }))
);

/** The move the learner, or another seat, makes next, typed from the game's moves, so renaming a move cannot leave a step behind. */
export type TutorialStep<M> = { [K in keyof M & string]: StepOf<M, K> }[keyof M & string];

/** How a lesson went: passed or failed, with what the learner is told. */
export type LessonOutcome = { readonly passed: string; readonly failed?: undefined } | { readonly failed: string; readonly passed?: undefined };

/** What a lesson asks of the learner once its steps are made, playing any move the rules allow. */
export interface LessonGoal<T> {
  /** What the learner is told to do. */
  readonly text: string;
  /** How the lesson went, read after the steps and after every move and work that follows them: null while it goes on. */
  readonly outcome: (state: DeepReadonly<T>) => LessonOutcome | null;
}

type LessonBody<T, M> =
  | { readonly steps: readonly [TutorialStep<M>, ...TutorialStep<M>[]]; readonly goal?: LessonGoal<T> }
  | { readonly steps?: undefined; readonly goal: LessonGoal<T> };

/** One lesson of a tutorial: its own start, the steps it walks the learner through, and the goal it ends on. */
export type Lesson<T, M> = {
  /** Names the lesson in a link to it (`tutorial.html?lesson=<id>`), so keep it once published. */
  readonly id: string;
  /** The lesson's name, as the learner chooses it. */
  readonly title: string;
  /** The position the lesson starts from, in place of the game's own setup. */
  readonly setup?: GameRules<T>['setup'];
  /** Once the steps are made, the game's bot plays every other seat, searching at this level. */
  readonly bot?: BotLevel;
} & LessonBody<T, M>;

export interface Tutorial<T, M> {
  /** The seat the learner plays. Each lesson starts with the fewest seats the game takes. */
  readonly learner: number;
  /** The lessons, in the order they are offered. A learner may start any of them. */
  readonly lessons: readonly [Lesson<T, M>, ...Lesson<T, M>[]];
}

/** How hard a bot searches: easy is quick and loose, hard is slow and strong. */
export type BotLevel = 'easy' | 'medium' | 'hard';

type BotLevels = { readonly levels?: Readonly<Record<string, BotSearch | undefined>> };

interface BotSearch {
  readonly iterations: number;
  readonly depth: number;
}

export const BOT_LEVELS: Readonly<Record<BotLevel, BotSearch>> = {
  easy: { iterations: 150, depth: 6 },
  medium: { iterations: 500, depth: 10 },
  hard: { iterations: 1500, depth: 16 },
};

function checkLevels(name: string, bot: BotLevels | undefined): void {
  for (const [level, search] of Object.entries(bot?.levels ?? {})) {
    if (!Object.hasOwn(BOT_LEVELS, level)) throw new Error(`${name}'s bot sets a level "${level}". Set easy, medium or hard.`);
    if (search === undefined) continue;
    const { iterations, depth } = search;
    if (![iterations, depth].every((count) => Number.isInteger(count) && count >= 1)) {
      throw new Error(`${name}'s bot searches ${level} with ${iterations} passes and ${depth} playout moves. Give each a whole number of at least 1.`);
    }
  }
}

/** How a bot plays a game: it fills in what its seat cannot see, then searches the moves on plain copies of that guess. */
export interface Bot<T, W extends Views, M = Moves<T>> {
  /** A whole state that agrees with the seat's view, with what the seat cannot see guessed. Handed the view, never the state, so it cannot read what the seat may not see. */
  fill(view: W['seat'], tools: Tools & { readonly seat: number }): DeepReadonly<T>;
  /** How the position stands for the seat, from 0 (lost) to 1 (won): read where the game ends and where a playout stops. */
  score(state: DeepReadonly<T>, seat: number): number;
  /** The only moves the search tries for a seat that has a move to make, most promising first, in place of every move the rules offer. Each is checked as a seat's submission would be. */
  candidates?(state: DeepReadonly<T>, seat: number): readonly BotMove<M>[];
  /** What makes a seat's move below the bot's own first one the same move on every pass, such as a card's rank in place of the id `fill` made up for it. The search keys it with the seat and the move's name, and plays the move as the current pass lists it. */
  moveKey?(state: DeepReadonly<T>, seat: number, move: BotMove<M>): string;
  /** The search's work at each level this game sets, in place of the default: its passes (`iterations`) and the most moves with a choice a playout makes before it is scored (`depth`), forced moves played besides. A count, not a clock, so a position gets the same move on every machine. */
  readonly levels?: { readonly [L in BotLevel]?: BotSearch };
}

/** A whole move a bot may make: the move's name and every pick it takes. */
export type BotMove<M> = { [K in keyof M & string]: { readonly move: K; readonly picks: PicksOfMove<M[K]> } }[keyof M & string];

// Methods rather than function properties, so a game with its own views still passes where any game is expected.
export interface Derived<W extends Views, Shared, Mine> {
  /** Sent to everyone, so it is computed from what a spectator sees. */
  shared?(view: W['spectator']): Shared;
  /** Sent to one seat, so it is computed from that seat's view. */
  mine?(view: W['seat'], seat: number): Mine;
}

/** What an author writes for a game: everything a build, a lobby and a table read is stated here once. */
type GameDefinition<T, W extends Views, Shared, Mine, E, O extends GameOptions, SO extends SeatOptions, M extends Moves<T>, CS, CP> = Omit<GameRules<T, W, Shared, Mine, E, M>, 'schema' | 'world' | 'phase' | 'options' | 'seatOptions' | 'setup' | 'scenarios' | 'tutorial' | 'wakes' | 'presence' | 'referral' | 'carry'> & {
  readonly tutorial?: Tutorial<T, NoInfer<M>>;
  /** Choices a table makes before the game starts; setup reads the chosen values. */
  readonly options?: O;
  /** Choices each seat makes for itself before the game starts; setup reads each seat's values. */
  readonly seatOptions?: SO;
  /** What the game carries from one sitting of a campaign to the next: setup reads it as `carried`. */
  readonly carry?: Carry<T, CS, CP>;
  readonly setup: GameSetup<T, O, SO, CS, CP>;
  /** Named start positions a table may be dealt from in place of setup, such as a late position to test in `boardsmith dev`. Each is a setup of its own. */
  readonly scenarios?: Readonly<Record<string, GameSetup<T, O, SO, CS, CP>>>;
};

type GameSetup<T, O extends GameOptions, SO extends SeatOptions, CS, CP> = (tools: SetupTools & { readonly options: OptionValues<O>; readonly seatOptions: SeatOptionValues<SO> } & CarriedTools<CS, CP>) => DeepReadonly<T>;

/** What an author writes for a persistent world: a game whose seats are its wanderers, played until its rules end it. */
type WorldDefinition<T, W extends Views, Shared, Mine, E, M extends Moves<T>, A> = Pick<GameRules<T, W, Shared, Mine, E, M>, 'name' | 'moves' | 'derived' | 'waitingMarker'> & {
  /** How many seats the world holds, numbered from 1. */
  readonly seats: number;
  readonly setup: (tools: SetupTools) => DeepReadonly<T>;
  /** Runs after setup and every move, wake and presence handler, for the steps nobody chooses. Where the rules declared wake moves it is lent the clock, whose `now` is undefined after setup. */
  readonly after?: (draft: Draft<T>, tools: Tools & Effects<E> & AfterClockOf<A>) => void;
  /** What the host runs for a seat, which no seat is offered: `arrive` when its first page opens, `depart` once its last page has stayed closed for the host's grace, and `leave` when the seat is given up, before its chair goes to anyone else. */
  readonly presence?: Presence<T, E, A>;
  /** How the world takes the referrals only the platform knows of: the move a referred seat founds with, where to place a referred seat, and the rewards its inviter is granted. */
  readonly referral?: Referral<T, E, A, NoInfer<keyof M & string>>;
} & ([A] extends [never] ? { readonly wakes?: undefined } : { readonly wakes: { readonly [K in keyof A]: Wake<T, A[K]> } });

interface MoveRules<T, Phase, E, Lent> {
  /** Declare a move: who may make it and when, then its picks in order, then what it does. */
  move(options: MoveOptions<T, Phase>): MoveBuilder<T, {}, E, Lent>;
  /** Declare a reaction: seats asked out of turn, whose answers are its moves. While it asks, every other move waits, and play returns to where it was once nobody is asked. */
  reaction(options: ReactionOptions<T>): Reaction<T, E, Lent>;
}

/** What `rulesFor` gives for declaring a table game. */
export interface Rules<T, Phase, W extends Views, E> extends MoveRules<T, Phase, E, TableEnd> {
  /** The whole game: its name, players and options, its setup, the steps nobody chooses, its moves, and the values its UI derives. */
  game<Shared = {}, Mine = {}, const O extends GameOptions = {}, const SO extends SeatOptions = {}, M extends Moves<T> = Moves<T>, CS = never, CP = never>(definition: GameDefinition<T, W, Shared, Mine, E, O, SO, M, CS, CP>): GameRules<T, W, Shared, Mine, E, M>;
  /** Declare long work, such as a battle simulation, that the platform runs while every move waits and applies as a move no seat can make. */
  work<I extends Json, R extends Json, G extends Json = never>(options: WorkOptions<T, I, R, G, E>): Work<T>;
}

/** What `worldRulesFor` gives for declaring a persistent world. */
export interface WorldRules<T, Phase, W extends Views, E, A = never> extends MoveRules<T, Phase, E, WorldEnd & ClockOf<A>> {
  /**
   * A persistent world: the same schema and moves as a game, with each top-level field kept as its own
   * partitions. A zone is one partition per piece, seen by the seats in each piece's `seenBy`; a
   * per-seat field is one partition per seat; any other field is one partition, seen by everyone.
   */
  world<Shared = {}, Mine = {}, M extends Moves<T> = Moves<T>>(definition: WorldDefinition<T, WorldViewsOf<W>, Shared, Mine, E, M, A>): GameRules<T, WorldViewsOf<W>, Shared, Mine, E, M>;
  /** Declare a move a world's clock runs when a wake a move asked for falls due: no seat, no picks, and args its parser reads back from the host's store. */
  wake<Args>(options: WakeOptions<T, Args, E, A>): Wake<T, Args>;
}

/** A game's moves by name, typed from its rules, for a UI to import. */
export type MovesOf<G> = G extends GameRules<infer _T, infer _W, infer _Shared, infer _Mine, infer _E, infer M> ? M : never;

/** The picks a move takes, typed from its rules. */
export type PicksOf<G, K extends keyof MovesOf<G>> = MovesOf<G>[K] extends Move<infer _T, infer P> ? P : never;

/** The events a game emits, typed from its rules, for a UI to import. */
export type GameEvent<G> = G extends GameRules<infer _T, infer _W, infer _Shared, infer _Mine, infer E> ? E : never;

type PhaseOf<S extends Schema<unknown>, K extends PropertyKey> = [K] extends [never] ? never : StateOf<S>[K & keyof StateOf<S>];

interface RulesOptions<K, E> {
  readonly phase?: K;
  readonly events?: EventTypes<E>;
}

/**
 * The way to declare a table game for this schema. Name the state field that holds the phase, when
 * the game has phases, so each move can say which it belongs to, and the events it emits, if any.
 */
export function rulesFor<S extends Schema<unknown>, const K extends PhaseKey<StateOf<S>> = never, E = never>(schema: S, options?: RulesOptions<K, E>): Rules<StateOf<S>, PhaseOf<S, K>, ViewsOf<S>, E> {
  return declaring<S, K, E, never>(schema, options);
}

/** The way to declare a persistent world for this schema, as `rulesFor` declares a table game, with the wake moves its clock runs, if any. */
export function worldRulesFor<S extends Schema<unknown>, const K extends PhaseKey<StateOf<S>> = never, E = never, A = never>(
  schema: S,
  options?: RulesOptions<K, E> & { readonly wakes?: WakeTypes<A> },
): WorldRules<StateOf<S>, PhaseOf<S, K>, ViewsOf<S>, E, A> {
  return declaring<S, K, E, A>(schema, options) as never;
}

function declaring<S extends Schema<unknown>, K extends PhaseKey<StateOf<S>>, E, A>(schema: S, options: RulesOptions<K, E> | undefined): Rules<StateOf<S>, PhaseOf<S, K>, ViewsOf<S>, E> & WorldRules<StateOf<S>, PhaseOf<S, K>, ViewsOf<S>, E, A> {
  return {
    move: (move) => builder({ options: move as MoveDefinition['options'], stages: [], checks: [], hints: [] }) as never,
    reaction: (reaction) => ({
      move: (move) => {
        const asks = reaction as ReactionOptions<unknown>;
        if (Object.hasOwn(move, 'optional')) throw new Error(`${move.label} answers ${asks.label}, which the table waits on, so it cannot be optional. Leave optional out.`);
        return builder({ options: { ...move, who: (state, seats) => asks.asks(state, seats) ?? [] } as MoveDefinition['options'], stages: [], checks: [], hints: [], reaction: asks }) as never;
      },
    }),
    work: (work) => work as unknown as Work<never>,
    wake: (wake) => wake as never,
    world: (definition) => {
      checkWorld(schema as Schema<unknown>);
      checkWorldKeys(definition);
      const { seats, ...rest } = definition;
      checkGame({ ...rest, players: { min: seats, max: seats } });
      checkReferral(definition.name, definition.moves, definition.referral);
      checkDrawn(definition.name, schema, definition.moves);
      return { ...rest, after: rest.after as never, world: true, players: { min: seats, max: seats }, options: {}, seatOptions: {}, setup: definition.setup as never, schema: schema as never, ...(options?.phase === undefined ? {} : { phase: options.phase }) };
    },
    game: ((definition: GameDefinition<StateOf<S>, ViewsOf<S>, unknown, unknown, E, GameOptions, SeatOptions, Moves<StateOf<S>>, unknown, unknown>) => {
      checkGame(definition);
      checkSeatOptions(definition.name, definition.seatOptions ?? {}, definition.players.max);
      checkDrawn(definition.name, schema, definition.moves);
      checkCarry(definition.name, definition.carry as Carry<unknown, unknown, unknown> | undefined);
      return { ...definition, options: definition.options ?? {}, seatOptions: definition.seatOptions ?? {}, setup: definition.setup as never, schema: schema as never, ...(options?.phase === undefined ? {} : { phase: options.phase }) };
    }) as never,
  };
}

type TutorialShape = { readonly learner: number; readonly lessons: readonly { readonly id: string; readonly bot?: string; readonly steps?: readonly { readonly seat?: number }[] }[] };

function checkTutorial(name: string, seats: number, hasBot: boolean, tutorial: TutorialShape): void {
  const named = [tutorial.learner, ...tutorial.lessons.flatMap(({ steps = [] }) => steps.flatMap(({ seat }) => seat ?? []))];
  const stray = named.find((seat) => !(Number.isInteger(seat) && seat >= 1 && seat <= seats));
  if (stray !== undefined) {
    throw new Error(`${name}’s tutorial names seat ${stray}, but it starts with ${seats} seat${seats === 1 ? '' : 's'} (the fewest the game takes). Name seats from 1 to ${seats}.`);
  }
  const ids = tutorial.lessons.map(({ id }) => id);
  const twice = ids.find((id, index) => ids.indexOf(id) !== index);
  if (twice !== undefined) throw new Error(`${name}’s tutorial has two lessons with the id "${twice}". Give each lesson its own id.`);
  const botless = hasBot ? undefined : tutorial.lessons.find((lesson) => lesson.bot !== undefined);
  if (botless !== undefined) throw new Error(`${name}’s lesson "${botless.id}" has the bot play, but ${name} has no bot. Give its rules.game a bot, or leave the lesson’s bot out.`);
}

const worldKeys: Record<keyof WorldDefinition<unknown, Views, unknown, unknown, unknown, Moves<unknown>, never>, true> = { name: true, moves: true, derived: true, waitingMarker: true, seats: true, setup: true, after: true, presence: true, referral: true, wakes: true };

// `boardsmith dev` bundles rules without a type check, so a key the world type refuses must be refused here too.
function checkWorldKeys(definition: { readonly name: string }): void {
  const key = Object.keys(definition).find((declared) => !Object.hasOwn(worldKeys, declared));
  if (key === undefined) return;
  const { name } = definition;
  if (key === 'carry') throw new Error(`${name} declares carry, but a world cannot: its state already lasts. Leave carry out.`);
  if (key === 'scenarios') throw new Error(`${name} declares scenarios, but a world cannot: it has one lasting state, not tables dealt from a setup. Leave scenarios out.`);
  if (key === 'options' || key === 'seatOptions') throw new Error(`${name} declares ${key}, but a world cannot: it seats players as they arrive, with no lobby to choose in. Leave ${key} out.`);
  const taken = Object.keys(worldKeys);
  throw new Error(`${name} declares ${key}, which rules.world does not take. It takes ${taken.slice(0, -1).join(', ')} and ${taken.at(-1)}; leave ${key} out.`);
}

function checkGame(definition: { readonly name: string; readonly players: Players; readonly moves: object; readonly work?: object; readonly options?: GameOptions; readonly bot?: BotLevels; readonly tutorial?: TutorialShape; readonly scenarios?: object }): void {
  const { name, players } = definition;
  if (![players.min, players.max].every(Number.isInteger) || players.min < 1 || players.min > players.max) {
    throw new Error(`${name} declares players from ${players.min} to ${players.max}: give whole numbers with 1 <= min <= max.`);
  }
  if (definition.tutorial) checkTutorial(name, players.min, definition.bot !== undefined, definition.tutorial);
  checkLevels(name, definition.bot);
  const shared = Object.keys(definition.work ?? {}).find((work) => Object.hasOwn(definition.moves, work));
  if (shared !== undefined) throw new Error(`${name} has a move and work both named ${shared}. Give the work its own name, so no seat can submit its result.`);
  checkOptions(definition.options ?? {});
  checkScenarios(name, definition.scenarios ?? {});
}

function checkScenarios(name: string, scenarios: object): void {
  if (Object.keys(scenarios).some((scenario) => scenario.trim() === '')) throw new Error(`${name} declares a scenario with no name. Give each scenario the name dev lists it by.`);
}

/** Start a game with the options its table chose: its setup, then `after`, with the events and log lines `after` wrote. */
export function start<T, E>(game: GameRules<T, Views, unknown, unknown, E>, options: StartOptions): { readonly state: State<T> } & Told<E> {
  const { scenario } = options;
  if (scenario === undefined) return pure('The setup', () => begin(game, setUp(game, options)));
  const scenarios = game.scenarios ?? {};
  if (!Object.hasOwn(scenarios, scenario)) {
    const names = Object.keys(scenarios);
    throw new Error(`${game.name} has no scenario "${scenario}". ${names.length === 0 ? 'It declares no scenarios.' : `Its scenarios are ${names.map((name) => `"${name}"`).join(', ')}.`}`);
  }
  const setup: GameRules<T>['setup'] = (tools) => {
    const data = scenarios[scenario]!(tools);
    const missing = undeclared(game, data);
    if (missing !== undefined) throw new Error(`it leaves out ${missing}, which the schema of ${game.name} declares. Give ${missing} a value in the scenario.`);
    return data;
  };
  try {
    return pure('The setup', () => begin(game, setUp({ ...game, setup }, options)));
  } catch (error) {
    throw new Error(`The scenario "${scenario}" did not start: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function undeclared(game: Pick<GameRules<unknown>, 'schema'>, data: unknown): string | undefined {
  return Object.keys(game.schema.fields).find((field) => !Object.hasOwn(Object(data), field));
}

interface StartOptions {
  readonly seed: string;
  readonly seats: number;
  /** The options the table chose; each one left out plays at its default. */
  readonly options?: Readonly<Record<string, Json>>;
  /** The seat options each seat picked, by seat from 1; each one left out plays at its default. */
  readonly seatOptions?: SeatPicks;
  /** What the last sitting of a campaign carried, for a game that declares carry; null or left out on its first sitting. */
  readonly carried?: Carried | null;
  /** The scenario to start from in place of the game's own setup. */
  readonly scenario?: string;
}

export function checkSeats(game: Pick<GameRules<unknown>, 'name' | 'players'>, seats: number): void {
  const { name, players } = game;
  if (seats < players.min || seats > players.max) {
    throw new Error(`${name} is played by ${players.min === players.max ? players.min : `${players.min} to ${players.max}`} players, so it cannot start with ${seats} seat${seats === 1 ? '' : 's'}.`);
  }
}

export function setUp<T>(game: GameRules<T>, table: StartOptions): State<T> {
  const { name } = game;
  checkSeats(game as GameRules<unknown>, table.seats);
  const options = chooseOptions(name, game.options, table.options ?? {}, table.seats);
  const seatOptions = chooseSeatOptions(name, game.seatOptions, table.seatOptions ?? {}, table.seats);
  const carried = carriedIn(name, game.carry as Carry<unknown, unknown, unknown> | undefined, table.carried, table.seats);
  const lent = game.carry === undefined ? { options, seatOptions } : { options, seatOptions, carried };
  return createState({ schema: game.schema, seed: table.seed, seats: table.seats, setup: (tools) => game.setup({ ...tools, ...lent }) }) as State<T>;
}

export function begin<T, E>(game: GameRules<T, Views, unknown, unknown, E>, first: State<T>): { readonly state: State<T> } & Told<E> {
  const { effects, told } = telling<E>(first as State<unknown>);
  const close = ending(game as GameRules<unknown>, seatsOf(first as State<unknown>).length);
  // A world's clock has not started at setup.
  const clock = game.world === true ? { now: undefined } : {};
  const begun = edit(first, (draft, tools) => goOn(game, draft, { ...tools, ...effects, ...close.tools, ...clock })).state;
  const { state } = close.settled(begun, []);
  checkGoesOn(game as GameRules<T>, state);
  return { state, ...told };
}

// The steps nobody chooses run only while nothing waits: a reaction or work holds the game where it is.
export function goOn<T, E>(game: GameRules<T, Views, unknown, unknown, E>, draft: Draft<T>, tools: Tools & Effects<E> & TableEnd): void {
  if (game.after && waitingOn(game, draft as DeepReadonly<T>, tools.seats) === null) game.after(draft, tools);
}

export const ENDED = 'This world has ended, so nothing more can happen in it.';

const STUCK = 'no seat has a move it can make, no work is running, and its rules have not ended it.';

// Thrown where a table game's rules leave a position that nothing can move on from.
export class Stuck extends Error {}

// Refuses a table game's position that nothing can move on from: a table would wait on it forever. A world may wait for its clock, or for a player to come back.
export function checkGoesOn<T>(game: GameRules<T>, state: State<T>, seatOffers?: Readonly<Record<number, SeatOffers>>): void {
  if (game.world === true || isEnded(state)) return;
  const listed = Object.entries(seatOffers ?? offers(game, state)).flatMap(([seat, { moves }]) => moves.map((offer) => ({ seat, offer })));
  if (listed.some(({ offer }) => offer.available)) return;
  const waiting = waitingIn(game, state);
  if (waiting !== null && 'work' in waiting) return;
  const phase = game.phase === undefined ? '' : ` in the phase ${JSON.stringify((state.data as Record<string, unknown>)[game.phase])}`;
  const greyed = listed.flatMap(({ seat, offer }) => (offer.available ? [] : ` Seat ${seat}'s "${offer.label}" is greyed out: ${offer.reason}`))[0] ?? '';
  throw new Stuck(`${game.name} is stuck${phase}: ${STUCK}${greyed}\nWhere the game is over, call end({ winners: [seats] }) or end({ draw: true }); otherwise leave some seat a move it can make.`);
}

export type Waiting = { readonly label: string; readonly reaction: ReactionOptions<unknown>; readonly seats: readonly number[] } | { readonly label: string; readonly work: string; readonly input: Json };

/** Whether the table waits on a seat, so a host asks its bot to move: it has an open move that is not optional. */
export function awaited(seatOffers: SeatOffers): boolean {
  return seatOffers.moves.some((offer) => offer.available && offer.optional !== true);
}

// What the game waits on now: nothing once it has ended.
export function waitingIn<T>(game: GameRules<T>, state: State<T>): Waiting | null {
  return isEnded(state) ? null : waitingOn(game, state.data, seatsOf(state as State<unknown>).length);
}

function waitingOn<T>(game: GameRules<T>, data: DeepReadonly<T>, seats: number): Waiting | null {
  const waiting = [...reactionsAsking(game, data, seats), ...workWaiting(game, data)];
  if (waiting.length > 1) {
    throw new Error(`${game.name} waits on ${waiting.map(({ label }) => label).join(' and ')} at once. Let one wait at a time: open the next only once the last has nothing to wait on.`);
  }
  return waiting[0] ?? null;
}

function reactionsAsking<T>(game: GameRules<T>, data: DeepReadonly<T>, seats: number): Waiting[] {
  const reactions = new Set(Object.values(game.moves).flatMap((move) => definitionOf(move as Move<unknown>).reaction ?? []));
  return [...reactions].flatMap((reaction) => {
    const asked = reaction.asks(data, seats) ?? [];
    const named = typeof asked === 'number' ? [asked] : asked;
    return named.length > 0 ? [{ label: reaction.label, reaction, seats: named }] : [];
  });
}

function workWaiting<T>(game: GameRules<T>, data: DeepReadonly<T>): Waiting[] {
  return Object.entries(game.work ?? {}).flatMap(([name, work]) => {
    const { label, input } = work as unknown as WorkOptions<T, Json, Json, Json, unknown>;
    const found = input(data) ?? null;
    return found === null ? [] : [{ label, work: name, input: found }];
  });
}

const paused = (waiting: Waiting, definition: MoveDefinition): boolean => !('reaction' in waiting) || definition.reaction !== waiting.reaction;

export type Offer = {
  readonly move: string;
  readonly label: string;
  readonly prompt?: string;
  readonly group?: string;
  readonly order: number;
  /** Set on a move no seat is waited on for. */
  readonly optional?: true;
} & ({ readonly available: true } | { readonly available: false; readonly reason: string });

export interface SeatOffers {
  /** The step a submission from this seat must name. */
  readonly step: number;
  readonly moves: readonly Offer[];
}

/** A seat's moves with the first pick of each it may make, kept apart from `moves`, which alone says whose turn it is. */
export interface SeatChoices extends SeatOffers {
  /** By move: its first pick, or null when it takes none. An open move left out could not be worked out here: ask nextPick when the player starts it. */
  readonly first: Readonly<Record<string, PickOffer | null>>;
}

export interface Submission {
  readonly seat: number;
  readonly move: string;
  readonly picks: Readonly<Record<string, unknown>>;
  readonly step: number;
}

/** What the host keeps of one move to take it back later: the game state never holds it. Plain JSON. */
export interface UndoRow {
  readonly seat: number;
  readonly move: string;
  readonly picks: Readonly<Record<string, unknown>>;
  /** The id the move's first new piece got, so replaying it issues the same ids. */
  readonly nextId: number;
  /** The changes that put the game's data back as it was before the move. */
  readonly inverses: readonly Change[];
  /** The seats whose step the move raised: the mover, and in a table game each seat whose moves it changed. */
  readonly raised: readonly number[];
  /** Why no move before this one, by any seat, can be taken back, when none can. */
  readonly fence?: string;
  /** The author's reason this seat's moves cannot be taken back past this one, when there is one. */
  readonly irreversible?: string;
}

/** The state after a move or an undo, and its changes. */
export interface Settled<T> {
  readonly state: State<T>;
  readonly changes: readonly Change[];
}

/** A move made, with its events and log lines beside its changes, or the reason it was refused. */
export type Played<T, E = unknown> = ({ readonly ok: true; readonly undo: UndoRow } & Settled<T> & Told<E>) | { readonly ok: false; readonly reason: string };

export function definitionOf(move: Move<unknown>): MoveDefinition {
  return move as unknown as MoveDefinition;
}

export function skipsUndo(game: Pick<GameRules<unknown>, 'moves'>, move: string): boolean {
  return definitionOf(game.moves[move] as Move<unknown>).options.skipsUndo === true;
}

function seatsOf(state: State<unknown>): number[] {
  return Object.keys(state.steps).map(Number);
}

function whoOf(name: string, definition: MoveDefinition, state: State<unknown>, count: number): readonly number[] {
  const who = definition.options.who(state.data, count);
  const seats = typeof who === 'number' ? [who] : who;
  for (const seat of seats) {
    if (!isSeat(state, seat)) throw new Error(`Move "${name}" names seat ${JSON.stringify(seat)} in who, but this game's seats are ${seatsOf(state).join(', ')}.`);
  }
  return seats;
}

function inPhase<T>(game: GameRules<T>, definition: MoveDefinition, state: State<T>): boolean {
  const { phase } = definition.options;
  return phase === undefined || (game.phase !== undefined && (state.data as Record<string, unknown>)[game.phase] === phase);
}

function allowedNow<T>(definition: MoveDefinition, state: State<T>, seat: number, count: number, waiting: Waiting | null): true | string {
  if (waiting !== null && paused(waiting, definition)) return `Waiting on ${waiting.label}.`;
  return definition.options.when?.({ state: state.data, seat, seats: count }) ?? true;
}

// Each move's who is asked once for all the seats listed, so listing every seat of a large world costs seats times moves.
function movesOf<T>(game: GameRules<T>, state: WorldState<T>, seats: readonly number[], waiting: Waiting | null): Map<number, Offer[]> {
  const listed = new Map(seats.map((seat) => [seat, [] as Offer[]]));
  if (isEnded(state)) return listed;
  const count = Object.keys(state.steps).length;
  for (const [name, move] of Object.entries(game.moves)) {
    const definition = definitionOf(move as Move<unknown>);
    if (!inPhase(game, definition, state)) continue;
    for (const seat of new Set(whoOf(name, definition, state as State<unknown>, count))) listed.get(seat)?.push(offerOf(name, definition, allowedNow(definition, state, seat, count, waiting)));
  }
  for (const moves of listed.values()) moves.sort((a, b) => a.order - b.order);
  return listed;
}

function offerOf(name: string, definition: MoveDefinition, allowed: true | string): Offer {
  const { label, prompt, group, order = 0, optional } = definition.options;
  return {
    move: name,
    label,
    ...(prompt === undefined ? {} : { prompt }),
    ...(group === undefined ? {} : { group }),
    order,
    ...(optional === true ? { optional } : {}),
    ...(allowed === true ? { available: true as const } : { available: false as const, reason: allowed }),
  };
}

export function seatMoves<T>(game: GameRules<T>, state: WorldState<T>, seat: number, waiting: Waiting | null): Offer[] {
  return movesOf(game, state, [seat], waiting).get(seat)!;
}

/** Every seat's moves now: those it may make, and those it may not with the reason. */
export function offers<T>(game: GameRules<T>, state: State<T>): Record<number, SeatOffers> {
  return pure("Listing each seat's moves", () => listOffers(game, state));
}

export function offersTo<T>(game: GameRules<T>, state: State<T>, seat: number): SeatOffers {
  return pure("Listing a seat's moves", () => ({ step: state.steps[seat]!, moves: seatMoves(game, state, seat, waitingIn(game, state)) }));
}

export function listOffers<T>(game: GameRules<T>, state: State<T>): Record<number, SeatOffers> {
  const seats = seatsOf(state as State<unknown>);
  const listed = movesOf(game, state, seats, waitingIn(game, state));
  return Object.fromEntries(seats.map((seat) => [seat, { step: state.steps[seat]!, moves: listed.get(seat)! }]));
}

/** Every seat's moves now, with the first pick of each it may make. */
export function choices<T>(game: GameRules<T>, state: State<T>): Record<number, SeatChoices> {
  return pure("Listing each seat's moves", () =>
    Object.fromEntries(Object.entries(listOffers(game, state)).map(([seat, listed]) => [seat, { ...listed, first: firstPicks(game, state, Number(seat), listed.moves) }])),
  );
}

// A first pick that fails is left out, so one move's mistake never stops another player's move; asking nextPick for it says what went wrong.
export function firstPicks<T>(game: GameRules<T>, state: State<T>, seat: number, moves: readonly Offer[], prefetch?: (loads: Loads<unknown>) => void): SeatChoices['first'] {
  return Object.fromEntries(
    moves.flatMap(({ move, available }) => {
      if (!available) return [];
      try {
        const walked = walkAllowed(definitionOf(game.moves[move] as Move<unknown>), state, { seat, move, picks: {} }, prefetch);
        return walked.ok ? [[move, walked.next] as const] : [];
      } catch {
        return [];
      }
    }),
  );
}

const sortedKeys = (_: string, value: unknown): unknown =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) : value;

// The same text for the same JSON content, whatever order its keys come in.
export const key = (item: unknown): string | undefined => JSON.stringify(item, sortedKeys);

function described(item: unknown): string {
  return key(item) ?? String(item);
}

type Refusal = { readonly ok: false; readonly reason: string };
type PickResult = { readonly ok: true; readonly value: unknown } | Refusal;

const refuse = (reason: string): Refusal => ({ ok: false, reason });

function oneOf(stage: string, options: readonly Json[], item: unknown, unavailable: readonly Unavailable[] = []): PickResult {
  const found = options.find((option) => key(option) === key(item));
  const blocked = found === undefined ? unavailable.find(({ option }) => key(option) === key(item)) : undefined;
  if (blocked !== undefined) return refuse(blocked.reason);
  return found === undefined ? refuse(`${described(item)} is not one of the options for ${stage}.`) : { ok: true, value: found };
}

function manyOf(stage: string, spec: Extract<StageSpec, { kind: 'chooseMany' }>, submitted: unknown): PickResult {
  if (!Array.isArray(submitted)) return refuse(`${stage} takes a list of options.`);
  if (submitted.length < spec.min || submitted.length > spec.max) return refuse(`${stage} takes at least ${spec.min} and at most ${spec.max} options, not ${submitted.length}.`);
  if (new Set(submitted.map(key)).size !== submitted.length) return refuse(`${stage} takes each option once.`);
  const picked = submitted.map((item) => oneOf(stage, spec.from, item));
  return picked.find((one) => !one.ok) ?? { ok: true, value: picked.map((one) => (one as { value: unknown }).value) };
}

interface Kind<S> {
  readonly empty: (spec: S) => boolean;
  readonly pick: (stage: string, spec: S, submitted: unknown) => PickResult;
}

const KINDS: { readonly [K in StageSpec['kind']]: Kind<Extract<StageSpec, { kind: K }>> } = {
  choose: { empty: (spec) => spec.options.length === 0, pick: (stage, spec, item) => oneOf(stage, spec.options, item, spec.unavailable) },
  chooseMany: { empty: (spec) => Math.max(0, Math.ceil(spec.min)) > Math.min(Math.floor(spec.max), new Set(spec.from.map(key)).size), pick: manyOf },
  number: {
    empty: (spec) => Math.ceil(spec.min) > Math.floor(spec.max),
    pick: (stage, spec, n) =>
      Number.isInteger(n) && (n as number) >= spec.min && (n as number) <= spec.max ? { ok: true, value: n } : refuse(`${stage} takes a whole number from ${spec.min} to ${spec.max}, not ${described(n)}.`),
  },
  text: {
    empty: (spec) => spec.minLength > spec.maxLength,
    pick: (stage, spec, text) =>
      typeof text === 'string' && [...text].length >= spec.minLength && [...text].length <= spec.maxLength ? { ok: true, value: text } : refuse(`${stage} takes text from ${spec.minLength} to ${spec.maxLength} characters long.`),
  },
};

const kindOf = (spec: StageSpec): Kind<StageSpec> => KINDS[spec.kind] as Kind<StageSpec>;

export function specOf(name: string, seat: number, stage: StageDefinition, context: AnyContext): StageSpec {
  const given = stage.spec(context);
  const spec = (stage.kind === 'choose' ? chosen(name, stage, context, given as readonly Json[]) : { kind: stage.kind, ...given }) as StageSpec;
  if (spec.kind === 'number' && !(Number.isFinite(spec.min) && Number.isFinite(spec.max))) {
    throw new Error(`Move "${name}" gives seat ${seat}'s pick ${stage.name} the range ${spec.min} to ${spec.max}. Give finite numbers for min and max, such as the most the seat can afford.`);
  }
  if (kindOf(spec).empty(spec)) {
    throw new Error(`Move "${name}" offers seat ${seat} nothing to pick for ${stage.name}. When a pick can run out of options, say why in the move's when, or leave out the earlier choices that lead to it.`);
  }
  if (spec.kind === 'number' && spec.initial !== undefined && !kindOf(spec).pick(stage.name, spec, spec.initial).ok) {
    throw new Error(`Move "${name}" starts seat ${seat}'s pick ${stage.name} at ${described(spec.initial)}, which is not a whole number from ${spec.min} to ${spec.max}. Give an initial value inside the range, or leave it out.`);
  }
  return spec;
}

function chosen(move: string, stage: StageDefinition, context: AnyContext, listed: readonly Json[]): Extract<StageSpec, { kind: 'choose' }> {
  const { when } = stage;
  if (when === undefined) return { kind: 'choose', options: listed };
  const options: Json[] = [];
  const unavailable: Unavailable[] = [];
  for (const [at, option] of listed.entries()) {
    const allowed = when({ ...context, option });
    if (allowed === true) options.push(option);
    else if (typeof allowed !== 'string' || allowed.trim() === '') throw new Error(`Move "${move}"'s when for ${stage.name} returned ${described(allowed)} for ${described(option)}. Return true, or the reason it may not be picked now.`);
    else unavailable.push({ option, at, reason: allowed });
  }
  return unavailable.length === 0 ? { kind: 'choose', options } : { kind: 'choose', options, unavailable };
}

type Walked =
  | { readonly ok: true; readonly picks: Record<string, unknown>; readonly next: PickOffer | null; readonly definition: MoveDefinition }
  | Refusal;

export function allowedMove<T>(game: GameRules<T>, state: WorldState<T>, seat: number, name: string): { readonly ok: true; readonly definition: MoveDefinition } | Refusal {
  return isEnded(state) ? refuse(game.world === true ? ENDED : 'This game has ended, so nothing more can happen in it.') : allowedWhilePlaying(game, state, seat, name);
}

function allowedWhilePlaying<T>(game: GameRules<T>, state: State<T>, seat: number, name: string): { readonly ok: true; readonly definition: MoveDefinition } | Refusal {
  if (!Object.hasOwn(game.moves, name)) return refuse(`This game has no move named "${name}".`);
  const definition = definitionOf(game.moves[name] as Move<unknown>);
  const { label, when } = definition.options;
  if (!inPhase(game, definition, state)) return refuse(`${label} is not part of this phase of the game.`);
  const seats = seatsOf(state as State<unknown>).length;
  if (!whoOf(name, definition, state as State<unknown>, seats).includes(seat)) return refuse(`${label} is not yours to make now.`);
  const waiting = waitingIn(game, state);
  if (waiting !== null && paused(waiting, definition)) return refuse(`The game is waiting on ${waiting.label}.`);
  const allowed = when?.({ state: state.data, seat, seats }) ?? true;
  return allowed === true ? { ok: true, definition } : refuse(allowed);
}

export function walk<T>(game: GameRules<T>, state: State<T>, submission: Omit<Submission, 'step'>, prefetch?: (loads: Loads<unknown>) => void): Walked {
  const allowed = allowedMove(game, state, submission.seat, submission.move);
  return allowed.ok ? walkAllowed(allowed.definition, state, submission, prefetch) : allowed;
}

function walkAllowed<T>(definition: MoveDefinition, state: State<T>, submission: Omit<Submission, 'step'>, prefetch?: (loads: Loads<unknown>) => void): Walked {
  const { seat, move: name, picks: submitted } = submission;
  const stray = Object.keys(submitted).find((pick) => !definition.stages.some((stage) => stage.name === pick));
  if (stray !== undefined) return refuse(`${definition.options.label} has no pick named ${stray}.`);
  const picks: Record<string, unknown> = {};
  const seats = seatsOf(state as State<unknown>).length;
  const hinted = (at: number) => {
    if (prefetch !== undefined) for (const hint of definition.hints) if (hint.at === at) prefetch(hint.loads({ state: state.data, seat, seats, picks }));
  };
  for (const [at, stage] of definition.stages.entries()) {
    hinted(at);
    const spec = specOf(name, seat, stage, { state: state.data, seat, seats, picks });
    if (!Object.hasOwn(submitted, stage.name)) {
      return { ok: true, picks, definition, next: { name: stage.name, ...(stage.prompt === undefined ? {} : { prompt: stage.prompt }), ...spec } };
    }
    const picked = kindOf(spec).pick(stage.name, spec, submitted[stage.name]);
    if (!picked.ok) return picked;
    picks[stage.name] = picked.value;
  }
  hinted(definition.stages.length);
  const verdict = definition.checks.map((check) => check({ state: state.data, seat, seats, picks })).find((result) => result !== true);
  return verdict === undefined ? { ok: true, picks, definition, next: null } : refuse(verdict);
}

/** The next pick a move needs after the picks so far, or null when the move is ready to submit. */
export function nextPick<T>(game: GameRules<T>, state: State<T>, partial: Omit<Submission, 'step'>): { readonly ok: true; readonly next: PickOffer | null } | { readonly ok: false; readonly reason: string } {
  return pure(`Move "${partial.move}"`, () => {
    const noSeat = seatRefusal(state, partial.seat, 'game');
    if (noSeat !== undefined) return { ok: false as const, reason: noSeat };
    const walked = walk(game, state, partial);
    return walked.ok ? { ok: true as const, next: walked.next } : walked;
  });
}

/** Make a move: refused unless it is one of the seat's legal moves now, then applied and followed by `after`. */
export function play<T, E>(game: GameRules<T, Views, unknown, unknown, E>, state: State<T>, submission: Submission): Played<T, E> {
  return pure(`Move "${submission.move}"`, () => playOnce(game, state, submission, undefined));
}

export type Timed<T, E> = (Extract<Played<T, E>, { readonly ok: true }> & { readonly wakes: Wakes }) | { readonly ok: false; readonly reason: string };

export function playAt<T, E>(game: GameRules<T, Views, unknown, unknown, E>, state: State<T>, submission: Submission, now: number): Timed<T, E> {
  return pure(`Move "${submission.move}"`, () => playOnce(game, state, submission, now) as Timed<T, E>);
}

function playOnce<T, E>(game: GameRules<T, Views, unknown, unknown, E>, state: State<T>, submission: Submission, now: number | undefined): Played<T, E> | Timed<T, E> {
  const { seat } = submission;
  const noSeat = seatRefusal(state, seat, 'game');
  if (noSeat !== undefined) return { ok: false, reason: noSeat };
  if (submission.step !== state.steps[seat]) return { ok: false, reason: 'This move was made against an earlier step of the game. Look at the board again and choose again.' };
  const walked = walk(game, state, submission);
  if (!walked.ok) return walked;
  if (walked.next) return { ok: false, reason: `${walked.definition.options.label} needs a pick for ${walked.next.name}.` };
  const { effect, reaction, options } = walked.definition;
  return timing(game, now, (clock) => {
    const moved = made(
      game,
      state,
      { seat, move: submission.move, picks: walked.picks, ...irreversibleOf(walked.definition, { state: state.data, seat, seats: seatsOf(state as State<unknown>).length, picks: walked.picks }) },
      (draft, tools) => effect(joined({ draft: draft as Draft<unknown>, seat, picks: walked.picks }, tools)),
      clock,
    );
    if (reaction !== undefined) checkAnswered(game, reaction, options.label, seat, moved);
    return moved;
  });
}

function checkAnswered<T>(game: GameRules<T>, reaction: ReactionOptions<unknown>, label: string, seat: number, moved: Settled<T>): void {
  if (isEnded(moved.state) || moved.changes.some(({ path }) => path[0] === 'data')) return;
  const asked = reaction.asks(moved.state.data, seatsOf(moved.state as State<unknown>).length) ?? [];
  if (!(typeof asked === 'number' ? [asked] : asked).includes(seat)) return;
  throw new Error(`${game.name}: ${label} answers ${reaction.label} but changed nothing, so ${reaction.label} still asks seat ${seat} and the table would wait on it forever. Make every answer change the state so that asks stops naming the seat.`);
}

// A world's clock is made inside each run, so the purity check compares the wakes too. Without a time, a world's clock refuses to be read.
function timing<R extends object>(game: Pick<GameRules<unknown>, 'name' | 'world' | 'wakes'>, now: number | undefined, run: (clock: AnyClock | undefined) => R): R | (R & { readonly wakes: Wakes }) | Refusal {
  const clock = now !== undefined || game.world === true ? clocked(game, now) : undefined;
  try {
    const done = run(clock?.tools);
    return now === undefined ? done : { ...done, wakes: clock!.wakes() };
  } catch (error) {
    if (error instanceof WakeRefused || error instanceof CarryRefused) return refuse(error.message);
    throw error;
  }
}

const SILENT: Effects<unknown> = { emit: () => {}, log: () => {} };

// No draft and no record: a search throws its copies away, and tracking cost a hundred times more in the spike.
export function playInPlace<T>(game: GameRules<T>, state: State<T>, choice: Omit<Submission, 'step'>, tools: Tools): void {
  const draft = state.data as Draft<T>;
  // A pick may be an object in the state, which play's draft copies before the move changes it; here a copy of the picks does that.
  const close = ending(game as GameRules<unknown>, tools.seats);
  const lent = { ...tools, ...SILENT, ...close.tools };
  definitionOf(game.moves[choice.move] as Move<unknown>).effect({ draft: draft as Draft<unknown>, seat: choice.seat, picks: structuredClone(choice.picks) as Record<string, unknown>, ...lent });
  if (close.goesOn) goOn(game, draft, lent);
  close.mark(state);
}

// The platform makes its moves as seat 0, which no seat's undo ever reaches.
export function made<T, E>(
  game: GameRules<T, Views, unknown, unknown, E>,
  state: State<T>,
  row: Pick<UndoRow, 'seat' | 'move' | 'picks' | 'irreversible'>,
  effect: (draft: Draft<T>, tools: Tools & Effects<E> & TableEnd & WorldEnd) => void,
  clock?: AnyClock,
): Extract<Played<T, E>, { ok: true }> {
  const { effects, told } = telling<E>(state as State<unknown>);
  const close = ending(game as GameRules<unknown>, seatsOf(state as State<unknown>).length);
  const moved = edit(state, (draft, tools) => {
    const lent = joined({ ...tools, ...effects, ...close.tools }, clock ?? {});
    effect(draft, lent);
    if (close.goesOn) goOn(game, draft, lent);
  });
  const done = close.settled(moved.state, moved.changes);
  const { raised, over, ...settled } = settle(game, state, done.state, done.changes, row.seat);
  if (game.carry !== undefined && over) carriedNow(game, settled.state);
  return { ok: true, ...settled, ...told, undo: { ...row, nextId: state.nextId, inverses: moved.inverses.filter((change) => change.path[0] === 'data'), raised, ...fenceOf(game, state, settled, raised, over, row.seat) } };
}

// A move that ends a campaign is refused when what it would carry does not fit, so no host holds an ended game it cannot carry.
function carriedNow<T>(game: GameRules<T>, state: State<T>): void {
  try {
    carriedOut(game.name, game.carry as Carry<unknown, unknown, unknown>, game.carry!.of(state.data), Object.keys(state.steps).length);
  } catch (error) {
    throw new CarryRefused((error as Error).message);
  }
}

function irreversibleOf(definition: MoveDefinition, context: AnyContext): Pick<UndoRow, 'irreversible'> {
  const given = definition.irreversible ?? definition.options.irreversible;
  const irreversible = typeof given === 'function' ? given(context) : given;
  return irreversible === undefined ? {} : { irreversible };
}

// What later moves may have built on, so nothing before it can be taken back: a draw, a reveal, a change to another seat's moves, or the end of the game.
function fenceOf<T>(game: GameRules<T>, before: State<T>, after: Settled<T>, raised: readonly number[], over: boolean, seat: number): Pick<UndoRow, 'fence'> {
  if (after.changes.some((change) => change.path[0] === 'random')) return { fence: 'Your last move led to a random draw, so it cannot be taken back.' };
  if (revealed(game.schema, before, after.state, after.changes)) return { fence: 'Your last move showed hidden information, so it cannot be taken back.' };
  if (raised.some((other) => other !== seat)) return { fence: 'Your last move changed what another player may do, so it cannot be taken back.' };
  if (over) return { fence: 'Your last move ended the game, so it cannot be taken back.' };
  return {};
}

// Steps only ever go up, so a submission made before a move or an undo never matches again; a world raises only the mover's, as its host does.
export function settle<T>(game: GameRules<T>, before: State<T>, after: State<T>, changes: readonly Change[], seat: number): Settled<T> & { readonly raised: readonly number[]; readonly over: boolean } {
  const raised = game.world === true ? (isSeat(before, seat) ? [seat] : []) : tableRaised(game, before, after, seat);
  const raises: Change[] = raised.map((other) => ({ op: 'set', path: ['steps', String(other)], value: after.steps[other]! + 1 }));
  return { raised, over: isEnded(after), state: applyChanges(after, raises), changes: [...changes, ...raises] };
}

function tableRaised<T>(game: GameRules<T>, before: State<T>, after: State<T>, seat: number): number[] {
  const was = listOffers(game, before);
  const now = listOffers(game, after);
  checkGoesOn(game, after, now);
  return seatsOf(before as State<unknown>).filter((other) => other === seat || key(was[other]!.moves) !== key(now[other]!.moves));
}
