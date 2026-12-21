import { describe, expect, it } from 'vitest';
import { addressedTo } from '../index.js';
import { checkHostedWorld, world } from '../testing.js';
import { DAY_MS, season, SEASON_MS, STEWARD } from './season.js';

const ENDED = 'This world has ended, so nothing more can happen in it.';

describe('a season world its rules end', () => {
  it('ends when its wake calls end, and its clock runs nothing after', () => {
    const run = world(season);
    run.play(STEWARD, 'open');
    run.play(2, 'score');
    expect(run.ended).toBe(false);
    const woken = Array.from({ length: 31 }, () => run.advance(DAY_MS)).flat();
    expect(woken.at(-1)!.key).toBe('close');
    expect(addressedTo(woken.at(-1)!.log, 2)).toEqual(['Thirty days have passed: the season is over.']);
    expect(run.ended).toBe(true);
    expect(run.partitions['days']).toBe(30);
    expect(run.wakes).toEqual([]);
    expect(run.advance(SEASON_MS)).toEqual([]);
  });

  it('never runs a repeating wake woken late past the end, which runs at the last time it fell due', () => {
    const run = world(season);
    run.play(STEWARD, 'open');
    expect(run.advance(SEASON_MS + DAY_MS).map(({ key, now }) => [key, now])).toEqual([['close', SEASON_MS]]);
    expect(run.partitions['days']).toBe(0);
  });

  it('offers no move once it has ended, and refuses one submitted anyway', () => {
    const run = world(season);
    run.play(STEWARD, 'open');
    run.play(STEWARD, 'call');
    expect(run.ended).toBe(true);
    expect(run.offers(2).moves).toEqual([]);
    expect(run.refusal(2, 'score')).toBe(ENDED);
    expect(run.partitions['points']).toEqual({ 1: 0, 2: 0, 3: 0 });
  });

  it('ends when a presence handler calls end, and runs no handler after', () => {
    const run = world(season);
    run.leave(2);
    expect(run.ended).toBe(false);
    run.leave(STEWARD);
    expect(run.ended).toBe(true);
    expect(() => run.arrive(3)).toThrow(`Seat 3's arrive was refused: ${ENDED}`);
  });

  it("passes boardsmith test's own world checks, which play on until it ends", () => {
    expect(checkHostedWorld(season, { games: 1, moves: 60 }).positions).toBeGreaterThan(0);
  });
});
