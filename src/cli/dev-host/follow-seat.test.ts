import { describe, expect, it } from 'vitest';
import { followedSeat } from './follow-seat.js';

describe('the seat a dev tab following whose turn it is plays', () => {
  it('opens on the seat the game awaits first, as when the second seat moves first', () => {
    expect(followedSeat({ seats: 2, bots: [], awaiting: [2] }, null)).toBe(2);
  });

  it('opens on the first seat no bot plays when the bot moves first, and stays there while the bot thinks', () => {
    expect(followedSeat({ seats: 2, bots: [1], awaiting: [1] }, null)).toBe(2);
    expect(followedSeat({ seats: 2, bots: [1], awaiting: [1] }, 2)).toBe(2);
  });

  it('moves to the seat whose turn it is, and keeps its seat while the game still awaits it', () => {
    expect(followedSeat({ seats: 3, bots: [], awaiting: [3] }, 1)).toBe(3);
    expect(followedSeat({ seats: 3, bots: [], awaiting: [1, 3] }, 3)).toBe(3);
  });

  it("keeps its seat when the game awaits nobody, as once it has ended, but never holds a bot's seat", () => {
    expect(followedSeat({ seats: 2, bots: [], awaiting: [] }, 2)).toBe(2);
    expect(followedSeat({ seats: 3, bots: [1, 2], awaiting: [] }, 1)).toBe(3);
  });

  it('leaves a seat the table no longer has, as after dealing with fewer players', () => {
    expect(followedSeat({ seats: 2, bots: [], awaiting: [] }, 4)).toBe(1);
  });
});
