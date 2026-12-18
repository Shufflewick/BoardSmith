import { SeededRandom } from '../utils/random.js';

/**
 * A value that survives JSON unchanged, which an input must, since it travels to every
 * browser through the relay. It comes from players' browsers, so the game's step checks it
 * (a whole number in range, a known command) before acting on it.
 */
export type InputValue = null | boolean | number | string | readonly InputValue[] | { readonly [key: string]: InputValue };

/** Whole-number draws, so a real-time game never needs a fraction to use randomness. */
export interface WholeRandom {
  /** A whole number from 0 to `max - 1`. Throws unless `max` is a whole number of at least 1. */
  int(max: number): number;
}

export interface RealtimeSetup {
  /** How many seats play, numbered 1 to `seats`. */
  readonly seats: number;
  /** Drawn from the shared seed, which every browser holds: use it only for what hides nothing. */
  readonly publicRandom: WholeRandom;
}

export interface RealtimeStep<Input extends InputValue> {
  /** This step's input from each seat that sent one, by seat number. A seat with no input this step is absent. */
  readonly inputs: ReadonlyMap<number, Input>;
  /** Drawn from the shared seed, which every browser holds: use it only for what hides nothing. */
  readonly publicRandom: WholeRandom;
  /**
   * Drawn from the number the relay sent with this step, which no browser knows before the step
   * arrives. Draw anything that must not be known early (a board, a card) from it, on the step that reveals it.
   */
  readonly revealRandom: WholeRandom;
}

/** What `botInput` knows besides the state: the seat it plays and its own draws. */
export interface RealtimeBot {
  readonly seat: number;
  /** Drawn from the shared seed, this step and its relay number, apart for each bot seat, so every browser draws the same. */
  readonly random: WholeRandom;
}

/** How a match ended: the seats that won, several for a tie, none when nobody won; or a draw, which is not a loss for everyone. */
export type RealtimeOutcome = { readonly winners: readonly number[] } | { readonly draw: true };

/**
 * A real-time game: a pure step function over the game's own state. The next state comes
 * only from the current state and that step's inputs, so every browser running the same
 * steps holds the same state. `Input` is the game's own per-seat, per-step value; the
 * runtime carries it and never reads it. Write the game with whole-number math only
 * (`configs.realtime` in `boardsmith/eslint-plugin` enforces it).
 */
export interface RealtimeGame<State, Input extends InputValue> {
  /** The seat counts this game plays at. A host seats it within this range, and `boardsmith build` publishes it as the game's player count. */
  readonly seats: { readonly min: number; readonly max: number };
  setup(setup: RealtimeSetup): State;
  /**
   * Named start positions, each built from what `setup` gets and used in its place when a match names it, so a
   * developer can open on the position one rule needs. `step` carries on from it as usual. `boardsmith dev` lists them.
   */
  readonly scenarios?: Readonly<Record<string, (setup: RealtimeSetup) => State>>;
  step(state: State, step: RealtimeStep<Input>): State;
  /**
   * Null while the match plays, or how it ended, derived from the state alone. Once it names an outcome the match
   * takes no more steps, so the result stands. A game that never ends returns null.
   * The page shows the result, and a host that frames the page hears it, so it can offer the players another match.
   */
  outcome(state: State): RealtimeOutcome | null;
  /**
   * The input a bot sends for `bot.seat` this step, or null for none, read from the state before the step. Every
   * browser runs it for every bot seat the relay names, so write it with whole-number math only, as `step` is. A
   * game without it has no bots, and a host may give it none.
   */
  botInput?(state: State, bot: RealtimeBot): Input | null;
}

/** One step as the relay sends it, and as an input log records it. */
export interface StepRecord<Input extends InputValue> {
  /** Each seat's input for this step, keyed by seat number. A seat that sent nothing is left out. */
  readonly inputs: { readonly [seat: number]: Input };
  /** Every seat a bot plays this step, in seat order, so a replay from any step needs no earlier record. Left out when no bot plays. */
  readonly bots?: readonly number[];
  /** A fresh random whole number from 0 to 2^32 - 1, drawn by the relay for this step. */
  readonly reveal: number;
}

/**
 * Everything needed to play a real-time game again: its seed, its seat count and every step in order, from setup or,
 * when `base` is set, from the state after step `base.step`.
 */
export interface InputLog<Input extends InputValue> {
  readonly seed: string;
  readonly seats: number;
  /** The scenario the match started from, left out for setup. */
  readonly scenario?: string;
  readonly base?: { readonly step: number; readonly state: unknown };
  readonly steps: readonly StepRecord<Input>[];
}

/** One past the largest relay number a step may carry. */
export const REVEAL_LIMIT = 2 ** 32;

function wholeRandom(key: readonly unknown[]): WholeRandom {
  const random = new SeededRandom(JSON.stringify(key));
  return { int: (max) => random.nextInt(max) };
}

function checkReveal(reveal: number, index: number): void {
  if (!Number.isInteger(reveal) || reveal < 0 || reveal >= REVEAL_LIMIT) {
    throw new Error(
      `Cannot play this input log: step ${index}'s reveal must be a whole number from 0 to ${REVEAL_LIMIT - 1}, got ${reveal}.`,
    );
  }
}

function stepInputs<Input extends InputValue>(record: StepRecord<Input>, index: number, seats: number): Map<number, Input> {
  if (typeof record !== 'object' || record === null) {
    throw new Error(`Cannot play this input log: step ${index} must be an object with inputs and reveal.`);
  }
  if (typeof record.inputs !== 'object' || record.inputs === null || Array.isArray(record.inputs)) {
    throw new Error(`Cannot play this input log: step ${index}'s inputs must be an object keyed by seat number.`);
  }
  const inputs = new Map<number, Input>();
  for (const [key, input] of Object.entries(record.inputs)) {
    const seat = Number(key);
    if (!/^[1-9]\d*$/.test(key) || seat > seats) {
      throw new Error(
        `Cannot play this input log: step ${index} has an input for seat "${key}", but this game has seats 1 to ${seats}.`,
      );
    }
    inputs.set(seat, input);
  }
  return inputs;
}

// Every bot seat once, in order and within the match, so pages that read one record alike compute the same bot inputs.
function stepBots<State, Input extends InputValue>(game: RealtimeGame<State, Input>, record: StepRecord<Input>, index: number, seats: number): readonly number[] {
  const { bots } = record;
  if (bots === undefined) return [];
  if (!Array.isArray(bots) || bots.length === 0) {
    throw new Error(`Cannot play this input log: step ${index}'s bots must be left out when no bot plays, or list the bot seats.`);
  }
  const inOrder = bots.every((seat, at) => Number.isInteger(seat) && seat >= 1 && seat <= seats && (at === 0 || seat > bots[at - 1]));
  if (!inOrder) {
    throw new Error(`Cannot play this input log: step ${index}'s bots must list seats from 1 to ${seats} in order, each once, got ${JSON.stringify(bots)}.`);
  }
  if (game.botInput === undefined) {
    throw new Error(`Cannot play this input log: step ${index} names bot seats ${bots.join(', ')}, but this game has no botInput, so no bot can play it.`);
  }
  const played = bots.find((seat) => Object.hasOwn(record.inputs, seat));
  if (played !== undefined) throw new Error(`Cannot play this input log: step ${index} has an input for seat ${played}, which a bot plays.`);
  return bots;
}

export interface RealtimeMatch {
  readonly seed: string;
  readonly seats: number;
  readonly scenario?: string;
}

/** The setup a match starts from: the game's own, or the scenario it names. Throws for a name the game does not declare, naming the ones it does. */
export function scenarioSetup<State, Input extends InputValue>(game: RealtimeGame<State, Input>, scenario: string | undefined): (setup: RealtimeSetup) => State {
  if (scenario === undefined) return (setup) => game.setup(setup);
  const scenarios = game.scenarios ?? {};
  // Object.hasOwn, so a name like "toString" is not found on the prototype.
  const named = Object.hasOwn(scenarios, scenario) ? scenarios[scenario] : undefined;
  if (named !== undefined) return (setup) => named(setup);
  const known = Object.keys(scenarios).map((name) => `"${name}"`).join(', ');
  throw new Error(
    `This game has no scenario named "${scenario}". ` +
      (known ? `Its scenarios are ${known}; start one of those.` : 'It declares no scenarios: add one to realtimeGame.scenarios.'),
  );
}

export function startState<State, Input extends InputValue>(game: RealtimeGame<State, Input>, { seed, seats, scenario }: RealtimeMatch): State {
  if (typeof seed !== 'string') {
    throw new Error(`Cannot play this input log: its seed must be a string, got a ${seed === null ? 'null' : typeof seed}.`);
  }
  if (!Number.isInteger(seats) || seats < 1) {
    throw new Error(`Cannot play this input log: seats must be a whole number of at least 1, got ${seats}.`);
  }
  if (seats < game.seats.min || seats > game.seats.max) {
    throw new Error(`Cannot play this match at ${seats} seats: this game plays at ${game.seats.min} to ${game.seats.max}.`);
  }
  return scenarioSetup(game, scenario)({ seats, publicRandom: wholeRandom(['setup', seed]) });
}

// A match that has ended takes no more steps, so the result it named cannot change.
export function runStep<State, Input extends InputValue>(
  game: RealtimeGame<State, Input>,
  match: RealtimeMatch,
  state: State,
  record: StepRecord<Input>,
  index: number,
): State {
  const { seed, seats } = match;
  const inputs = stepInputs<Input>(record, index, seats);
  const bots = stepBots(game, record, index, seats);
  checkReveal(record.reveal, index);
  if (outcomeOf(game, match, state) !== null) return state;
  // Every bot reads the state before the step, so no bot sees another's input for it.
  for (const seat of bots) {
    const input = game.botInput!(state, { seat, random: wholeRandom(['bot', seed, index, seat, record.reveal]) });
    if (input !== null) inputs.set(seat, input);
  }
  // In seat order, as the record's keys give it, since a game may settle a contest by which input it reads first.
  return game.step(state, {
    inputs: new Map([...inputs].sort(([a], [b]) => a - b)),
    publicRandom: wholeRandom(['public', seed, index]),
    revealRandom: wholeRandom(['reveal', seed, index, record.reveal]),
  });
}

export function outcomeOf<State, Input extends InputValue>(game: RealtimeGame<State, Input>, { seats }: RealtimeMatch, state: State): RealtimeOutcome | null {
  const outcome = game.outcome(state);
  if (outcome === null) return null;
  const { winners, draw } = (typeof outcome === 'object' ? outcome : {}) as { winners?: unknown; draw?: unknown };
  const isSeat = (winner: unknown) => Number.isInteger(winner) && (winner as number) >= 1 && (winner as number) <= seats;
  if (draw === true && winners === undefined) return { draw: true };
  if (draw !== undefined || !Array.isArray(winners) || !winners.every(isSeat) || new Set(winners).size !== winners.length) {
    throw new Error(
      `realtimeGame.outcome must return null while the match plays, or once it ends { winners }, each winner a seat from 1 to ${seats} named once ` +
        `(none when nobody wins), or { draw: true } for a draw, but it returned ${JSON.stringify(outcome)}.`,
    );
  }
  return { winners };
}

/** Play a real-time game headless from its seed and input log, and return the state after the last step. */
export function playRealtime<State, Input extends InputValue>(game: RealtimeGame<State, Input>, log: InputLog<Input>): State {
  let state = log.base === undefined ? startState(game, log) : (log.base.state as State);
  if (!Array.isArray(log.steps)) {
    throw new Error('Cannot play this input log: its steps must be a list of steps, each with inputs and reveal.');
  }
  const first = log.base === undefined ? 0 : log.base.step + 1;
  log.steps.forEach((record, offset) => {
    state = runStep(game, log, state, record, first + offset);
  });
  return state;
}
