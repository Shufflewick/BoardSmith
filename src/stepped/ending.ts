import { applyChanges, type Change, type Json } from './state.js';

/** Who won an ended game: the winning seats, with none when everyone lost, or a draw. */
export type GameResult = { readonly winners: readonly number[]; readonly draw?: never } | { readonly draw: true; readonly winners?: never };

/** How a table game ended: who won, or a draw, and each seat's score when the rules gave them. */
export type GameEnding = GameResult & {
  /** One finite number for every seat, keyed by seat number from 1. */
  readonly scores?: Readonly<Record<number, number>>;
};

/** What a table game's moves, `after` and work are lent to end it. */
export interface TableEnd {
  /** End the game once this run is done: no move, `after` or work runs after it, and the host is told who won. An empty `winners` means everyone lost. */
  end(ending: GameEnding): void;
}

/** What a world's moves, wake moves and presence handlers are lent to end it. */
export interface WorldEnd {
  /** End the world once this run is done: no move, wake or presence handler runs after it, and the host is told. A world has no winners, so it takes nothing. */
  end(): void;
}

const HOW = 'Call end({ winners: [seats] }), with an empty list when everyone lost, or end({ draw: true })';

type Asked = { readonly field: 'ended'; readonly value: true } | { readonly field: 'ending'; readonly value: GameEnding };

// `boardsmith dev` bundles rules without a type check, so what `end` is given is checked here too. The end is set once the run is done, so the draft is never frozen under it.
export function ending(game: { readonly name: string; readonly world?: true }, seats: number) {
  let asked: Asked | undefined;
  const end = (...given: readonly unknown[]): void => {
    if (game.world === true) {
      if (given.length > 0) throw new Error(`${game.name} gave end() ${JSON.stringify(given[0])}, but a world has no winners. Call end() with nothing, and keep any standings in the world's own state.`);
      asked = { field: 'ended', value: true };
      return;
    }
    if (asked !== undefined) throw new Error(`${game.name} called end() twice in one run, so it is not clear who won. Call it once, after everything that decides the winner.`);
    asked = { field: 'ending', value: checkedEnding(game.name, given[0], Array.from({ length: seats }, (_, i) => i + 1)) };
  };
  return {
    tools: { end } as TableEnd & WorldEnd,
    // Whether the steps nobody chooses still run: a world's `after` does once more, a game that has ended has none left.
    get goesOn(): boolean {
      return game.world === true || asked === undefined;
    },
    settled<S extends object>(state: S, changes: readonly Change[]): { readonly state: S; readonly changes: readonly Change[] } {
      if (asked === undefined) return { state, changes };
      const change: Change = { op: 'set', path: [asked.field], value: asked.value as Json };
      return { state: applyChanges(state, [change]), changes: [...changes, change] };
    },
    // For a bot's search, which changes its own copy of the state and records nothing.
    mark(state: object): void {
      if (asked !== undefined) Object.assign(state, { [asked.field]: asked.value });
    },
  };
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null;

function checkedEnding(name: string, given: unknown, seats: readonly number[]): GameEnding {
  const { winners, draw, scores } = isRecord(given) ? given : {};
  const scored = scores === undefined ? {} : { scores: checkedScores(name, scores, seats) };
  if (winners !== undefined && draw !== undefined) throw new Error(`${name} ended with both winners and a draw. ${HOW}, not both.`);
  if (draw === true) return { draw: true, ...scored };
  if (!Array.isArray(winners)) throw new Error(`${name} called end() without saying who won. ${HOW}.`);
  winners.forEach((seat: unknown, index) => checkWinner(name, seat, winners.indexOf(seat) !== index, seats));
  return { winners: [...(winners as number[])], ...scored };
}

function checkWinner(name: string, seat: unknown, repeated: boolean, seats: readonly number[]): void {
  if (!seats.includes(seat as number)) throw new Error(`${name} ended naming seat ${JSON.stringify(seat)} as a winner, but this game's seats are the numbers ${seats.join(', ')}. Name only seats at the table.`);
  if (repeated) throw new Error(`${name} ended naming seat ${seat as number} as a winner twice. Name each winning seat once.`);
}

function checkedScores(name: string, scores: unknown, seats: readonly number[]): Record<number, number> {
  const given = isRecord(scores) ? scores : {};
  if (Object.keys(given).length !== seats.length || !seats.every((seat) => Number.isFinite(given[seat]))) {
    throw new Error(`${name} ended with the scores ${JSON.stringify(scores)}. Give one finite number for each seat, keyed by seat: ${seats.join(', ')}.`);
  }
  return Object.fromEntries(seats.map((seat) => [seat, given[seat] as number]));
}
