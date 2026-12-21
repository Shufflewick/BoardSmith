import { describe, expect, it } from 'vitest';
import { defineSchema, rulesFor, value, type GameRules } from '../../stepped/index.js';
import { replay } from '../../stepped/testing.js';
import { createDevTable } from './stepped-dev-table.js';
import { campfire, EMBERS_PER_LOG, MS_PER_LOG } from '../../stepped/examples/campfire.js';
import { notes, REMIND_MS, WANDERERS } from '../../stepped/examples/notes.js';
import { caravan, FIRST_SUPPLIES, RESUPPLY } from '../../stepped/examples/caravan.js';

const schema = defineSchema({ stones: value<number>(), turn: value<number>() });
const rules = rulesFor(schema);

// Take one to `most` stones a turn; the game ends with the pile. Loaded from a bundle, as dev loads it, a game is untyped.
const stones = (most: number): GameRules<unknown> =>
  rules.game({
    name: 'Stones',
    players: { min: 2, max: 2 },
    setup: () => ({ stones: 7, turn: 1 }),
    moves: {
      take: rules
        .move({ label: 'Take', who: (state) => (state.stones > 0 ? state.turn : []) })
        .number('count', ({ state }) => ({ min: 1, max: Math.min(most, state.stones) }))
        .apply(({ draft, picks, seat, log }) => {
          draft.stones -= picks.count;
          draft.turn = 3 - seat;
          log(`Seat ${seat} took ${picks.count}.`);
        }),
    },
  }) as unknown as GameRules<unknown>;

const take = (table: ReturnType<typeof createDevTable>, seat: number, count: number) => {
  const answer = table.play(seat, { move: 'take', picks: { count }, step: table.shown().frames[seat]!.view.offers!.step }, 0);
  if (!answer.ok) throw new Error(answer.reason);
};

describe("the dev host's table for a boardsmith/stepped game", () => {
  it('shows each seat its frame and the move list as moves are made', () => {
    const table = createDevTable(stones(3), { seats: 2, seed: 'dev', carried: null });
    take(table, 1, 3);
    take(table, 2, 2);
    const shown = table.shown();
    expect(shown.moves).toEqual([{ seat: 1, move: 'take', picks: { count: 3 } }, { seat: 2, move: 'take', picks: { count: 2 } }]);
    expect(shown.frames[1]).toMatchObject({ view: { data: { stones: 2, turn: 1 } }, log: ['Seat 1 took 3.', 'Seat 2 took 2.'], isComplete: false });
    take(table, 1, 2);
    expect(table.shown().frames[2]!.isComplete).toBe(true);
  });

  it('travels back to a move, and a move made there replaces the ones after it', () => {
    const table = createDevTable(stones(3), { seats: 2, seed: 'dev', carried: null });
    take(table, 1, 3);
    take(table, 2, 2);
    table.travel(1);
    expect(table.shown().frames[1]!.view.data).toEqual({ stones: 4, turn: 2 });
    expect(table.shown().moves).toHaveLength(2);
    take(table, 2, 1);
    expect(table.shown()).toMatchObject({ at: 2, moves: [{ picks: { count: 3 } }, { picks: { count: 1 } }] });
    expect(() => table.travel(5)).toThrow('There is no move 5 to go back to');
  });

  it('resumes the moves into changed rules, and stops at the first one they refuse', () => {
    const table = createDevTable(stones(3), { seats: 2, seed: 'dev', carried: null });
    take(table, 1, 1);
    take(table, 2, 3);
    const same = createDevTable(stones(3), { seats: 2, seed: 'dev', carried: null });
    expect(same.resume(table.recording().moves)).toBeUndefined();
    expect(same.shown().frames[1]!.view.data).toEqual({ stones: 3, turn: 1 });
    const fewer = createDevTable(stones(2), { seats: 2, seed: 'dev', carried: null });
    expect(fewer.resume(table.recording().moves)).toMatch(/^Move 2 no longer plays under the changed rules, so the table stands after move 1: .+/);
    expect(fewer.shown()).toMatchObject({ at: 1, moves: [{ picks: { count: 1 } }] });
  });

  it('stops at a move the changed rules throw at, and still shows the table', () => {
    const table = createDevTable(stones(3), { seats: 2, seed: 'dev', carried: null });
    take(table, 1, 1);
    take(table, 2, 3);
    const throwing = rules.game({
      name: 'Stones',
      players: { min: 2, max: 2 },
      setup: () => ({ stones: 7, turn: 1 }),
      moves: {
        take: rules
          .move({ label: 'Take', who: (state) => state.turn })
          .number('count', () => ({ min: 1, max: 3 }))
          .apply(({ draft, picks, seat }) => {
            if (picks.count === 3) throw new Error('three is broken');
            draft.stones -= picks.count;
            draft.turn = 3 - seat;
          }),
      },
    }) as unknown as GameRules<unknown>;
    const resumed = createDevTable(throwing, { seats: 2, seed: 'dev', carried: null });
    expect(resumed.resume(table.recording().moves)).toMatch(/Move 2 no longer plays .*: the rules threw: three is broken$/);
    expect(resumed.shown()).toMatchObject({ at: 1, frames: { 1: { view: { data: { stones: 6, turn: 2 } } } } });
  });

  it("takes back a seat's own move, keeping the other seat's move and dropping the undone one from the move list", () => {
    const bids = rulesFor(defineSchema({ bids: value<Record<string, number>>() }));
    const game = bids.game({
      name: 'Bids',
      players: { min: 3, max: 3 },
      setup: () => ({ bids: {} }),
      moves: {
        bid: bids
          .move({ label: 'Bid', who: (state) => [1, 2, 3].filter((seat) => state.bids[seat] === undefined) })
          .number('amount', () => ({ min: 0, max: 9 }))
          .apply(({ draft, picks, seat }) => {
            draft.bids[seat] = picks.amount;
          }),
      },
    }) as unknown as GameRules<unknown>;
    const table = createDevTable(game, { seats: 3, seed: 'dev', carried: null });
    const bid = (seat: number, amount: number) => table.play(seat, { move: 'bid', picks: { amount }, step: table.shown().frames[seat]!.view.offers!.step }, 0);
    bid(1, 3);
    bid(2, 5);
    expect(table.undo(1, { step: table.shown().frames[1]!.view.offers!.step })).toEqual({ ok: true });
    expect(table.shown()).toMatchObject({ at: 1, moves: [{ seat: 2, move: 'bid', picks: { amount: 5 } }], frames: { 1: { view: { data: { bids: { 2: 5 } } } } } });
    expect(replay(game, table.recording()).data).toEqual({ bids: { 2: 5 } });
    expect(table.undo(1, { step: table.shown().frames[1]!.view.offers!.step })).toEqual({ ok: false, reason: 'You have no moves to take back.' });
  });

  it("keeps the pieces later moves made with the ids they had, and each seat's step, when a move before them is taken back", () => {
    const tokens = rulesFor(defineSchema({ tokens: value<Record<string, { seat: number; spent: boolean }>>() }));
    const has = (state: { tokens: Record<string, { seat: number }> }, seat: number) => Object.values(state.tokens).some((token) => token.seat === seat);
    const game = tokens.game({
      name: 'Tokens',
      players: { min: 3, max: 3 },
      setup: () => ({ tokens: {} }),
      moves: {
        make: tokens
          .move({ label: 'Make', who: (state) => [1, 2, 3].filter((seat) => !has(state, seat)) })
          .apply(({ draft, seat, newId }) => {
            draft.tokens[newId()] = { seat, spent: false };
          }),
        spend: tokens
          .move({ label: 'Spend', who: (state) => [1, 2, 3].filter((seat) => Object.values(state.tokens).some((token) => token.seat === seat && !token.spent)) })
          .choose('token', ({ state, seat }) => Object.keys(state.tokens).filter((id) => state.tokens[id]!.seat === seat))
          .apply(({ draft, picks }) => {
            draft.tokens[picks.token]!.spent = true;
          }),
      },
    }) as unknown as GameRules<unknown>;
    const table = createDevTable(game, { seats: 3, seed: 'dev', carried: null });
    const step = (seat: number) => table.shown().frames[seat]!.view.offers!.step;
    table.play(1, { move: 'make', picks: {}, step: step(1) }, 0);
    table.play(2, { move: 'make', picks: {}, step: step(2) }, 0);
    table.play(2, { move: 'spend', picks: { token: '2' }, step: step(2) }, 0);
    const before = step(1);
    expect(table.undo(1, { step: before })).toEqual({ ok: true });
    expect(table.shown()).toMatchObject({ at: 2, moves: [{ seat: 2, move: 'make' }, { seat: 2, move: 'spend' }], frames: { 1: { view: { data: { tokens: { 2: { seat: 2, spent: true } } } } } } });
    expect(step(1)).toBeGreaterThan(before);
    table.travel(1);
    expect(table.shown().frames[1]!.view.data).toEqual({ tokens: { 2: { seat: 2, spent: false } } });
  });

  it('saves what it played as a recording the test kit replays', () => {
    const game = stones(3);
    const table = createDevTable(game, { seats: 2, seed: 'dev', carried: null });
    take(table, 1, 2);
    expect(replay(game, table.recording()).data).toEqual({ stones: 5, turn: 2 });
  });

  it('starts a new sitting of a campaign from what the last carried, and saves a recording of it that replays', () => {
    const game = caravan as unknown as GameRules<unknown>;
    const table = createDevTable(game, { seats: 1, seed: 'dev', carried: null });
    const travel = (spend: number) => {
      const answer = table.play(1, { move: 'travel', picks: { spend }, step: table.shown().frames[1]!.view.offers!.step }, 0);
      if (!answer.ok) throw new Error(answer.reason);
    };
    travel(1);
    expect(table.carry()).toBeNull();
    travel(1);
    travel(1);
    const carried = table.carry()!;
    expect(carried).toEqual({ shared: FIRST_SUPPLIES - 3, seats: { 1: 3 } });
    table.restart(carried);
    expect(table.shown()).toMatchObject({ moves: [], frames: { 1: { view: { data: { supplies: FIRST_SUPPLIES - 3 + RESUPPLY, renown: { 1: 3 } } } } } });
    travel(2);
    expect(replay(game, table.recording()).data).toMatchObject({ supplies: FIRST_SUPPLIES - 3 + RESUPPLY - 2 });
  });
});

const camp = campfire as unknown as GameRules<unknown>;

describe("the dev host's table for a world with a clock", () => {
  const kindle = (table: ReturnType<typeof createDevTable>, seat: number, logs: number, now: number) => {
    const answer = table.play(seat, { move: 'kindle', picks: { logs }, step: table.shown().frames[seat]!.view.offers!.step }, now);
    if (!answer.ok) throw new Error(answer.reason);
  };
  const hearth = (table: ReturnType<typeof createDevTable>) => (table.shown().frames[1]!.view.data as { hearth: number }).hearth;

  it('stamps each move with its time, and runs each wake once it falls due, in the move list', () => {
    const table = createDevTable(camp, { seats: 4, seed: 'dev', carried: null });
    kindle(table, 1, 1, 1000);
    expect(table.due()).toBe(1000 + MS_PER_LOG);
    table.runDue(1000 + MS_PER_LOG - 1);
    expect(hearth(table)).toBe(0);
    table.runDue(5 * MS_PER_LOG);
    expect(table.shown().moves).toEqual([
      { seat: 1, move: 'kindle', picks: { logs: 1 }, now: 1000 },
      { wake: 'burn:1', move: 'settleBurn', args: { seat: 1 }, at: 1000 + MS_PER_LOG, until: 5 * MS_PER_LOG },
    ]);
    expect(hearth(table)).toBe(EMBERS_PER_LOG);
    expect(table.due()).toBeNull();
  });

  it('runs no wake while the table stands back in time', () => {
    const table = createDevTable(camp, { seats: 4, seed: 'dev', carried: null });
    kindle(table, 1, 1, 0);
    table.play(2, { move: 'gather', picks: {}, step: 0 }, 10);
    table.travel(1);
    expect(table.due()).toBeNull();
    table.travel(2);
    expect(table.due()).toBe(MS_PER_LOG);
  });

  it('resumes into reloaded rules and saves a recording the test kit replays, wakes and all', () => {
    const table = createDevTable(camp, { seats: 4, seed: 'dev', carried: null });
    kindle(table, 1, 2, 0);
    table.runDue(2 * MS_PER_LOG);
    const resumed = createDevTable(camp, { seats: 4, seed: 'dev', carried: null });
    expect(resumed.resume(table.recording().moves)).toBeUndefined();
    expect(hearth(resumed)).toBe(2 * EMBERS_PER_LOG);
    expect((replay(camp, table.recording()).data as { hearth: number }).hearth).toBe(2 * EMBERS_PER_LOG);
  });

  it('runs the wakes already due before a move made back in time, so the times in the move list never go back', () => {
    const table = createDevTable(camp, { seats: 4, seed: 'dev', carried: null });
    kindle(table, 1, 1, 0);
    table.play(2, { move: 'gather', picks: {}, step: 0 }, 10);
    table.travel(1);
    expect(table.play(3, { move: 'gather', picks: {}, step: 0 }, 2 * MS_PER_LOG)).toEqual({ ok: true });
    expect(table.shown().moves.map((step) => ('wake' in step ? step.at : step.now))).toEqual([0, MS_PER_LOG, 2 * MS_PER_LOG]);
    expect(hearth(table)).toBe(EMBERS_PER_LOG);
  });

  it('refuses a move from a seat the world does not have, naming it', () => {
    expect(createDevTable(camp, { seats: 4, seed: 'dev', carried: null }).play(9, { move: 'gather', picks: {}, step: 0 }, 0)).toEqual({ ok: false, reason: 'There is no seat 9 in this game.' });
  });

  it('drops a wake the rules refuse, tells the next showing, and runs the wakes behind it', () => {
    const table = createDevTable(camp, { seats: 4, seed: 'dev', carried: null });
    kindle(table, 1, 1, 0);
    kindle(table, 2, 2, 0);
    const reject = (): never => {
      throw new Error('burns are off');
    };
    const broken = { ...camp, wakes: { settleBurn: { ...(campfire.wakes!['settleBurn'] as object), args: reject } } } as GameRules<unknown>;
    const resumed = createDevTable(broken, { seats: 4, seed: 'dev', carried: null });
    expect(resumed.resume(table.recording().moves)).toBeUndefined();
    resumed.runDue(3 * MS_PER_LOG);
    expect(resumed.shown().notice).toBe("The wake burn:1 (settleBurn) was dropped: The wake burn:1's stored args do not fit settleBurn: burns are off The wake burn:2 (settleBurn) was dropped: The wake burn:2's stored args do not fit settleBurn: burns are off");
    expect(resumed.shown().notice).toBeUndefined();
    expect(resumed.due()).toBeNull();
  });

  it('refuses undo, as a world on the platform has none', () => {
    const table = createDevTable(camp, { seats: 4, seed: 'dev', carried: null });
    kindle(table, 1, 1, 0);
    expect(table.undo(1, { step: table.shown().frames[1]!.view.offers!.step })).toEqual({
      ok: false,
      reason: "Campfire's moves ran at the times its clock gave them, which an undo cannot give again, so dev has no undo for a world with wake moves. A world on the platform has no undo.",
    });
  });
});

describe("the dev host's table for a world with presence handlers", () => {
  const hall = notes as unknown as GameRules<unknown>;
  const log = (table: ReturnType<typeof createDevTable>, seat: number) => table.shown().frames[seat]!.log;

  it("runs a seat's arrive, depart and leave into the move list, with the wakes due before them first, and saves a recording the test kit replays", () => {
    const table = createDevTable(hall, { seats: WANDERERS, seed: 'dev', carried: null });
    expect(table.play(1, { move: 'note', picks: { to: 2, text: 'hello' }, step: 0 }, 0)).toEqual({ ok: true });
    expect(table.play(2, { move: 'remind', picks: {}, step: 0 }, 0)).toEqual({ ok: true });
    expect(table.presence(2, 'arrive', REMIND_MS)).toEqual({ ok: true });
    expect(log(table, 2)).toEqual(['Seat 1 left you a note: hello', 'A minute has passed. Look at your notes.', 'You wake and find 1 note waiting.', 'You read a note from Seat 1: hello']);
    table.presence(2, 'depart', REMIND_MS + 1);
    table.presence(2, 'leave', REMIND_MS + 2);
    expect(table.shown().moves.slice(2)).toEqual([
      { wake: 'remind:2', move: 'remind', args: { seat: 2 }, at: REMIND_MS, until: REMIND_MS },
      { presence: 'arrive', seat: 2, now: REMIND_MS },
      { presence: 'depart', seat: 2, now: REMIND_MS + 1 },
      { presence: 'leave', seat: 2, now: REMIND_MS + 2 },
    ]);
    expect(replay(hall, table.recording()).data).toEqual({ boxes: {} });
  });

  it("records a world's presence change even with no handler for it, as `after` runs either way, but none at a table game or while the table stands back in time", () => {
    const table = createDevTable(camp, { seats: 4, seed: 'dev', carried: null });
    expect(table.presence(1, 'arrive', 0)).toEqual({ ok: true });
    expect(table.shown().moves).toEqual([{ presence: 'arrive', seat: 1, now: 0 }]);
    const game = createDevTable(stones(3), { seats: 2, seed: 'dev', carried: null });
    game.presence(1, 'arrive', 0);
    expect(game.shown()).toMatchObject({ moves: [], isWorld: false });
    table.travel(0);
    table.presence(2, 'arrive', 1);
    expect(table.shown()).toMatchObject({ at: 0, moves: [{ presence: 'arrive', seat: 1 }] });
  });

  it('counts a seat present from its last presence step in the moves the table stands after', () => {
    const table = createDevTable(hall, { seats: WANDERERS, seed: 'dev', carried: null });
    table.presence(1, 'arrive', 0);
    table.presence(2, 'arrive', 0);
    table.presence(2, 'depart', 1);
    table.presence(3, 'arrive', 2);
    table.presence(3, 'leave', 3);
    expect(table.present()).toEqual([1]);
    table.travel(2);
    expect(table.present()).toEqual([1, 2]);
  });
});
