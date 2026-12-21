import { describe, expect, it } from 'vitest';
import { addressedTo } from '../index.js';
import { checkHostedWorld, world } from '../testing.js';
import { campfire, EMBERS_PER_LOG, MS_PER_LOG } from './campfire.js';

describe("example-rts's slow burn as a world woken by its clock", () => {
  it('settles the burn once the clock reaches it, and not before', () => {
    const camp = world(campfire);
    camp.play(1, 'kindle', { logs: 2 });
    expect(camp.wakes).toEqual([{ key: 'burn:1', at: 2 * MS_PER_LOG, move: 'settleBurn', args: { seat: 1 } }]);
    expect(camp.advance(2 * MS_PER_LOG - 1)).toEqual([]);
    expect(camp.partitions['hearth']).toBe(0);
    const [burnt, ...more] = camp.advance(1);
    expect(more).toEqual([]);
    expect(burnt).toMatchObject({ key: 'burn:1', move: 'settleBurn', now: 2 * MS_PER_LOG });
    expect(addressedTo(burnt!.log, 2)).toEqual([`Seat 1's slow burn reaches the fire and makes ${2 * EMBERS_PER_LOG} embers.`]);
    expect(camp.partitions['hearth']).toBe(2 * EMBERS_PER_LOG);
    expect(camp.wakes).toEqual([]);
  });

  it('never runs a wake its move took back', () => {
    const camp = world(campfire);
    camp.play(1, 'kindle', { logs: 3 });
    camp.play(1, 'douse');
    expect(camp.wakes).toEqual([]);
    expect(camp.advance(10 * MS_PER_LOG)).toEqual([]);
    expect(camp.partitions['holdings/1']).toEqual({ woodpile: 5, banked: 0 });
    expect(camp.partitions['hearth']).toBe(0);
  });

  it('runs wakes that fall due in one step in due order, each at its own time', () => {
    const camp = world(campfire);
    camp.play(1, 'kindle', { logs: 3 });
    camp.advance(MS_PER_LOG);
    camp.play(2, 'kindle', { logs: 1 });
    expect(camp.advance(5 * MS_PER_LOG).map(({ key, now }) => [key, now])).toEqual([
      ['burn:2', 2 * MS_PER_LOG],
      ['burn:1', 3 * MS_PER_LOG],
    ]);
  });

  it('stamps a move with the time the clock stands at', () => {
    const camp = world(campfire);
    camp.advance(1000);
    camp.play(3, 'kindle', { logs: 1 });
    expect(camp.wakes[0]!.at).toBe(1000 + MS_PER_LOG);
  });

  it('passes the checks boardsmith test runs on every world, with its clock moving', () => {
    expect(checkHostedWorld(campfire, { games: 1, moves: 60 }).positions).toBeGreaterThan(0);
  });
});
