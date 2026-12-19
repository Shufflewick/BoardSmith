import { join } from 'node:path';
import type { GeneratedFile } from './project-scaffold.js';

// A whole game in one rules file, with the test kit's test beside it: what `boardsmith init --next` writes.
export function nextScaffoldFiles(displayName: string): GeneratedFile[] {
  return [
    { path: join('src', 'rules', 'index.ts'), content: rulesIndex(displayName) },
    { path: join('tests', 'game.test.ts'), content: GAME_TEST },
  ];
}

const rulesIndex = (displayName: string) => `import { defineSchema, nextSeat, rulesFor, value } from 'boardsmith/next';

// Everything the game remembers is plain data declared here; every field is saved, and each seat sees all of it.
const schema = defineSchema({
  stones: value<number>(),
  turn: value<number>(),
  winner: value<number | null>(),
});

const rules = rulesFor(schema);

// One move: its picks give the board and the action panel what may be chosen, and apply says what it does.
const take = rules
  .move({ label: 'Take stones', who: (state) => (state.winner === null ? state.turn : []) })
  .number('count', ({ state }) => ({ min: 1, max: Math.min(3, state.stones) }), 'How many stones to take')
  .apply(({ draft, picks, seat, log }) => {
    draft.stones -= picks.count;
    log(\`Seat \${seat} took \${picks.count}.\`);
    if (draft.stones === 0) draft.winner = seat;
    else draft.turn = nextSeat(seat, 2);
  });

export const game = rules.game({
  name: ${JSON.stringify(displayName)},
  players: { min: 2, max: 2 },
  setup: () => ({ stones: 15, turn: 1, winner: null }),
  moves: { take },
});
`;

const GAME_TEST = `import { describe, expect, it } from 'vitest';
import { table } from 'boardsmith/next/testing';
import { game } from '../src/rules/index.js';

describe('the game', () => {
  it('lets the seat that takes the last stone win', () => {
    const played = table(game, { seats: 2, data: { stones: 2, turn: 1, winner: null } });
    played.play(1, 'take', { count: 2 });
    expect(played.data.winner).toBe(1);
  });

  it('refuses taking more than three stones', () => {
    const played = table(game, { seats: 2 });
    expect(played.refusal(1, 'take', { count: 4 })).toMatch(/./);
  });
});
`;
