import { describe, expect, expectTypeOf, it } from 'vitest';
import { addressedTo } from '../index.js';
import { checkHostedWorld, world } from '../testing.js';
import { notes, NOTES_KEPT, REMIND_MS } from './notes.js';

describe("example-mud's notes as a world, with arrive, depart and leave", () => {
  it('keeps a note told live, and one left while away, until the recipient arrives and reads both', () => {
    const hall = world(notes);
    hall.arrive(2);
    const live = hall.play(1, 'note', { to: 2, text: 'Meet me in the cellar.' });
    expect(addressedTo(live.log, 2)).toEqual(['Seat 1 left you a note: Meet me in the cellar.']);
    expect(addressedTo(live.log, 3)).toEqual([]);
    expect(hall.partitions['boxes/2']).toEqual([{ from: 1, text: 'Meet me in the cellar.' }]);

    const dozed = hall.depart(2);
    expect(addressedTo(dozed.log, 1)).toEqual(['Seat 2 dozes off where they stand.']);
    expect(addressedTo(dozed.log, 2)).toEqual([]);
    hall.play(3, 'note', { to: 2, text: 'Bring a lamp.' });

    const woke = hall.arrive(2);
    expect(addressedTo(woke.log, 2)).toEqual(['You wake and find 2 notes waiting.', 'You read a note from Seat 1: Meet me in the cellar.', 'You read a note from Seat 3: Bring a lamp.']);
    expect(addressedTo(woke.log, 1)).toEqual([]);
    expect(hall.partitions).not.toHaveProperty('boxes/2');
  });

  it("writes to a box the writer does not see, and to one that does not exist yet, by loading it and running again", () => {
    const hall = world(notes);
    expect(hall.play(1, 'note', { to: 2, text: 'first' }).runs).toBe(2);
    expect(hall.play(3, 'note', { to: 2, text: 'second' }).runs).toBe(2);
    expect(hall.partitions['boxes/2']).toEqual([
      { from: 1, text: 'first' },
      { from: 3, text: 'second' },
    ]);
  });

  it('drops the oldest note from a full box', () => {
    const hall = world(notes);
    for (let n = 1; n <= NOTES_KEPT + 1; n += 1) hall.play(1, 'note', { to: 2, text: `note ${n}` });
    expect((hall.partitions['boxes/2'] as readonly { text: string }[]).map(({ text }) => text)).toEqual(Array.from({ length: NOTES_KEPT }, (_, i) => `note ${i + 2}`));
  });

  it('shows a seat with no box yet its view, with nothing of its own in it', () => {
    const hall = world(notes);
    expect(hall.view(2).data).toEqual({ boxes: {} });
    hall.play(1, 'note', { to: 2, text: 'hello' });
    expect(hall.view(2).data).toEqual({ boxes: { mine: [{ from: 1, text: 'hello' }] } });
    expect(hall.view(1).data).toEqual({ boxes: {} });
    expectTypeOf(hall.view(2).data.boxes.mine).toEqualTypeOf<readonly { readonly from: number; readonly text: string }[] | undefined>();
  });

  it("empties a seat that is given up and takes back its wakes, before its chair goes to anyone else", () => {
    const hall = world(notes);
    hall.play(1, 'note', { to: 2, text: 'for whoever sits here' });
    hall.play(2, 'remind');
    hall.play(3, 'remind');
    hall.leave(2);
    expect(hall.partitions).not.toHaveProperty('boxes/2');
    expect(hall.wakes.map(({ key }) => key)).toEqual(['remind:3']);
    expect(hall.advance(REMIND_MS).map(({ key }) => key)).toEqual(['remind:3']);
  });

  it('never offers a seat arrive, depart or leave, and refuses one submitted as a move', () => {
    const hall = world(notes);
    expect(hall.offers(1).moves.map(({ move }) => move)).toEqual(['note', 'remind']);
    // @ts-expect-error a presence handler is not a move
    expect(hall.refusal(1, 'arrive')).toMatch(/arrive/);
  });

  it('passes the checks boardsmith test runs on every world', () => {
    expect(checkHostedWorld(notes, { games: 1, moves: 40 }).positions).toBeGreaterThan(0);
  });
});
