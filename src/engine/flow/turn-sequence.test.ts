import { describe, it, expect } from 'vitest';
import { turnSequence, orderSeatsByTurn } from './seat-activity.js';

const withFrames = (frameData: Record<string, Record<string, unknown>>) => ({
  awaitingInput: true,
  position: { frameData },
});

describe('turnSequence', () => {
  it('reads the running order an eachPlayer frame resolved', () => {
    expect(
      turnSequence(withFrames({ __frame_1: { eligibleSeats: [3, 1, 2], nextIndex: 1 } })),
    ).toEqual([3, 1, 2]);
  });

  it('reports a rotated round in the order it will be played, not seat order', () => {
    const seq = turnSequence(withFrames({ __frame_0: { eligibleSeats: [3, 4, 1, 2] } }));
    expect(seq).toEqual([3, 4, 1, 2]);
    expect(seq).not.toEqual([1, 2, 3, 4]);
  });

  it('reports a backward round backwards', () => {
    expect(turnSequence(withFrames({ __frame_0: { eligibleSeats: [4, 3, 2, 1] } }))).toEqual([
      4, 3, 2, 1,
    ]);
  });

  it('takes the INNERMOST order when eachPlayer frames nest', () => {
    expect(
      turnSequence(
        withFrames({
          __frame_0: { eligibleSeats: [1, 2, 3, 4] },
          __frame_2: { eligibleSeats: [3, 4] },
          __frame_3: { moveCount: 0 },
        }),
      ),
    ).toEqual([3, 4]);
  });

  it('returns [] when the flow has no order to report — simultaneous, or hand-rolled', () => {
    expect(
      turnSequence({
        awaitingInput: true,
        awaitingPlayers: [
          { playerIndex: 1, availableActions: ['submit'], completed: false },
          { playerIndex: 2, availableActions: ['submit'], completed: false },
        ],
        position: { frameData: { __frame_1: { moveCount: 0 } } },
      }),
    ).toEqual([]);

    expect(turnSequence({ awaitingInput: true })).toEqual([]);
    expect(turnSequence(undefined)).toEqual([]);
    expect(turnSequence(null)).toEqual([]);
  });

  it('ignores a malformed eligibleSeats rather than reporting a partial order', () => {
    expect(turnSequence(withFrames({ __frame_0: { eligibleSeats: 'nope' } }))).toEqual([]);
    expect(
      turnSequence(withFrames({ __frame_0: { eligibleSeats: [1, null, 2] } })),
    ).toEqual([1, 2]);
  });
});

describe('orderSeatsByTurn', () => {
  it('follows the sequence', () => {
    expect(orderSeatsByTurn([1, 2, 3], [3, 1, 2])).toEqual([3, 1, 2]);
  });

  it('KEEPS a seat the round filtered out — a folded player still has a row', () => {
    expect(orderSeatsByTurn([1, 2, 3, 4], [3, 1])).toEqual([3, 1, 2, 4]);
  });

  it('never lets a malformed sequence duplicate or invent a seat', () => {
    expect(orderSeatsByTurn([1, 2, 3], [2, 2, 9, 1])).toEqual([2, 1, 3]);
  });

  it('falls back to seat order when the sequence says nothing', () => {
    expect(orderSeatsByTurn([3, 1, 2], [])).toEqual([1, 2, 3]);
  });

  it('is total for every input: the result is a permutation of the seats', () => {
    const seats = [1, 2, 3, 4, 5];
    for (const seq of [[], [5], [5, 4, 3, 2, 1], [2, 2], [9, 9], [3, 1, 4]]) {
      const out = orderSeatsByTurn(seats, seq);
      expect([...out].sort((a, b) => a - b)).toEqual(seats);
    }
  });
});
