import { describe, it, expect } from 'vitest';
import { simultaneousUndoBoundary, type KeptHistory } from './utils.js';

function hist(...players: number[]): KeptHistory {
  return { actionHistory: players.map((player) => ({ player })), actionHistoryBase: 0 };
}

describe('simultaneousUndoBoundary (F-05 / SIM-02)', () => {
  it('lets the LAST actor undo its trailing own action in an [A,B,A] interleave', () => {
    const r = simultaneousUndoBoundary(hist(1, 2, 1), 3, 1);
    expect(r).toEqual({ turnStartActionIndex: 2, actionsThisTurn: 1 });
  });

  it('refuses a seat that is NOT the last actor (a co-decider acted after it)', () => {
    expect(simultaneousUndoBoundary(hist(1, 2, 1), 3, 2)).toBeUndefined();
  });

  it('rewinds the whole trailing run of a seat\'s own contiguous actions', () => {
    expect(simultaneousUndoBoundary(hist(1, 1), 2, 1)).toEqual({
      turnStartActionIndex: 0,
      actionsThisTurn: 2,
    });
  });

  it('refuses when the seat never acted in the window', () => {
    expect(simultaneousUndoBoundary(hist(2, 2), 2, 1)).toBeUndefined();
  });

  it('lets the last actor undo in a simple [A,B] case', () => {
    expect(simultaneousUndoBoundary(hist(1, 2), 2, 2)).toEqual({
      turnStartActionIndex: 1,
      actionsThisTurn: 1,
    });
  });

  it('does not reach past the moveCount window into a prior step', () => {
    expect(simultaneousUndoBoundary(hist(1, 1, 1), 1, 1)).toEqual({
      turnStartActionIndex: 2,
      actionsThisTurn: 1,
    });
  });

  it('returns undefined when moveCount is undefined or history empty', () => {
    expect(simultaneousUndoBoundary(hist(1), undefined, 1)).toBeUndefined();
    expect(simultaneousUndoBoundary(hist(), 3, 1)).toBeUndefined();
  });
});
