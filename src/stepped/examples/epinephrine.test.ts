import { describe, expect, it } from 'vitest';
import { offers, play, start, type State, type StateOf } from '../index.js';
import { epinephrine, schema } from './epinephrine.js';

type Fight = State<StateOf<typeof schema>>;

function submitted(state: Fight, seat: number, move: string, picks: Record<string, unknown> = {}): Fight {
  const result = play(epinephrine, state, { seat, move, picks, step: state.steps[seat]! });
  if (!result.ok) throw new Error(result.reason);
  return result.state;
}

const moves = (state: Fight, seat: number) => offers(epinephrine, state)[seat]!.moves.map(({ move, available, ...rest }) => ({ move, available, ...('reason' in rest ? { reason: rest.reason } : {}) }));

describe("MERC's Epinephrine Shot, a reaction out of turn", () => {
  const first = start(epinephrine, { seed: 'shot', seats: 3 }).state;

  it('asks the dying MERC’s own seat first, out of turn, and pauses every other move with the reason', () => {
    const hit = submitted(first, 1, 'attack', { target: 'r2' });
    expect(hit.data.mercs.r2!.health).toBe(0);
    expect(moves(hit, 2)).toEqual([
      { move: 'useEpinephrine', available: true },
      { move: 'declineEpinephrine', available: true },
    ]);
    expect(moves(hit, 1)).toEqual([
      { move: 'attack', available: false, reason: 'Waiting on an Epinephrine Shot.' },
      { move: 'endTurn', available: false, reason: 'Waiting on an Epinephrine Shot.' },
    ]);
    expect(moves(hit, 3)).toEqual([]);
    expect(play(epinephrine, hit, { seat: 1, move: 'endTurn', picks: {}, step: hit.steps[1]! })).toEqual({ ok: false, reason: 'The game is waiting on an Epinephrine Shot.' });
    expect(play(epinephrine, hit, { seat: 3, move: 'useEpinephrine', picks: {}, step: hit.steps[3]! })).toEqual({ ok: false, reason: 'Use an Epinephrine Shot is not yours to make now.' });
  });

  it('returns play to where it was once answered, though the rules never wrote down where that was', () => {
    const saved = submitted(submitted(first, 1, 'attack', { target: 'r2' }), 2, 'useEpinephrine');
    expect(saved.data.mercs.r2).toMatchObject({ health: 1, shot: false });
    expect(saved.data.dying).toEqual([]);
    expect(moves(saved, 1)).toEqual(moves(first, 1));
    expect(play(epinephrine, saved, { seat: 1, move: 'endTurn', picks: {}, step: first.steps[1]! })).toMatchObject({ ok: false });
  });

  it('asks the next seat when one declines, and nothing else goes on until the last answer', () => {
    const lastAttack = submitted(submitted(first, 1, 'attack', { target: 'r3' }), 1, 'attack', { target: 'r2' });
    expect(lastAttack.data).toMatchObject({ attacks: 0, turn: 1 });
    const declined = submitted(lastAttack, 2, 'declineEpinephrine');
    expect(moves(declined, 2)).toEqual([]);
    expect(moves(declined, 3).map(({ move }) => move)).toEqual(['useEpinephrine', 'declineEpinephrine']);
    expect(declined.data.turn).toBe(1);
    const saved = submitted(declined, 3, 'useEpinephrine');
    expect(saved.data.mercs.r3).toMatchObject({ shot: false });
    expect(saved.data.mercs.r2).toMatchObject({ health: 1, shot: true });
    expect(saved.data).toMatchObject({ turn: 2, attacks: 2 });
  });

  it('buries the MERC when every seat asked declines', () => {
    const hit = submitted(first, 1, 'attack', { target: 'r2' });
    const buried = submitted(submitted(hit, 2, 'declineEpinephrine'), 3, 'declineEpinephrine');
    expect(buried.data.mercs.r2).toBeUndefined();
    expect(buried.data.buried).toEqual(['r2']);
    expect(moves(buried, 1)).toEqual(moves(first, 1));
  });
});
