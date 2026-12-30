import { join } from 'node:path';
import type { GeneratedFile } from './project-scaffold.js';

// A whole game in one rules file, with the test kit's test beside it: what `boardsmith init` writes.
export function steppedScaffoldFiles(displayName: string): GeneratedFile[] {
  return [
    { path: join('src', 'rules', 'index.ts'), content: rulesIndex(displayName) },
    { path: join('tests', 'game.test.ts'), content: GAME_TEST },
  ];
}

const rulesIndex = (displayName: string) => `import { defineSchema, nextSeat, rulesFor, value } from '@boardsmith/engine/stepped';

// Everything the game remembers is plain data declared here; every field is saved, and each seat sees all of it.
const schema = defineSchema({
  stones: value<number>(),
  turn: value<number>(),
});

const rules = rulesFor(schema);

// One move: its picks give the board and the action panel what may be chosen, and apply says what it does.
const take = rules
  .move({ label: 'Take stones', who: (state) => state.turn })
  .number('count', ({ state }) => ({ min: 1, max: Math.min(3, state.stones) }), 'How many stones to take')
  .apply(({ draft, picks, seat, log, end }) => {
    draft.stones -= picks.count;
    log(\`Seat \${seat} took \${picks.count}.\`);
    if (draft.stones === 0) end({ winners: [seat] });
    else draft.turn = nextSeat(seat, 2);
  });

export const game = rules.game({
  name: ${JSON.stringify(displayName)},
  players: { min: 2, max: 2 },
  setup: () => ({ stones: 15, turn: 1 }),
  moves: { take },
});
`;

const GAME_TEST = `import { describe, expect, it } from 'vitest';
import { play, start } from '@boardsmith/engine/stepped';
import { table } from '@boardsmith/engine/stepped/testing';
import { game } from '../src/rules/index.js';

describe('the game', () => {
  it('is played by two players', () => {
    expect(() => table(game, { seats: 3 })).toThrow(/played by 2 players/);
  });

  it('starts with fifteen stones and seat 1 to move', () => {
    expect(table(game, { seats: 2 }).data).toEqual({ stones: 15, turn: 1 });
  });

  it('passes the turn back and forth', () => {
    const played = table(game, { seats: 2 });
    played.play(1, 'take', { count: 1 });
    expect(played.data).toEqual({ stones: 14, turn: 2 });
    played.play(2, 'take', { count: 3 });
    expect(played.data).toEqual({ stones: 11, turn: 1 });
  });

  it('tells everyone how many stones a seat took', () => {
    const { state } = start(game, { seed: 'log', seats: 2 });
    const taken = play(game, state, { seat: 1, move: 'take', picks: { count: 2 }, step: 0 });
    expect(taken.ok && taken.log).toEqual([{ what: 'Seat 1 took 2.' }]);
  });

  it('lets the seat that takes the last stone win', () => {
    const played = table(game, { seats: 2, data: { stones: 2, turn: 1 } });
    played.play(1, 'take', { count: 2 });
    expect(played.result()).toEqual({ winners: [1] });
  });

  it('refuses taking no stones, or more than three', () => {
    const played = table(game, { seats: 2 });
    expect(played.refusal(1, 'take', { count: 0 })).toMatch(/./);
    expect(played.refusal(1, 'take', { count: 4 })).toMatch(/./);
  });
});
`;

// The same two files for a world: what `boardsmith init --world` writes.
export function worldScaffoldFiles(displayName: string): GeneratedFile[] {
  return [
    { path: join('src', 'rules', 'index.ts'), content: worldRulesIndex(displayName) },
    { path: join('tests', 'game.test.ts'), content: WORLD_TEST },
  ];
}

const worldRulesIndex = (displayName: string) => `import { defineSchema, perSeat, piece, value, wakes, worldRulesFor, zone } from '@boardsmith/engine/stepped';

const SEATS = 8;
const LAMP_BURNS_MS = 60_000;

const place = piece({
  exits: value<string[]>(),
  lit: value<boolean>(),
  // The seats standing here, who are the only ones to see the place.
  seenBy: value<number[]>(),
});

// A world is stored in parts, here one for each place and one for where each seat stands. A move loads only the parts it reaches.
const schema = defineSchema({
  places: zone(place, { see: 'each' }),
  at: perSeat(value<string>()),
});

// A wake is a move the clock makes, whoever is there. This one is told which place's lamp to put out.
const rules = worldRulesFor(schema, { wakes: wakes<{ burnOut: string }>() });
const everyone = Array.from({ length: SEATS }, (_, i) => i + 1);

const walk = rules
  .move({ label: 'Walk', who: () => everyone })
  .choose('to', ({ state, seat }) => state.places[state.at[seat]!]!.exits, 'Choose where to go')
  .apply(({ draft, seat, picks, log }) => {
    const from = draft.places[draft.at[seat]!]!;
    const to = draft.places[picks.to]!;
    from.seenBy = from.seenBy.filter((other) => other !== seat);
    log(\`Seat \${seat} left for the \${picks.to}.\`, { to: from.seenBy });
    to.seenBy = [...to.seenBy, seat];
    log(\`Seat \${seat} came to the \${picks.to}.\`, { to: to.seenBy });
    draft.at[seat] = picks.to;
  });

const light = rules
  .move({ label: 'Light the lamp', who: () => everyone, when: ({ state, seat }) => (state.places[state.at[seat]!]!.lit ? 'The lamp here is lit' : true) })
  .apply(({ draft, seat, now, wake, log }) => {
    const here = draft.at[seat]!;
    const { seenBy } = draft.places[here]!;
    draft.places[here]!.lit = true;
    wake(\`lamp:\${here}\`, { at: now + LAMP_BURNS_MS, move: 'burnOut', args: here });
    log(\`Seat \${seat} lit the lamp.\`, { to: seenBy });
  });

const burnOut = rules.wake({
  // A wake waits in storage until it is due, so what comes back is checked.
  args: (stored) => {
    if (typeof stored === 'string') return stored;
    throw new Error(\`A lamp burns out at a named place, not at \${JSON.stringify(stored)}.\`);
  },
  apply: ({ draft, args, log }) => {
    const { seenBy } = draft.places[args]!;
    draft.places[args]!.lit = false;
    log('The lamp went out.', { to: seenBy });
  },
});

export const game = rules.world({
  name: ${JSON.stringify(displayName)},
  seats: SEATS,
  setup: ({ perSeat }) => ({
    places: {
      square: { exits: ['mill', 'harbour'], lit: false, seenBy: everyone },
      mill: { exits: ['square'], lit: false, seenBy: [] },
      harbour: { exits: ['square'], lit: false, seenBy: [] },
    },
    at: perSeat(() => 'square'),
  }),
  moves: { walk, light },
  wakes: { burnOut },
});
`;

const WORLD_TEST = `import { describe, expect, it } from 'vitest';
import { addressedTo } from '@boardsmith/engine/stepped';
import { world } from '@boardsmith/engine/stepped/testing';
import { game } from '../src/rules/index.js';

describe('the world', () => {
  it('starts with all eight seats in the dark square', () => {
    const { partitions } = world(game);
    expect(partitions['places/square']).toEqual({ exits: ['mill', 'harbour'], lit: false, seenBy: [1, 2, 3, 4, 5, 6, 7, 8] });
    expect(partitions['places/mill']).toEqual({ exits: ['square'], lit: false, seenBy: [] });
    expect(partitions['places/harbour']).toEqual({ exits: ['square'], lit: false, seenBy: [] });
    expect(partitions['at/8']).toBe('square');
  });

  it('shows a seat only the place it stands in, and tells each place who came and went', () => {
    const played = world(game);
    const walked = played.play(1, 'walk', { to: 'mill' });
    expect(addressedTo(walked.log, 1)).toEqual(['Seat 1 came to the mill.']);
    expect(addressedTo(walked.log, 2)).toEqual(['Seat 1 left for the mill.']);
    expect(played.partitions['at/1']).toBe('mill');
    expect(played.partitions['places/mill']).toMatchObject({ seenBy: [1] });
    expect(played.partitions['places/square']).toMatchObject({ seenBy: [2, 3, 4, 5, 6, 7, 8] });
  });

  it('offers only the ways out of the place a seat stands in', () => {
    const played = world(game);
    played.play(1, 'walk', { to: 'harbour' });
    expect(played.refusal(1, 'walk', { to: 'mill' })).toMatch(/./);
    played.play(1, 'walk', { to: 'square' });
    expect(played.partitions['places/square']).toMatchObject({ seenBy: [2, 3, 4, 5, 6, 7, 8, 1] });
  });

  it('lights the lamp where the seat stands, once', () => {
    const played = world(game);
    played.play(1, 'walk', { to: 'mill' });
    const lit = played.play(1, 'light');
    expect(addressedTo(lit.log, 1)).toEqual(['Seat 1 lit the lamp.']);
    expect(addressedTo(lit.log, 2)).toEqual([]);
    expect(played.partitions['places/mill']).toMatchObject({ lit: true });
    expect(played.partitions['places/square']).toMatchObject({ lit: false });
    expect(played.refusal(1, 'light')).toBe('The lamp here is lit');
  });

  it('puts each lamp out a minute after it was lit, and tells who is there', () => {
    const played = world(game);
    played.play(2, 'light');
    played.play(1, 'walk', { to: 'mill' });
    played.play(1, 'light');
    expect(played.advance(59_999)).toEqual([]);
    const [square, mill] = played.advance(1);
    expect(addressedTo(square!.log, 2)).toEqual(['The lamp went out.']);
    expect(addressedTo(square!.log, 1)).toEqual([]);
    expect(addressedTo(mill!.log, 1)).toEqual(['The lamp went out.']);
    expect(played.partitions['places/square']).toMatchObject({ lit: false });
    expect(played.partitions['places/mill']).toMatchObject({ lit: false });
  });
});
`;
