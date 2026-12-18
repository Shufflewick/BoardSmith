import { describe, expect, it } from 'vitest';
import { canUndo, createState, offers, play, start, undo, type State, type StateOf, type UndoRow } from '../index.js';
import { checkers, schema } from './checkers.js';
import recorded from './checkers.recorded.json';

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
      for (const [ply, entry] of moves.entries()) {
        const picks = entry.move === 'move' ? { piece: Object.keys(state.data.pieces).find((id) => state.data.pieces[id]!.square === entry.from), to: entry.to } : {};
        state = submitted(state, entry.seat, entry.move, picks);
        const outcome = entry.outcome === null ? null : entry.outcome.kind === 'win' ? { kind: 'win', winner: entry.outcome.winnerSeat } : entry.outcome;
        expect({ ply, board: board(state), outcome: state.data.outcome }).toEqual({ ply, board: entry.board, outcome });
      }
      expect(offers(checkers, state)).toEqual({ 1: { step: state.steps[1], moves: [] }, 2: { step: state.steps[2], moves: [] } });
    },
  );

  it('takes back every move of a recorded game within its turn to the exact earlier position, and no ended turn', () => {
    const [first] = recorded.games as { moves: Recorded[] }[];
    let state = start(checkers, { seed: 'checkers', seats: 2 }).state;
    let rows: UndoRow[] = [];
    for (const entry of first!.moves) {
      const picks = entry.move === 'move' ? { piece: Object.keys(state.data.pieces).find((id) => state.data.pieces[id]!.square === entry.from), to: entry.to } : {};
      const result = play(checkers, state, { seat: entry.seat, move: entry.move, picks, step: state.steps[entry.seat]! });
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

  it('draws when the same position comes round a third time', () => {
    let state = createState({
      schema,
      seed: 'kings',
      seats: 2,
      setup: () => ({
        pieces: { a: { seat: 1, king: true, square: 'b8' }, b: { seat: 2, king: true, square: 'g1' } },
        turn: 1,
        continuing: null,
        moved: false,
        outcome: null,
        pliesSinceProgress: 0,
        positions: {},
      }),
    });
    const circuits: Record<number, [string, string, string, string]> = { 1: ['a7', 'b6', 'c7', 'b8'], 2: ['h2', 'g3', 'f2', 'g1'] };
    for (let ply = 0; state.data.outcome === null; ply += 1) {
      const seat = state.data.turn;
      const id = seat === 1 ? 'a' : 'b';
      state = submitted(submitted(state, seat, 'move', { piece: id, to: circuits[seat]![Math.floor(ply / 2) % 4] }), seat, 'endTurn');
    }
    expect(state.data.outcome).toEqual({ kind: 'draw', reason: 'threefold-repetition' });
  });
});
