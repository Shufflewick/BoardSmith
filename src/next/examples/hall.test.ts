import { describe, expect, it } from 'vitest';
import { addressedTo, checkHiddenInformation } from '../index.js';
import { world } from '../testing.js';
import { hall } from './hall.js';

describe("example-mud's hall as a world, whose moves name no partitions", () => {
  it('walks a wanderer into the cellar, telling each room what it saw', () => {
    const hallWorld = world(hall);
    const walked = hallWorld.play(1, 'move', { to: 'cellar' });
    expect(addressedTo(walked.log, 2)).toEqual(['Seat 1 leaves for the cellar.']);
    expect(addressedTo(walked.log, 1)).toEqual(['Seat 1 arrives from the hall.']);
    expect(hallWorld.partitions['standing']).toMatchObject({ 1: 'cellar', 2: 'hall' });
  });

  it('shows each seat only the room it stands in', () => {
    const hallWorld = world(hall);
    hallWorld.play(1, 'move', { to: 'cellar' });
    expect(hallWorld.view(1).data.rooms.map((room) => (room.faceDown ? null : room.id))).toEqual(['cellar']);
    expect(hallWorld.view(2).data.rooms.map((room) => (room.faceDown ? null : room.id))).toEqual(['hall']);
  });

  it('lets only the room hear what is said in it, and keeps the line there', () => {
    const hallWorld = world(hall);
    hallWorld.play(1, 'move', { to: 'cellar' });
    const said = hallWorld.play(1, 'say', { line: 'Apples!' });
    expect(addressedTo(said.log, 1)).toEqual(['Seat 1 says: Apples!']);
    expect(addressedTo(said.log, 2)).toEqual([]);
    expect(hallWorld.partitions['rooms/cellar']).toMatchObject({ lines: [{ seat: 1, text: 'Apples!' }] });
  });

  it('runs each move once when the seat sees every partition it reaches', () => {
    const hallWorld = world(hall);
    expect(hallWorld.play(3, 'look').runs).toBe(1);
    expect(hallWorld.play(3, 'say', { line: 'Hello' }).runs).toBe(1);
  });

  it('loads the room a wanderer walks into, which it did not see before', () => {
    expect(world(hall).play(1, 'move', { to: 'garden' }).runs).toBe(2);
  });

  it('offers a seat only the exits of the room it stands in', () => {
    const hallWorld = world(hall);
    hallWorld.play(1, 'move', { to: 'cellar' });
    expect(hallWorld.refusal(1, 'move', { to: 'garden' })).toBe('"garden" is not one of the options for to.');
  });

  it('tells no seat anything about a room it does not stand in', () => {
    expect(checkHiddenInformation(hall, { seats: 40, seed: 'hall', games: 2, watched: 4 }).comparisons).toBeGreaterThan(0);
  });
});
