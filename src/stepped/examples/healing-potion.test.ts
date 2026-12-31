import { describe, expect, it } from 'vitest';
import { offers, play, start, type State, type StateOf } from '../index.js';
import { healingPotion, schema } from './healing-potion.js';

type Fight = State<StateOf<typeof schema>>;

function submitted(state: Fight, seat: number, move: string, picks: Record<string, unknown> = {}): Fight {
  const result = play(healingPotion, state, { seat, move, picks, step: state.steps[seat]! });
  if (!result.ok) throw new Error(result.reason);
  return result.state;
}

const moves = (state: Fight, seat: number) => offers(healingPotion, state)[seat]!.moves.map(({ move, available, ...rest }) => ({ move, available, ...('reason' in rest ? { reason: rest.reason } : {}) }));

describe("A Healing Potion, a reaction out of turn", () => {
  const first = start(healingPotion, { seed: 'potion', seats: 3 }).state;

  it('asks the dying fighter’s own seat first, out of turn, and pauses every other move with the reason', () => {
    const hit = submitted(first, 1, 'attack', { target: 'r2' });
    expect(hit.data.fighters.r2!.health).toBe(0);
    expect(moves(hit, 2)).toEqual([
      { move: 'usePotion', available: true },
      { move: 'declinePotion', available: true },
    ]);
    expect(moves(hit, 1)).toEqual([
      { move: 'attack', available: false, reason: 'Waiting on a Healing Potion.' },
      { move: 'endTurn', available: false, reason: 'Waiting on a Healing Potion.' },
    ]);
    expect(moves(hit, 3)).toEqual([]);
    expect(play(healingPotion, hit, { seat: 1, move: 'endTurn', picks: {}, step: hit.steps[1]! })).toEqual({ ok: false, reason: 'The game is waiting on a Healing Potion.' });
    expect(play(healingPotion, hit, { seat: 3, move: 'usePotion', picks: {}, step: hit.steps[3]! })).toEqual({ ok: false, reason: 'Use a Healing Potion is not yours to make now.' });
  });

  it('returns play to where it was once answered, though the rules never wrote down where that was', () => {
    const saved = submitted(submitted(first, 1, 'attack', { target: 'r2' }), 2, 'usePotion');
    expect(saved.data.fighters.r2).toMatchObject({ health: 1, potion: false });
    expect(saved.data.dying).toEqual([]);
    expect(moves(saved, 1)).toEqual(moves(first, 1));
    expect(play(healingPotion, saved, { seat: 1, move: 'endTurn', picks: {}, step: first.steps[1]! })).toMatchObject({ ok: false });
  });

  it('asks the next seat when one declines, and nothing else goes on until the last answer', () => {
    const lastAttack = submitted(submitted(first, 1, 'attack', { target: 'r3' }), 1, 'attack', { target: 'r2' });
    expect(lastAttack.data).toMatchObject({ attacks: 0, turn: 1 });
    const declined = submitted(lastAttack, 2, 'declinePotion');
    expect(moves(declined, 2)).toEqual([]);
    expect(moves(declined, 3).map(({ move }) => move)).toEqual(['usePotion', 'declinePotion']);
    expect(declined.data.turn).toBe(1);
    const saved = submitted(declined, 3, 'usePotion');
    expect(saved.data.fighters.r3).toMatchObject({ potion: false });
    expect(saved.data.fighters.r2).toMatchObject({ health: 1, potion: true });
    expect(saved.data).toMatchObject({ turn: 2, attacks: 2 });
  });

  it('buries the fighter when every seat asked declines', () => {
    const hit = submitted(first, 1, 'attack', { target: 'r2' });
    const buried = submitted(submitted(hit, 2, 'declinePotion'), 3, 'declinePotion');
    expect(buried.data.fighters.r2).toBeUndefined();
    expect(buried.data.buried).toEqual(['r2']);
    expect(moves(buried, 1)).toEqual(moves(first, 1));
  });
});
