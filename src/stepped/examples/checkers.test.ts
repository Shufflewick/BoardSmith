import { describe, expect, it } from 'vitest';
import { canUndo, nextPick, offers, play, start, undo, type State, type StateOf, type UndoRow } from '../index.js';
import { checkers, schema } from './checkers.js';
import recorded from './checkers.recorded.json';
import { table } from '../testing.js';

type Checkers = StateOf<typeof schema>;

interface Recorded {
  readonly seat: number;
  readonly move: 'move' | 'endTurn';
  readonly from?: string;
  readonly to?: string;
  readonly board: string;
  readonly outcome: { kind: 'win'; winnerSeat: number } | { kind: 'draw'; reason: string } | null;
}

function board(state: State<Checkers>): string {
  const at = new Map(Object.values(state.data.pieces).map((p) => [p.square, p.seat === 1 ? (p.king ? 'R' : 'r') : p.king ? 'B' : 'b']));
  let text = '';
  for (let row = 0; row < 8; row += 1) for (let col = (row + 1) % 2; col < 8; col += 2) text += at.get(`${String.fromCharCode(97 + col)}${8 - row}`) ?? '.';
  return text;
}

interface Played {
  readonly seat: number;
  readonly move: 'move' | 'endTurn';
  readonly from?: string;
  readonly path?: string[];
  readonly last: Recorded;
}

// The current engine records each hop of a multi-jump as its own move; here a multi-jump is one move.
function joined(moves: readonly Recorded[]): Played[] {
  const played: Played[] = [];
  for (const entry of moves) {
    const open = played.at(-1);
    if (entry.move === 'move' && open?.move === 'move' && open.seat === entry.seat && open.last.to === entry.from) {
      played[played.length - 1] = { ...open, path: [...open.path!, entry.to!], last: entry };
    } else played.push({ seat: entry.seat, move: entry.move, ...(entry.move === 'move' ? { from: entry.from!, path: [entry.to!] } : {}), last: entry });
  }
  return played;
}

const picksFor = (state: State<Checkers>, entry: Played) =>
  entry.move === 'move' ? { piece: Object.keys(state.data.pieces).find((id) => state.data.pieces[id]!.square === entry.from), path: entry.path } : {};

function submitted(state: State<Checkers>, seat: number, move: string, picks: Record<string, unknown> = {}): State<Checkers> {
  const result = play(checkers, state, { seat, move, picks, step: state.steps[seat]! });
  if (!result.ok) throw new Error(result.reason);
  return result.state;
}

describe('checkers on plain-data state', () => {
  it.each((recorded.games as { seed: number; moves: Recorded[] }[]).map((game) => [game.seed, game.moves] as const))(
    'replays recorded game %i to the same position after every move as the current engine',
    (_seed, moves) => {
      let state = start(checkers, { seed: 'checkers', seats: 2 }).state;
      for (const [ply, entry] of joined(moves).entries()) {
        state = submitted(state, entry.seat, entry.move, picksFor(state, entry));
        const { outcome: recorded, board: expected } = entry.last;
        const outcome = recorded === null ? null : recorded.kind === 'win' ? { kind: 'win', winner: recorded.winnerSeat } : recorded;
        expect({ ply, board: board(state), outcome: state.data.outcome }).toEqual({ ply, board: expected, outcome });
      }
      expect(offers(checkers, state)).toEqual({ 1: { step: state.steps[1], moves: [] }, 2: { step: state.steps[2], moves: [] } });
    },
  );

  it('takes back every move of a recorded game within its turn to the exact earlier position, and no ended turn', () => {
    const [first] = recorded.games as { moves: Recorded[] }[];
    let state = start(checkers, { seed: 'checkers', seats: 2 }).state;
    let rows: UndoRow[] = [];
    for (const entry of joined(first!.moves)) {
      const result = play(checkers, state, { seat: entry.seat, move: entry.move, picks: picksFor(state, entry), step: state.steps[entry.seat]! });
      if (!result.ok) throw new Error(result.reason);
      if (entry.move === 'endTurn') {
        expect(canUndo(checkers, result.state, [...rows, result.undo], entry.seat)).toMatch(/changed what another player may do|ended the game/);
      } else {
        const taken = undo(checkers, result.state, [...rows, result.undo], { seat: entry.seat, step: result.state.steps[entry.seat]! });
        if (!taken.ok) throw new Error(taken.reason);
        expect(taken.state.data).toEqual(state.data);
      }
      state = result.state;
      rows = [...rows, result.undo];
    }
    expect(canUndo(checkers, state, rows, first!.moves.at(-1)!.seat)).toBe('Your last move ended the game, so it cannot be taken back.');
  });

  it('offers a multi-jump as one move, with every hop of each way it can go', () => {
    const game = table(checkers, {
      seats: 2,
      data: {
        pieces: { a: { seat: 1, king: false, square: 'c7' }, b: { seat: 2, king: false, square: 'd6' }, c: { seat: 2, king: false, square: 'd4' }, d: { seat: 2, king: false, square: 'f4' } },
        turn: 1,
        moved: false,
        outcome: null,
        pliesSinceProgress: 0,
        positions: {},
      },
    });
    expect(nextPick(checkers, game.state, { seat: 1, move: 'move', picks: { piece: 'a' } })).toMatchObject({ ok: true, next: { name: 'path', options: [['e5', 'c3'], ['e5', 'g3']] } });
    game.play(1, 'move', { piece: 'a', path: ['e5', 'g3'] });
    expect(game.data.pieces).toEqual({ a: { seat: 1, king: false, square: 'g3' }, c: { seat: 2, king: false, square: 'd4' } });
  });

  it('draws when the same position comes round a third time', () => {
    const game = table(checkers, {
      seats: 2,
      data: { pieces: { a: { seat: 1, king: true, square: 'b8' }, b: { seat: 2, king: true, square: 'g1' } }, turn: 1, moved: false, outcome: null, pliesSinceProgress: 0, positions: {} },
    });
    const circuits: Record<number, [string, string, string, string]> = { 1: ['a7', 'b6', 'c7', 'b8'], 2: ['h2', 'g3', 'f2', 'g1'] };
    for (let ply = 0; game.data.outcome === null; ply += 1) {
      const seat = game.data.turn;
      game.play(seat, 'move', { piece: seat === 1 ? 'a' : 'b', path: [circuits[seat]![Math.floor(ply / 2) % 4]!] });
      game.play(seat, 'endTurn');
    }
    expect(game.data.outcome).toEqual({ kind: 'draw', reason: 'threefold-repetition' });
    expect(game.result()).toEqual({ draw: true });
  });

  it('tells the host the seat that took the last piece won', () => {
    const game = table(checkers, {
      seats: 2,
      data: { pieces: { a: { seat: 1, king: false, square: 'c7' }, b: { seat: 2, king: false, square: 'd6' } }, turn: 1, moved: false, outcome: null, pliesSinceProgress: 0, positions: {} },
    });
    game.play(1, 'move', { piece: 'a', path: ['e5'] });
    expect(() => game.result()).toThrow('Checkers has not ended, so it has no result yet.');
    game.play(1, 'endTurn');
    expect(game.result()).toEqual({ winners: [1] });
  });
});
