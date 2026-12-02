import { describe, it, expect } from 'vitest';
import { TwoPlayerPickGame } from './testing/fixtures/two-player-pick-fixture.js';
import { createHeadlessSession } from '../testing/headless-session.js';
import type { BotStrategy } from '../bot/index.js';

const pickBot: BotStrategy = {
  objectives: () => ({ moves: { checker: () => 0.5, weight: 1 } }),
  hintTargetFromMove: (move) => {
    const option = (move.args as { option?: string }).option;
    return option ? { notation: option } : undefined;
  },
};

const def = {
  gameClass: TwoPlayerPickGame,
  gameType: 'two-player-pick',
  minPlayers: 2,
  maxPlayers: 2,
  bot: pickBot,
  tutorial: { learnerSeat: 1, steps: [{ id: 'pick', gate: { action: 'pick' }, content: [{ text: 'Pick an option.' }] }] },
};

async function table() {
  // Full history: a test below rewinds behind the current turn
  const session = createHeadlessSession(def, { playerCount: 2, seed: 'teaching', playerNames: ['Alice', 'Bob'], fullHistory: true });
  await session.start();
  return session;
}

// A ceiling for a hung bot search, not a time budget
const SEARCH_CEILING = { timeout: 60_000 };

async function pick(session: Awaited<ReturnType<typeof table>>, seat: number) {
  const result = await session.send(seat, { type: 'action', actionName: 'pick', player: seat, args: { option: 'a' } });
  if (!result.success) throw new Error(result.error);
}

function expectNoTeachingFields(stored: unknown): void {
  const text = JSON.stringify(stored);
  expect(text).not.toContain('"hint"');
  expect(text).not.toContain('"heatmap"');
  expect(text).not.toContain('"narration"');
}

describe('teaching state is never stored', () => {
  it('the durable state holds no hint, heatmap or narration while seat 1 sees both', SEARCH_CEILING, async () => {
    const session = await table();
    expect((await session.send(1, { type: 'hint', seat: 1 })).success).toBe(true);
    expect((await session.send(1, { type: 'heatmapToggle', seat: 1, visible: true })).success).toBe(true);

    const seat1 = session.playerState(1);
    expect(seat1.hint).toBeDefined();
    expect(seat1.heatmap?.visible).toBe(true);

    expectNoTeachingFields(session.host.durableState());
  });
});

describe('a rewind drops a stale hint', () => {
  it('the rewind publishes seat 2 no hint', SEARCH_CEILING, async () => {
    const session = await table();
    await pick(session, 1);
    expect((await session.send(2, { type: 'hint', seat: 2 })).success).toBe(true);
    expect(session.playerState(2).hint).toBeDefined();

    const rewound = await session.send(2, { type: 'debugRewind', actionIndex: 0 });
    if (!rewound.success) throw new Error(rewound.error);

    expect(session.playerState(2).hint).toBeUndefined();
  });
});

describe('starting the tutorial drops a stale hint (#1082)', () => {
  it('the tutorial start publishes seat 1 no hint', SEARCH_CEILING, async () => {
    const session = await table();
    expect((await session.send(1, { type: 'hint', seat: 1 })).success).toBe(true);
    expect(session.playerState(1).hint).toBeDefined();

    const started = await session.send(1, { type: 'startTutorial', player: 1 });
    if (!started.success) throw new Error(started.error);

    expect(session.playerState(1).hint).toBeUndefined();
  });
});

describe('a visible heatmap follows the turn (R-11)', () => {
  it('is emptied while its seat is off turn and recomputed when the seat is on turn again', SEARCH_CEILING, async () => {
    const session = await table();
    expect((await session.send(1, { type: 'heatmapToggle', seat: 1, visible: true })).success).toBe(true);
    expect(session.playerState(1).heatmap!.entries.length).toBeGreaterThan(0);

    await pick(session, 1);
    expect(session.playerState(1).heatmap!.visible).toBe(true);
    expect(session.playerState(1).heatmap!.entries).toHaveLength(0);

    await pick(session, 2);
    expect(session.playerState(1).heatmap!.visible).toBe(true);
    expect(session.playerState(1).heatmap!.entries.length).toBeGreaterThan(0);
  });
});
