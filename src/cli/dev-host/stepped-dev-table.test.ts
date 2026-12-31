import { describe, expect, it } from 'vitest';
import { defineSchema, events, perSeat, piece, rulesFor, searchMove, value, wakes, worldRulesFor, zone, type GameRules } from '../../stepped/index.js';
import { replay } from '../../stepped/testing.js';
import { createDevTable } from './stepped-dev-table.js';
import { campfire, EMBERS_PER_LOG, MS_PER_LOG } from '../../stepped/examples/campfire.js';
import { hall, WANDERERS as LOUNGERS } from '../../stepped/examples/hall.js';
import { notes, REMIND_MS, WANDERERS } from '../../stepped/examples/notes.js';
import { season, SEASON_MS, SEASON_SEATS, STEWARD } from '../../stepped/examples/season.js';
import { caravan, FIRST_SUPPLIES, RESUPPLY } from '../../stepped/examples/caravan.js';
import { DEPLOY_SECONDS, skirmish } from '../../stepped/examples/skirmish.js';
import { cribbage } from '../../stepped/examples/cribbage.js';

const schema = defineSchema({ stones: value<number>(), turn: value<number>() });
const rules = rulesFor(schema, { events: events<{ type: 'took'; seat: number; count: number }>() });

// Take one to `most` stones a turn; whoever takes the last one wins. Loaded from a bundle, as dev loads it, a game is untyped.
const stones = (most: number): GameRules<unknown> =>
  rules.game({
    name: 'Stones',
    players: { min: 2, max: 2 },
    setup: () => ({ stones: 7, turn: 1 }),
    moves: {
      take: rules
        .move({ label: 'Take', who: (state) => state.turn })
        .number('count', ({ state }) => ({ min: 1, max: Math.min(most, state.stones) }))
        .apply(({ draft, picks, seat, log, emit, end }) => {
          draft.stones -= picks.count;
          if (draft.stones === 0) end({ winners: [seat] });
          draft.turn = 3 - seat;
          log(`Seat ${seat} took ${picks.count}.`);
          emit({ type: 'took', seat, count: picks.count }, { to: [3 - seat] });
        }),
    },
    bot: { fill: (view) => view, score: (state, seat) => (state.stones === 0 ? (state.turn === seat ? 0 : 1) : 0.5) },
  }) as unknown as GameRules<unknown>;

const seated = rulesFor(defineSchema({ factions: value<Record<number, string>>(), handicaps: value<Record<number, number>>(), ruler: value<number>() }));
// Each seat picks a faction no other seat holds and a handicap, and the table picks the seat that rules.
const factions = seated.game({
  name: 'Factions',
  players: { min: 2, max: 3 },
  options: { ruler: { type: 'seat', label: 'Ruler', default: 'first' } },
  seatOptions: {
    faction: { type: 'select', label: 'Faction', exclusive: true, choices: [{ value: 'red', label: 'Red' }, { value: 'blue', label: 'Blue' }, { value: 'green', label: 'Green' }] },
    handicap: { type: 'number', label: 'Handicap', default: 0, min: 0, max: 3 },
  },
  setup: ({ seats, options, seatOptions }) => {
    const each = <V>(read: (seat: number) => V) => Object.fromEntries(Array.from({ length: seats }, (_, i) => [i + 1, read(i + 1)]));
    return { factions: each((seat) => seatOptions[seat]!.faction), handicaps: each((seat) => seatOptions[seat]!.handicap), ruler: options.ruler };
  },
  moves: {},
  after: (_, { end }) => end({ draw: true }),
});

// What the dev host does with what the table owes: a bot's search runs, then its answer goes back to the table.
const owe = (game: GameRules<unknown>, table: ReturnType<typeof createDevTable>) => {
  const owed = table.owed();
  return owed !== null && 'search' in owed ? table.playBot(owed.search.id, searchMove(game, owed.search.request)) : owed;
};

const take = (table: ReturnType<typeof createDevTable>, seat: number, count: number) => {
  const answer = table.play(seat, { move: 'take', picks: { count }, step: table.shown().frames[seat]!.view.offers!.step }, 0);
  if (!answer.ok) throw new Error(answer.reason);
};

describe("the dev host's table for a @boardsmith/engine/stepped game", () => {
  it('shows each seat its frame and the move list as moves are made', () => {
    const table = createDevTable(stones(3), { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
    take(table, 1, 3);
    take(table, 2, 2);
    const shown = table.shown();
    expect(shown.moves).toEqual([{ seat: 1, move: 'take', picks: { count: 3 } }, { seat: 2, move: 'take', picks: { count: 2 } }]);
    expect(shown.frames[1]).toMatchObject({ view: { data: { stones: 2, turn: 1 } }, log: ['Seat 1 took 3.', 'Seat 2 took 2.'], ending: null });
    take(table, 1, 2);
    expect(table.shown().frames[2]!.ending).toEqual({ winners: [1] });
  });

  it('names the winners once the game is over', () => {
    const table = createDevTable(stones(3), { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
    expect(table.shown().frames[1]).toMatchObject({ ending: null });
    take(table, 1, 3);
    take(table, 2, 3);
    take(table, 1, 1);
    expect(table.shown().frames[2]).toMatchObject({ ending: { winners: [1] }, view: { canUndo: false } });
  });

  it("hands each seat the events addressed to it once, at the first showing after the move that emitted them", () => {
    const table = createDevTable(stones(3), { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
    take(table, 1, 2);
    const shown = table.shown();
    expect(shown.frames[2]!.events).toEqual([{ type: 'took', seat: 1, count: 2 }]);
    expect(shown.frames[1]!.events).toEqual([]);
    expect(table.shown().frames[2]!.events).toEqual([]);
    take(table, 2, 1);
    table.travel(1);
    expect(table.shown().frames[1]!.events).toEqual([]);
  });

  it("hands each seat the events the setup emitted to it once, at the first showing to it of each deal, and none once a move is made or the rules reload (#2265)", () => {
    const after = (draft: { readonly stones: number }, { emit }: { emit(event: object, options?: { to: readonly number[] }): void }): void => {
      if (draft.stones < 7) return;
      emit({ type: 'took', seat: 1, count: 0 });
      emit({ type: 'took', seat: 2, count: 0 }, { to: [2] });
    };
    const dealt = { ...stones(3), after } as unknown as GameRules<unknown>;
    const table = createDevTable(dealt, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
    const events = (...looking: number[]) => {
      const { frames } = table.shown(looking);
      return [frames[1]!.events, frames[2]!.events];
    };
    const dealing = [[{ type: 'took', seat: 1, count: 0 }], [{ type: 'took', seat: 1, count: 0 }, { type: 'took', seat: 2, count: 0 }]];
    expect(events()).toEqual([[], []]);
    expect(events(1)).toEqual([dealing[0], []]);
    expect(events(1, 2)).toEqual([[], dealing[1]]);
    expect(events(1, 2)).toEqual([[], []]);
    table.restart(null, { seats: 2, seed: 'again', options: {} });
    expect(events(1, 2)).toEqual(dealing);
    table.restart(null, { seats: 2, seed: 'once more', options: {} });
    table.play(1, { move: 'take', picks: { count: 1 }, step: 0 }, 0);
    table.shown([]);
    table.travel(0);
    expect(events(1, 2)).toEqual([[], []]);
    table.restart(null, { seats: 2, seed: 'and again', options: {} });
    table.resume([]);
    expect(events(1, 2)).toEqual([[], []]);
  });

  it("plays a bot seat's move when it is due, as its seat's view and a seed from the move list give it, and none while the table stands back in time", () => {
    const game = stones(3);
    const table = createDevTable(game, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [2] });
    expect(table.owed()).toBeNull();
    take(table, 1, 1);
    expect(owe(game, table)).toEqual({ ok: true });
    expect(table.shown().moves).toEqual([{ seat: 1, move: 'take', picks: { count: 1 } }, { seat: 2, move: 'take', picks: expect.objectContaining({ count: expect.any(Number) }) }]);
    expect(table.owed()).toBeNull();
    table.travel(1);
    expect(table.owed()).toBeNull();
    const first = createDevTable(game, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [1] });
    expect(owe(game, first)).toEqual({ ok: true });
    expect(first.shown().moves[0]).toMatchObject({ seat: 1, move: 'take' });
  });

  it("runs the work the game waits on to its result, and makes the idle move for each seat when the dev bar's timer runs out", () => {
    const table = createDevTable(skirmish as unknown as GameRules<unknown>, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
    expect(table.shown().timer).toEqual({ window: 1, seconds: DEPLOY_SECONDS, idle: 'ready' });
    expect(table.owed()).toBeNull();
    table.play(1, { move: 'deploy', picks: { troops: 3 }, step: table.shown().frames[1]!.view.offers!.step }, 0);
    expect(table.expire()).toEqual({ ok: true });
    expect(table.shown().timer).toBeNull();
    expect(table.owed()).toEqual({ ok: true });
    expect(table.shown().moves.slice(1)).toEqual([{ expire: 1, window: 1 }, { expire: 2, window: 1 }, { work: 'battle' }]);
    expect(table.shown().frames[1]!.view.data).toMatchObject({ round: 2, wins: { 1: 1, 2: 0 } });
    expect(replay(skirmish, table.recording()).data.round).toBe(2);
    expect(table.shown().frames[1]!.view.canUndo).toBe(false);
    table.travel(1);
    expect(table.shown().timer).toEqual({ window: 1, seconds: DEPLOY_SECONDS, idle: 'ready' });
    expect(table.expire()).toEqual({ ok: false, reason: 'The table stands back in time. Go to the last move to let time run out.' });
  });

  it('stops running out the timer at the first seat whose time limit the expiries before it ended', () => {
    const roll = rulesFor(defineSchema({ ready: value<number[]>() }));
    const waiting = (state: { readonly ready: readonly number[] }) => [1, 2].filter((seat) => !state.ready.includes(seat));
    const game = roll.game({
      name: 'Roll call',
      players: { min: 2, max: 2 },
      setup: () => ({ ready: [] }),
      moves: {
        ready: roll.move({ label: 'Ready', who: waiting }).apply(({ draft, seat }) => {
          draft.ready = [...draft.ready, seat];
        }),
      },
      timer: (state) => (waiting(state).length === 0 ? null : { window: state.ready.length, seconds: 10, idle: 'ready' }),
    }) as unknown as GameRules<unknown>;
    const table = createDevTable(game, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
    expect(table.expire()).toEqual({ ok: true });
    expect(table.shown().moves).toEqual([{ expire: 1, window: 0 }]);
  });

  it("asks a bot to move only for a seat with an open move that is not optional", () => {
    const squads = rulesFor(defineSchema({ turn: value<number>() }));
    const game = squads.game({
      name: 'Squads',
      players: { min: 2, max: 2 },
      setup: () => ({ turn: 1 }),
      moves: {
        rearrange: squads.move({ label: 'Rearrange squads', who: () => 2, optional: true }).apply(() => {}),
        end: squads.move({ label: 'End turn', who: (state) => state.turn }).apply(({ draft }) => {
          draft.turn = 3 - draft.turn;
        }),
      },
      bot: { fill: (view) => view, score: () => 0.5 },
    }) as unknown as GameRules<unknown>;
    const table = createDevTable(game, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [2] });
    expect(table.owed()).toBeNull();
    table.play(1, { move: 'end', picks: {}, step: table.shown().frames[1]!.view.offers!.step }, 0);
    expect(table.owed()).toMatchObject({ search: { request: { seat: 2 } } });
  });

  it('stops the bots after a long run of their moves with no other step between, and says so', () => {
    const chat = rulesFor(defineSchema({ said: value<number>() }));
    const game = chat.game({
      name: 'Chatter',
      players: { min: 2, max: 2 },
      setup: () => ({ said: 0 }),
      moves: {
        talk: chat.move({ label: 'Talk', who: () => [1, 2] }).apply(({ draft }) => {
          draft.said += 1;
        }),
      },
      bot: { fill: (view) => view, score: () => 0.5 },
    }) as unknown as GameRules<unknown>;
    const table = createDevTable(game, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [2] });
    let owed = owe(game, table);
    for (let made = 0; owed?.ok === true; made += 1) owed = owe(game, table);
    expect(owed).toEqual({ ok: false, reason: 'The bots have made 50 moves in a row with no other step between, so dev stopped them. Make a move, or go back in the move list.' });
    expect(table.shown().moves).toHaveLength(50);
    table.play(1, { move: 'talk', picks: {}, step: table.shown().frames[1]!.view.offers!.step }, 0);
    expect(owe(game, table)).toEqual({ ok: true });
  });

  it("counts only the bots' own moves towards the run that stops them, not moves a seat made by hand before a bot took it (#2205)", () => {
    const chat = rulesFor(defineSchema({ said: value<number>() }));
    const game = chat.game({
      name: 'Chatter',
      players: { min: 2, max: 2 },
      setup: () => ({ said: 0 }),
      moves: { talk: chat.move({ label: 'Talk', who: () => [1, 2] }).apply(({ draft }) => void (draft.said += 1)) },
      bot: { fill: (view) => view, score: () => 0.5 },
    }) as unknown as GameRules<unknown>;
    const table = createDevTable(game, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
    for (let made = 0; made < 50; made += 1) table.play(2, { move: 'talk', picks: {}, step: table.shown().frames[2]!.view.offers!.step }, 0);
    table.setBots([2]);
    expect(owe(game, table)).toEqual({ ok: true });
  });

  it("drops a bot's answer once the table has moved on from the position it searched, and hands out a new search", () => {
    const counted = rulesFor(defineSchema({ said: value<number>() }));
    const game = counted.game({
      name: 'Counting',
      players: { min: 2, max: 2 },
      setup: () => ({ said: 0 }),
      moves: {
        count: counted.move({ label: 'Count', who: () => [1, 2] }).apply(({ draft }) => {
          draft.said += 1;
        }),
      },
      bot: { fill: (view) => view, score: () => 0.5 },
    }) as unknown as GameRules<unknown>;
    const table = createDevTable(game, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [2] });
    const owed = table.owed();
    if (owed === null || !('search' in owed)) throw new Error('The bot was not asked to search.');
    table.play(1, { move: 'count', picks: {}, step: table.shown().frames[1]!.view.offers!.step }, 0);
    expect(table.playBot(owed.search.id, searchMove(game, owed.search.request))).toBeNull();
    expect(table.shown().moves).toEqual([{ seat: 1, move: 'count', picks: {} }]);
    expect(owe(game, table)).toEqual({ ok: true });
    expect(table.shown().moves).toEqual([{ seat: 1, move: 'count', picks: {} }, { seat: 2, move: 'count', picks: {} }]);
  });

  it("plays a bot's answer when the table was asked again on the same position, and tells a search that threw as thrown", () => {
    const game = stones(3);
    const table = createDevTable(game, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [1] });
    const first = table.owed();
    const again = table.owed();
    if (first === null || !('search' in first)) throw new Error('The bot was not asked to search.');
    expect(again).toEqual(first);
    expect(table.playBot(first.search.id, { threw: 'the score was 2' })).toEqual({ ok: false, reason: "The bot for seat 1's search threw: the score was 2" });
    expect(table.playBot(first.search.id, searchMove(game, first.search.request))).toEqual({ ok: true });
  });

  it("gives the bots seats while a game is played, keeping its moves, and drops the answer of a search for a seat they no longer play (#2205)", () => {
    const game = stones(3);
    const table = createDevTable(game, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
    take(table, 1, 1);
    table.setBots([2]);
    expect(table.shown()).toMatchObject({ bots: [2], players: [{ seat: 1, name: 'Seat 1' }, { seat: 2, name: 'Seat 2 (bot)' }], moves: [{ seat: 1, move: 'take', picks: { count: 1 } }] });
    const owed = table.owed();
    if (owed === null || !('search' in owed)) throw new Error('The bot was not asked to search.');
    table.setBots([]);
    expect(table.playBot(owed.search.id, searchMove(game, owed.search.request))).toBeNull();
    expect(table.owed()).toBeNull();
    expect(table.shown()).toMatchObject({ bots: [], moves: [{ seat: 1, move: 'take', picks: { count: 1 } }] });
  });

  it('refuses to let time run out when no time limit is running', () => {
    expect(createDevTable(stones(3), { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] }).expire()).toEqual({ ok: false, reason: 'No time limit is running now, so there is no time to run out.' });
  });

  it('starts a new game from the seed, seat count and options it is dealt, and shows them for the dev bar', () => {
    const game = cribbage as unknown as GameRules<unknown>;
    const table = createDevTable(game, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
    expect(table.shown()).toMatchObject({ seed: 'dev', playerRange: { min: 2, max: 2 }, options: [{ id: 'target', type: 'number', label: 'Points to win', value: 121 }] });
    table.restart(null, { seed: 'again', seats: 2, options: { target: 61 } });
    expect(table.shown()).toMatchObject({ seed: 'again', moves: [], options: [{ id: 'target', value: 61 }], frames: { 1: { view: { data: { target: 61 } } } } });
    expect(replay(game, table.recording()).data).toMatchObject({ target: 61 });
  });

  it('keeps the deal it had when the options it is dealt are ones the game does not take', () => {
    const table = createDevTable(cribbage as unknown as GameRules<unknown>, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
    expect(() => table.restart(null, { seed: 'again', seats: 2, options: { target: 100 } })).toThrow('The option target takes a number from 61 to 121 in steps of 60, not 100.');
    expect(table.shown()).toMatchObject({ seed: 'dev', options: [{ id: 'target', value: 121 }] });
  });

  it('plays an option that changed rules no longer take at its default, and says so, so the rules still reload', () => {
    const table = createDevTable(cribbage as unknown as GameRules<unknown>, { seats: 2, seed: 'dev', options: { target: 100, stakes: 2 }, carried: null, bots: [] });
    expect(table.shown()).toMatchObject({
      options: [{ id: 'target', value: 121 }],
      notice: 'The option target takes a number from 61 to 121 in steps of 60, not 100. Dev left it out of the deal. Cribbage has no option named stakes. Its options are target. Dev left it out of the deal.',
    });
  });

  it("deals each seat the seat options it picks, shows every seat's values and records them for a replay (#2190)", () => {
    const game = factions as unknown as GameRules<unknown>;
    const table = createDevTable(game, { seats: 3, seed: 'dev', options: {}, carried: null, bots: [] });
    expect(table.shown().seatOptions).toMatchObject([{ id: 'faction', type: 'select', exclusive: true, values: { 1: 'red', 2: 'blue', 3: 'green' } }, { id: 'handicap', values: { 1: 0, 2: 0, 3: 0 } }]);
    table.restart(null, { seed: 'again', seats: 3, options: { ruler: 2 }, seatOptions: { 1: { faction: 'green', handicap: 2 } } });
    expect(table.shown()).toMatchObject({ options: [{ id: 'ruler', value: 2 }], seatOptions: [{ id: 'faction', values: { 1: 'green', 2: 'red', 3: 'blue' } }, { id: 'handicap', values: { 1: 2, 2: 0, 3: 0 } }] });
    expect(table.recording().seatOptions).toEqual({ 1: { faction: 'green', handicap: 2 }, 2: { faction: 'red', handicap: 0 }, 3: { faction: 'blue', handicap: 0 } });
    expect(replay(game, JSON.parse(JSON.stringify(table.recording()))).data).toEqual(table.shown().data);
  });

  it('plays a seat pick that changed rules no longer take at its default, and says so, so the rules still reload (#2190)', () => {
    const table = createDevTable(factions as unknown as GameRules<unknown>, { seats: 2, seed: 'dev', options: {}, seatOptions: { 1: { faction: 'purple', handicap: 1 }, 2: { faction: 'blue', colour: 'red' } }, carried: null, bots: [] });
    expect(table.shown()).toMatchObject({
      seatOptions: [{ id: 'faction', values: { 1: 'red', 2: 'blue' } }, { id: 'handicap', values: { 1: 1, 2: 0 } }],
      notice: 'Seat 1 picks "purple" for the seat option faction, which takes one of "red", "blue", "green". Dev left it out of the deal. Seat 2 picks colour, which is not a seat option of Factions. Its seat options are faction, handicap. Dev left it out of the deal.',
    });
  });

    it('tells the page which seats the game awaits a move from and which its bots play', () => {
    const table = createDevTable(stones(3), { seats: 2, seed: 'dev', options: {}, carried: null, bots: [1] });
    expect(table.shown()).toMatchObject({ awaiting: [1], bots: [1] });
    take(table, 1, 1);
    expect(table.shown().awaiting).toEqual([2]);
  });

  it('travels back to a move, and a move made there replaces the ones after it', () => {
    const table = createDevTable(stones(3), { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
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
    const table = createDevTable(stones(3), { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
    take(table, 1, 1);
    take(table, 2, 3);
    const same = createDevTable(stones(3), { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
    expect(same.resume(table.recording().moves)).toBeUndefined();
    expect(same.shown().frames[1]!.view.data).toEqual({ stones: 3, turn: 1 });
    const fewer = createDevTable(stones(2), { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
    expect(fewer.resume(table.recording().moves)).toMatch(/^Move 2 no longer plays under the changed rules, so the table stands after move 1: .+/);
    expect(fewer.shown()).toMatchObject({ at: 1, moves: [{ picks: { count: 1 } }] });
  });

  it('stops at a move the changed rules throw at, and still shows the table', () => {
    const table = createDevTable(stones(3), { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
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
    const resumed = createDevTable(throwing, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
    expect(resumed.resume(table.recording().moves)).toMatch(/Move 2 no longer plays .*: the rules threw: three is broken$/);
    expect(resumed.shown()).toMatchObject({ at: 1, frames: { 1: { view: { data: { stones: 6, turn: 2 } } } } });
  });

  it("offers undo to a seat with a move to take back, and takes it back keeping the other seat's move and dropping the undone one from the move list", () => {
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
    const table = createDevTable(game, { seats: 3, seed: 'dev', options: {}, carried: null, bots: [] });
    const bid = (seat: number, amount: number) => table.play(seat, { move: 'bid', picks: { amount }, step: table.shown().frames[seat]!.view.offers!.step }, 0);
    expect(table.shown().frames[1]!.view.canUndo).toBe(false);
    bid(1, 3);
    bid(2, 5);
    expect([1, 2, 3].map((seat) => table.shown().frames[seat]!.view.canUndo)).toEqual([true, true, false]);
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
    const table = createDevTable(game, { seats: 3, seed: 'dev', options: {}, carried: null, bots: [] });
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

  describe('scenarios', () => {
    const scenarioGame = (scenarios: Readonly<Record<string, () => { readonly stones: number; readonly turn: number }>>): GameRules<unknown> =>
      ({ ...stones(3), scenarios } as unknown as GameRules<unknown>);
    const declared = scenarioGame({ 'Two left': () => ({ stones: 2, turn: 2 }), 'Last stone': () => ({ stones: 1, turn: 1 }) });

    it('names the scenarios for the table setup, and deals one at any seed, keeping it for a new game, a reload and a recording that replays', () => {
      const table = createDevTable(declared, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
      expect(table.shown()).toMatchObject({ scenarios: ['Two left', 'Last stone'], scenario: null, frames: { 1: { view: { data: { stones: 7 } } } } });
      table.restart(null, { seed: 'again', seats: 2, options: {}, scenario: 'Two left' });
      expect(table.shown()).toMatchObject({ scenario: 'Two left', frames: { 1: { view: { data: { stones: 2, turn: 2 } } } } });
      take(table, 2, 1);
      const recording = table.recording();
      expect(recording.scenario).toBe('Two left');
      expect(replay(declared, recording).data).toEqual({ stones: 1, turn: 1 });
      const reloaded = createDevTable(declared, { seats: 2, seed: 'again', options: {}, scenario: 'Two left', carried: null, bots: [] });
      expect(reloaded.resume(recording.moves)).toBeUndefined();
      expect(reloaded.shown().frames[1]!.view.data).toEqual({ stones: 1, turn: 1 });
    });

    it('refuses a scenario whose setup throws, leaves out a field the schema declares, or deals a position it cannot show, naming it, keeps the table as it was, and refuses to load rules on one (#2184 review F2)', () => {
      const broken = { ...scenarioGame({ Throws: () => { throw new Error('no such pile'); }, Partial: () => ({ stones: 2 }) as never }), derived: { shared: (shown: { stones: number }) => { if (shown.stones === 0) throw new Error('nothing to count'); return {}; } } } as unknown as GameRules<unknown>;
      const empty = { ...broken, scenarios: { ...broken.scenarios, Empty: () => ({ stones: 0, turn: 1 }) } } as GameRules<unknown>;
      const table = createDevTable(empty, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
      take(table, 1, 1);
      expect(() => table.restart(null, { seed: 'again', seats: 2, options: {}, scenario: 'Throws' })).toThrow('The scenario "Throws" did not start: no such pile');
      expect(() => table.restart(null, { seed: 'again', seats: 2, options: {}, scenario: 'Partial' })).toThrow('The scenario "Partial" did not start: it leaves out turn, which the schema of Stones declares. Give turn a value in the scenario.');
      expect(() => table.restart(null, { seed: 'again', seats: 2, options: {}, scenario: 'Empty' })).toThrow('The scenario "Empty" deals a position dev cannot show: nothing to count');
      expect(table.shown()).toMatchObject({ seed: 'dev', scenario: null, moves: [{ seat: 1 }], frames: { 1: { view: { data: { stones: 6 } } } } });
      expect(() => createDevTable(empty, { seats: 2, seed: 'dev', options: {}, scenario: 'Empty', carried: null, bots: [] })).toThrow('The scenario "Empty" deals a position dev cannot show: nothing to count');
    });

    it('deals from the game\'s own setup, and says so, when reloaded rules no longer declare the scenario', () => {
      const table = createDevTable(stones(3), { seats: 2, seed: 'dev', options: {}, scenario: 'Two left', carried: null, bots: [] });
      expect(table.shown()).toMatchObject({ scenario: null, notice: 'Stones has no scenario "Two left" now, so dev dealt from its own setup.', frames: { 1: { view: { data: { stones: 7 } } } } });
    });
  });

  it('saves what it played as a recording the test kit replays', () => {
    const game = stones(3);
    const table = createDevTable(game, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
    take(table, 1, 2);
    expect(replay(game, table.recording()).data).toEqual({ stones: 5, turn: 2 });
  });

  it('starts a new sitting of a campaign from what the last carried, and saves a recording of it that replays', () => {
    const game = caravan as unknown as GameRules<unknown>;
    const table = createDevTable(game, { seats: 1, seed: 'dev', options: {}, carried: null, bots: [] });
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
    table.restart(carried, { seed: 'dev', seats: 1, options: {} });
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
    const table = createDevTable(camp, { seats: 4, seed: 'dev', options: {}, carried: null, bots: [] });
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
    const table = createDevTable(camp, { seats: 4, seed: 'dev', options: {}, carried: null, bots: [] });
    kindle(table, 1, 1, 0);
    table.play(2, { move: 'gather', picks: {}, step: 0 }, 10);
    table.travel(1);
    expect(table.due()).toBeNull();
    table.travel(2);
    expect(table.due()).toBe(MS_PER_LOG);
  });

  it('resumes into reloaded rules and saves a recording the test kit replays, wakes and all', () => {
    const table = createDevTable(camp, { seats: 4, seed: 'dev', options: {}, carried: null, bots: [] });
    kindle(table, 1, 2, 0);
    table.runDue(2 * MS_PER_LOG);
    const resumed = createDevTable(camp, { seats: 4, seed: 'dev', options: {}, carried: null, bots: [] });
    expect(resumed.resume(table.recording().moves)).toBeUndefined();
    expect(hearth(resumed)).toBe(2 * EMBERS_PER_LOG);
    expect((replay(camp, table.recording()).data as { hearth: number }).hearth).toBe(2 * EMBERS_PER_LOG);
  });

  it('runs the wakes already due before a move made back in time, so the times in the move list never go back', () => {
    const table = createDevTable(camp, { seats: 4, seed: 'dev', options: {}, carried: null, bots: [] });
    kindle(table, 1, 1, 0);
    table.play(2, { move: 'gather', picks: {}, step: 0 }, 10);
    table.travel(1);
    expect(table.play(3, { move: 'gather', picks: {}, step: 0 }, 2 * MS_PER_LOG)).toEqual({ ok: true });
    expect(table.shown().moves.map((step) => ('wake' in step ? step.at : 'now' in step ? step.now : null))).toEqual([0, MS_PER_LOG, 2 * MS_PER_LOG]);
    expect(hearth(table)).toBe(EMBERS_PER_LOG);
  });

  it('refuses a move from a seat the world does not have, naming it', () => {
    expect(createDevTable(camp, { seats: 4, seed: 'dev', options: {}, carried: null, bots: [] }).play(9, { move: 'gather', picks: {}, step: 0 }, 0)).toEqual({ ok: false, reason: 'There is no seat 9 in this game.' });
  });

  it('drops a wake the rules refuse, tells the next showing, and runs the wakes behind it', () => {
    const table = createDevTable(camp, { seats: 4, seed: 'dev', options: {}, carried: null, bots: [] });
    kindle(table, 1, 1, 0);
    kindle(table, 2, 2, 0);
    const reject = (): never => {
      throw new Error('burns are off');
    };
    const broken = { ...camp, wakes: { settleBurn: { ...(campfire.wakes!['settleBurn'] as object), args: reject } } } as GameRules<unknown>;
    const resumed = createDevTable(broken, { seats: 4, seed: 'dev', options: {}, carried: null, bots: [] });
    expect(resumed.resume(table.recording().moves)).toBeUndefined();
    resumed.runDue(3 * MS_PER_LOG);
    expect(resumed.shown().notice).toBe("The wake burn:1 (settleBurn) was dropped: The wake burn:1's stored args do not fit settleBurn: burns are off The wake burn:2 (settleBurn) was dropped: The wake burn:2's stored args do not fit settleBurn: burns are off");
    expect(resumed.shown().notice).toBeUndefined();
    expect(resumed.due()).toBeNull();
  });

  it('offers and takes no undo, as a world on the platform has none', () => {
    const table = createDevTable(camp, { seats: 4, seed: 'dev', options: {}, carried: null, bots: [] });
    kindle(table, 1, 1, 0);
    expect(table.shown().frames[1]!.view.canUndo).toBe(false);
    expect(table.undo(1, { step: table.shown().frames[1]!.view.offers!.step })).toEqual({ ok: false, reason: 'A world has no undo, in dev or on the platform.' });
    const lounge = createDevTable(hall as unknown as GameRules<unknown>, { seats: LOUNGERS, seed: 'dev', options: {}, carried: null, bots: [] });
    expect(lounge.play(1, { move: 'move', picks: { to: 'garden' }, step: 0 }, 0)).toEqual({ ok: true });
    expect(lounge.shown().frames[1]!.view.canUndo).toBe(false);
  });
});

describe("the dev host's table loads a world's partitions as the platform does", () => {
  const FAILED = "The game's rules failed, so nothing changed: ";
  const UNLISTED = `${FAILED}Rules cannot list every partition of a world: that would load all of them. Keep the keys you need in a partition of their own, such as an index, and read those.`;
  const TOO_MANY = `${FAILED}the move reached for more partitions 50 times. For the game's developer: give it a hint naming what it loads.`;
  const both = () => [1, 2];
  const warren = worldRulesFor(defineSchema({ rooms: zone(piece({ seenBy: value<number[]>(), next: value<string>() }), { see: 'each' }), found: value<number>() }), { wakes: wakes<{ collapse: null }>() });
  const length = 50;
  // Every room but the first is one no seat sees, each naming the next.
  const game = warren.world({
    name: 'Warren',
    seats: 2,
    setup: () => ({ rooms: Object.fromEntries(Array.from({ length }, (_, k) => [`r${k}`, { seenBy: k === 0 ? [1] : [], next: `r${k + 1}` }])), found: 0 }),
    moves: {
      count: warren.move({ label: 'Count', who: both }).apply(({ draft }) => {
        draft.found = Object.keys(draft.rooms).length;
      }),
      delve: warren.move({ label: 'Delve', who: both }).apply(({ draft }) => {
        for (let at = 'r0'; draft.rooms[at] !== undefined; at = draft.rooms[at]!.next) draft.found += 1;
      }),
      jump: warren.move({ label: 'Jump', who: both }).choose('to', ({ state }) => Object.keys(state.rooms)).apply(() => {}),
      peer: warren
        .move({ label: 'Peer', who: both })
        .choose('to', ({ state }) => [state.rooms['r7']!.next])
        .apply(({ draft, picks }) => {
          draft.rooms[picks.to]!.seenBy = both();
        }),
      shake: warren.move({ label: 'Shake', who: both }).apply(({ now, wake }) => wake('collapse', { at: now + 1000, move: 'collapse', args: null })),
    },
    wakes: { collapse: warren.wake({ args: () => null, apply: ({ draft }) => void Object.keys(draft.rooms) }) },
    presence: { arrive: ({ draft }) => void Object.keys(draft.rooms) },
  }) as unknown as GameRules<unknown>;
  const dug = () => createDevTable(game, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
  const move = (table: ReturnType<typeof createDevTable>, seat: number, name: string, picks = {}) => table.play(seat, { move: name, picks, step: table.shown().frames[seat]!.view.offers!.step }, 0);

  it('fails a move that lists a field of partitions, or keeps reaching for more of them, in the words the platform uses', () => {
    const table = dug();
    expect(() => move(table, 1, 'count')).toThrow(UNLISTED);
    expect(() => move(table, 2, 'delve')).toThrow(TOO_MANY);
    expect(table.shown()).toMatchObject({ moves: [], data: { found: 0 } });
  });

  it('fails a pick whose options list a field of partitions, and loads what the options of another read', () => {
    const table = dug();
    expect(() => table.nextPick(1, { move: 'jump', picks: {} })).toThrow(UNLISTED);
    expect(table.nextPick(1, { move: 'peer', picks: {} })).toEqual({ ok: true, next: { name: 'to', kind: 'choose', options: ['r8'] } });
    expect(move(table, 1, 'peer', { to: 'r8' })).toEqual({ ok: true });
    expect(Object.keys((table.shown().data as { rooms: object }).rooms)).toHaveLength(length);
  });

  it('fails a wake and a presence handler that list a field of partitions', () => {
    const table = dug();
    expect(move(table, 1, 'shake')).toEqual({ ok: true });
    table.runDue(1000);
    expect(table.shown().notice).toBe(`The wake collapse (collapse) was dropped: ${UNLISTED}`);
    expect(() => table.presence(1, 'arrive', 1000)).toThrow(UNLISTED);
  });

  it('gives every move a time, so one that hands on all its tools runs in a world with no wakes', () => {
    const plain = worldRulesFor(defineSchema({ waves: value<number>() }));
    const wave = plain.move({ label: 'Wave', who: both }).apply(({ draft, ...tools }) => {
      draft.waves += Object.keys(tools).length > 0 ? 1 : 0;
    });
    const porch = plain.world({ name: 'Porch', seats: 2, setup: () => ({ waves: 0 }), moves: { wave } }) as unknown as GameRules<unknown>;
    const table = createDevTable(porch, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
    expect(table.play(1, { move: 'wave', picks: {}, step: 0 }, 5)).toEqual({ ok: true });
    expect(table.shown()).toMatchObject({ moves: [{ seat: 1, move: 'wave', now: 5 }], data: { waves: 1 } });
  });

  it('does not say nothing changed when the move was made and a seat cannot be shown the world after it', () => {
    const sealing = warren.move({ label: 'Seal', who: both }).apply(({ draft }) => {
      draft.rooms['r0']!.seenBy = [];
    });
    const peek = warren.move({ label: 'Peek', who: () => [1], when: ({ state }) => state.rooms['r0']!.next !== '' || 'It is sealed.' }).apply(() => {});
    const table = createDevTable({ ...game, moves: { sealing, peek } } as unknown as GameRules<unknown>, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
    expect(move(table, 1, 'sealing')).toEqual({ ok: true });
    expect(table.recording().moves).toHaveLength(1);
    expect(() => table.shown()).toThrow(/^A move's who or when read rooms\/r0, which seat 1 does not see\./);
  });

  it('says why in the same words when reloaded rules fail a move already made', () => {
    const table = dug();
    move(table, 1, 'peer', { to: 'r8' });
    const listing = { ...game, moves: { ...game.moves, peer: game.moves['count']! } };
    const made = table.recording().moves.map((step) => ({ ...step, picks: {} }));
    expect(createDevTable(listing, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] }).resume(made)).toBe(`Move 1 no longer plays under the changed rules, so the table stands after move 0: ${UNLISTED}`);
  });

  it('shows each seat the partitions it sees alone, with no face-down entry for the rest', () => {
    const shown = dug().shown();
    const rooms = (frame: { readonly view: { readonly data: unknown } }) => (frame.view.data as { rooms: unknown }).rooms;
    expect(rooms(shown.frames[1]!)).toEqual([{ faceDown: false, id: 'r0', piece: { seenBy: [1], next: 'r1' } }]);
    expect(rooms(shown.frames[2]!)).toEqual([]);
    expect(rooms(shown.watcher)).toEqual([]);
  });
});

describe("the dev host's table warns of a world the platform would refuse as too big", () => {
  const cellar = worldRulesFor(defineSchema({ crates: perSeat(value<string>(), { see: 'owner' }), sign: value<string>() }));
  const everyone = () => [1, 2];
  const game = cellar.world({
    name: 'Cellar',
    seats: 2,
    setup: () => ({ crates: { 1: '', 2: '' }, sign: '' }),
    moves: {
      stack: cellar.move({ label: 'Stack', who: everyone }).apply(({ draft, seat }) => {
        draft.crates[seat] += 'c'.repeat(4096);
      }),
      paint: cellar.move({ label: 'Paint', who: everyone }).apply(({ draft }) => {
        draft.sign = 's'.repeat(4096);
      }),
    },
  }) as unknown as GameRules<unknown>;
  const opened = () => createDevTable(game, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [], maxStateBytes: 8 * 1024 });
  const move = (table: ReturnType<typeof createDevTable>, seat: number, name: string) => table.play(seat, { move: name, picks: {}, step: table.shown().frames[seat]!.view.offers!.step }, 0);
  const tooBig = (who: string, size: string) => `The platform would refuse this world as it stands: what ${who} sees of the world may take ${size}, over the 8.0 KB the platform carries. For the game's developer: show each seat fewer or smaller partitions.`;

  it('names the one seat a move took past the limit, plays on, and drops the warning when the table goes back', () => {
    const table = opened();
    expect(table.shown().tooBig).toBeNull();
    expect(move(table, 2, 'stack')).toEqual({ ok: true });
    expect(table.shown().tooBig).toBe(tooBig('seat 2', '9.4 KB'));
    expect(table.shown().tooBig).toBe(tooBig('seat 2', '9.4 KB'));
    expect(move(table, 1, 'stack')).toEqual({ ok: true });
    expect(table.shown()).toMatchObject({ at: 2, tooBig: tooBig('seat 1', '9.4 KB') });
    table.travel(0);
    expect(table.shown().tooBig).toBeNull();
  });

  it('says every seat when what everyone sees is already too much', () => {
    const table = opened();
    move(table, 1, 'paint');
    expect(table.shown().tooBig).toBe(tooBig('every seat', '13.3 KB'));
  });

  it("holds a world to the platform's own limit, and warns of no table game", () => {
    const table = createDevTable(game, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
    move(table, 1, 'paint');
    expect(table.shown().tooBig).toBeNull();
    expect(createDevTable(cribbage as unknown as GameRules<unknown>, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [], maxStateBytes: 1 }).shown().tooBig).toBeNull();
  });
});

describe("the dev host's debug panel", () => {
  const crib = cribbage as unknown as GameRules<unknown>;

  it('shows the whole data with every hand, marks the fields some seat is not shown, and shows each seat its own hand', () => {
    const shown = createDevTable(crib, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] }).shown();
    const { hands } = shown.data as { hands: Record<number, Record<string, unknown>> };
    expect(Object.keys(hands[1]!)).toHaveLength(6);
    expect(Object.keys(hands[2]!)).toHaveLength(6);
    expect(shown.hidden).toEqual([
      { path: 'deck', see: 'nobody' },
      { path: 'hands', see: 'owner' },
      { path: 'crib', see: 'nobody' },
    ]);
    const mine = (seat: number) => Object.keys((shown.frames[seat]!.view.data as { hands: { mine: Record<string, unknown> } }).hands.mine);
    expect(mine(1)).toEqual(Object.keys(hands[1]!));
    expect(mine(2)).toEqual(Object.keys(hands[2]!));
  });

  it('marks a hidden field inside the pieces of a zone and the copies of a per-seat field by its path', () => {
    const secretive = rulesFor(defineSchema({ pieces: zone(piece({ secret: value<number>({ see: 'nobody' }) })), notes: perSeat(value<{ plan: string }>()) }));
    const game = secretive.game({ name: 'Secretive', players: { min: 1, max: 1 }, setup: () => ({ pieces: {}, notes: { 1: { plan: '' } } }), moves: {}, after: (_, { end }) => end({ draw: true }) }) as unknown as GameRules<unknown>;
    expect(createDevTable(game, { seats: 1, seed: 'dev', options: {}, carried: null, bots: [] }).shown().hidden).toEqual([{ path: 'pieces.*.secret', see: 'nobody' }]);
  });

  describe('an edit', () => {
    const tokens = rulesFor(defineSchema({ tokens: value<Record<string, number>>(), turn: value<number>() }));
    const game = tokens.game({
      name: 'Tokens',
      players: { min: 2, max: 2 },
      setup: ({ newId }) => ({ tokens: { [newId()]: 1, [newId()]: 2 }, turn: 1 }),
      moves: {
        make: tokens
          .move({ label: 'Make', who: (state) => state.turn })
          .apply(({ draft, seat, newId }) => {
            draft.tokens[newId()] = seat;
            draft.turn = 3 - seat;
          }),
      },
    }) as unknown as GameRules<unknown>;
    const make = (table: ReturnType<typeof createDevTable>, seat: number) => {
      const answer = table.play(seat, { move: 'make', picks: {}, step: table.shown().frames[seat]!.view.offers!.step }, 0);
      if (!answer.ok) throw new Error(answer.reason);
    };

    it('starts the table again from the edited data with the ids and steps it had, so a new piece takes a new id, and saves a recording that replays', () => {
      const table = createDevTable(game, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
      make(table, 1);
      const start = table.edit({ tokens: { 1: 2, 3: 2 }, turn: 2 });
      expect(table.shown()).toMatchObject({ moves: [], at: 0, data: { tokens: { 1: 2, 3: 2 }, turn: 2 } });
      make(table, 2);
      expect(table.shown().data).toEqual({ tokens: { 1: 2, 3: 2, 4: 2 }, turn: 1 });
      const recording = table.recording();
      expect(recording).toMatchObject({ position: start, moves: [{ seat: 2, move: 'make' }] });
      expect(replay(game, recording).data).toEqual({ tokens: { 1: 2, 3: 2, 4: 2 }, turn: 1 });
      const reloaded = createDevTable(game, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [], edited: start });
      expect(reloaded.resume(recording.moves)).toBeUndefined();
      expect(reloaded.shown().data).toEqual({ tokens: { 1: 2, 3: 2, 4: 2 }, turn: 1 });
    });

    it('edits the position the table stands at when it has gone back in the move list, and a new game deals from setup again', () => {
      const table = createDevTable(game, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
      make(table, 1);
      make(table, 2);
      table.travel(1);
      table.edit({ tokens: { 3: 1 }, turn: 2 });
      make(table, 2);
      expect(table.shown().data).toEqual({ tokens: { 3: 1, 4: 2 }, turn: 1 });
      table.restart(null, { seed: 'dev', seats: 2, options: {} });
      expect(table.shown().data).toEqual({ tokens: { 1: 1, 2: 2 }, turn: 1 });
      expect(table.recording().position).toBeUndefined();
    });

    // Taking the last stone moves the game to a phase with no move in it, and ends it.
    const phased = rulesFor(defineSchema({ phase: value<'play' | 'over'>(), stones: value<number>() }), { phase: 'phase' });
    const last = phased.game({
      name: 'Last',
      players: { min: 1, max: 1 },
      setup: () => ({ phase: 'play', stones: 1 }),
      moves: {
        take: phased.move({ label: 'Take', phase: 'play', who: () => 1 }).apply(({ draft, end }) => {
          draft.stones -= 1;
          if (draft.stones > 0) return;
          draft.phase = 'over';
          end({ winners: [1] });
        }),
      },
    }) as unknown as GameRules<unknown>;

    it('keeps an ended game over when the edit leaves nobody a move, plays on when it leaves one, and records the ending (#2226 review F4, F5)', () => {
      const table = createDevTable(last, { seats: 1, seed: 'dev', options: {}, carried: null, bots: [] });
      table.play(1, { move: 'take', picks: {}, step: 0 }, 0);
      expect(table.recording().ending).toEqual({ winners: [1] });
      const start = table.edit({ phase: 'over', stones: 5 });
      expect(table.shown()).toMatchObject({ data: { phase: 'over', stones: 5 }, frames: { 1: { ending: { winners: [1] } } } });
      expect(replay(last, JSON.parse(JSON.stringify(table.recording())) as ReturnType<typeof table.recording>).data).toEqual({ phase: 'over', stones: 5 });
      expect(createDevTable(last, { seats: 1, seed: 'dev', options: {}, carried: null, bots: [], edited: start }).shown().frames[1]!.ending).toEqual({ winners: [1] });
      table.edit({ phase: 'play', stones: 5 });
      expect(table.shown()).toMatchObject({ awaiting: [1], frames: { 1: { ending: null } } });
    });

    it('refuses an edit of a game still in play that leaves nobody a move, naming the edit (#2226 review F5)', () => {
      const table = createDevTable(last, { seats: 1, seed: 'dev', options: {}, carried: null, bots: [] });
      expect(() => table.edit({ phase: 'over', stones: 0 })).toThrow('The edit makes a position dev cannot show: Last is stuck in the phase "over"');
      expect(table.shown().data).toEqual({ phase: 'play', stones: 1 });
    });

    it('refuses an edit that leaves out a field the schema declares, naming it, and keeps the table as it was', () => {
      const table = createDevTable(game, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
      make(table, 1);
      expect(() => table.edit({ tokens: {} })).toThrow('The edit leaves out turn, which the schema of Tokens declares. Give turn a value.');
      expect(table.shown()).toMatchObject({ moves: [{ seat: 1 }], data: { tokens: { 1: 1, 2: 2, 3: 1 }, turn: 2 } });
    });

    it("deals from the deal, drops the moves made from the edit, and says so, when reloaded rules declare a field the edited start leaves out (#2185 review F2, F7)", () => {
      const table = createDevTable(game, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
      const start = table.edit({ tokens: {}, turn: 2 });
      make(table, 2);
      const grown = { ...game, schema: defineSchema({ tokens: value<Record<string, number>>(), turn: value<number>(), round: value<number>() }), setup: () => ({ tokens: {}, turn: 1, round: 1 }) } as GameRules<unknown>;
      const reloaded = createDevTable(grown, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [], edited: start });
      expect(reloaded.resume(table.recording().moves)).toBeUndefined();
      expect(reloaded.shown()).toMatchObject({ moves: [], notice: 'The edited start leaves out round, which the schema of Tokens declares now, so dev dealt from its own setup and dropped the moves made from the edit.', data: { round: 1 } });
      expect(reloaded.edited()).toBeNull();
      const scenario = { ...grown, scenarios: { Late: () => ({ tokens: {}, turn: 2, round: 9 }) } } as GameRules<unknown>;
      const dealt = createDevTable(scenario, { seats: 2, seed: 'dev', options: {}, scenario: 'Late', carried: null, bots: [], edited: start });
      expect(dealt.shown()).toMatchObject({ notice: 'The edited start leaves out round, which the schema of Tokens declares now, so dev dealt from the scenario "Late" and dropped the moves made from the edit.', data: { round: 9 } });
    });

    it('issues ids past every id the edit holds, and moves each seat on a step, so a move sent from the board before the edit is refused (#2185 review F1, F4)', () => {
      const table = createDevTable(game, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
      const before = table.shown().frames[1]!.view.offers!.step;
      table.edit({ tokens: { 1: 1, 2: 2, 7: 1 }, turn: 1 });
      expect(table.play(1, { move: 'make', picks: {}, step: before }, 0)).toMatchObject({ ok: false, reason: expect.stringContaining('earlier step') });
      make(table, 1);
      expect(table.shown().data).toEqual({ tokens: { 1: 1, 2: 2, 7: 1, 8: 1 }, turn: 2 });
    });

    it('starts a reloaded table from a frozen copy of the edit, as rules that change state by mistake throw on any other table (#2185 review F3)', () => {
      const start = createDevTable(game, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] }).edit({ tokens: {}, turn: 1 });
      const make = game.moves['make'] as unknown as { readonly options: object };
      const careless = { ...game, moves: { make: { ...make, options: { ...make.options, who: (state: { tokens: object }) => (Object.assign(state.tokens, { 9: 1 }), 1) } } } } as unknown as GameRules<unknown>;
      expect(() => createDevTable(careless, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] }).shown()).toThrow('not extensible');
      expect(() => createDevTable(careless, { seats: 2, seed: 'dev', options: {}, carried: null, bots: [], edited: structuredClone(start) })).toThrow('not extensible');
    });

    it('is refused for a world, whose presence and pending wakes a new start would clear', () => {
      const table = createDevTable(camp, { seats: 4, seed: 'dev', options: {}, carried: null, bots: [] });
      expect(() => table.edit(table.shown().data)).toThrow("Dev edits a table game's state, not a world's: starting Campfire again would clear who is present and the wakes pending.");
    });
  });
});

describe("the players the dev host's table names", () => {
  it('names every seat of a table game by its number, and marks the seats its bots play', () => {
    const table = createDevTable(stones(3), { seats: 2, seed: 'dev', options: {}, carried: null, bots: [2] });
    expect(table.shown().players).toEqual([{ seat: 1, name: 'Seat 1' }, { seat: 2, name: 'Seat 2 (bot)' }]);
  });

  it("names a world's seats from when they arrive until they leave, as the world holds them", () => {
    const table = createDevTable(notes as unknown as GameRules<unknown>, { seats: WANDERERS, seed: 'dev', options: {}, carried: null, bots: [] });
    expect(table.shown().players).toEqual([]);
    table.presence(3, 'arrive', 0);
    table.presence(1, 'arrive', 0);
    table.presence(1, 'depart', 1);
    expect(table.shown().players).toEqual([{ seat: 1, name: 'Seat 1' }, { seat: 3, name: 'Seat 3' }]);
    table.presence(3, 'leave', 2);
    expect(table.shown().players).toEqual([{ seat: 1, name: 'Seat 1' }]);
  });
});

describe("the dev host's table for a world with presence handlers", () => {
  const hall = notes as unknown as GameRules<unknown>;
  const log = (table: ReturnType<typeof createDevTable>, seat: number) => table.shown().frames[seat]!.log;

  it("runs a seat's arrive, depart and leave into the move list, with the wakes due before them first, and saves a recording the test kit replays", () => {
    const table = createDevTable(hall, { seats: WANDERERS, seed: 'dev', options: {}, carried: null, bots: [] });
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
    const table = createDevTable(camp, { seats: 4, seed: 'dev', options: {}, carried: null, bots: [] });
    expect(table.presence(1, 'arrive', 0)).toEqual({ ok: true });
    expect(table.shown().moves).toEqual([{ presence: 'arrive', seat: 1, now: 0 }]);
    const game = createDevTable(stones(3), { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
    game.presence(1, 'arrive', 0);
    expect(game.shown()).toMatchObject({ moves: [], isWorld: false });
    table.travel(0);
    table.presence(2, 'arrive', 1);
    expect(table.shown()).toMatchObject({ at: 0, moves: [{ presence: 'arrive', seat: 1 }] });
  });

  it('counts a seat present from its last presence step in the moves the table stands after', () => {
    const table = createDevTable(hall, { seats: WANDERERS, seed: 'dev', options: {}, carried: null, bots: [] });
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

describe("the dev host's table for a world with many seats", () => {
  const plain = worldRulesFor(defineSchema({ steps: value<number>() }));
  const everyone = Array.from({ length: 500 }, (_, i) => i + 1);
  // How many times a seat's moves have been worked out.
  let listed = 0;
  const who = () => {
    listed += 1;
    return everyone;
  };
  const crowd = plain.world({
    name: 'Crowd',
    seats: 500,
    setup: () => ({ steps: 0 }),
    moves: { step: plain.move({ label: 'Step', who }).apply(({ draft }) => void (draft.steps += 1)) },
  }) as unknown as GameRules<unknown>;
  const crowded = () => {
    const table = createDevTable(crowd, { seats: 500, seed: 'dev', options: {}, carried: null, bots: [] });
    table.presence(3, 'arrive', 0);
    table.play(3, { move: 'step', picks: {}, step: 0 }, 1);
    listed = 0;
    return table;
  };

  it('works out only the seats the world holds or somebody looks at (#2267)', () => {
    const table = crowded();
    expect(table.shown([3])).toMatchObject({ players: [{ seat: 3, name: 'Seat 3' }], awaiting: [3] });
    const forOne = listed;
    listed = 0;
    expect(Object.keys(table.shown([3, 400]).frames)).toEqual(['3', '400']);
    expect(listed).toBe(2 * forOne);
    expect(Object.keys(table.shown([3]).frames)).toEqual(['3']);
    expect(table.shown([3, 400]).frames[400]).toMatchObject({ view: { data: { steps: 1 }, offers: { moves: [{ move: 'step', available: true }] } } });
  });

  it('still waits on a player whose tab has closed, until they give up their seat (#2267)', () => {
    const table = crowded();
    table.presence(5, 'arrive', 2);
    table.presence(5, 'depart', 3);
    expect(table.shown([3])).toMatchObject({ players: [{ seat: 3 }, { seat: 5 }], awaiting: [3, 5] });
    table.presence(5, 'leave', 4);
    expect(table.shown([3])).toMatchObject({ players: [{ seat: 3 }], awaiting: [3] });
  });

  it("works out no seat's moves to find that no bot plays (#2267)", () => {
    const table = crowded();
    expect(table.owed()).toBeNull();
    expect(listed).toBe(0);
  });

  it('shows every seat of a table game, whoever looks', () => {
    const table = createDevTable(stones(3), { seats: 2, seed: 'dev', options: {}, carried: null, bots: [] });
    expect(Object.keys(table.shown([1]).frames)).toEqual(['1', '2']);
  });
});

describe("the dev host's table for a world its rules end", () => {
  const ending = season as unknown as GameRules<unknown>;

  it('shows the world complete with no winners, runs no wake after the end, and records no presence change', () => {
    const table = createDevTable(ending, { seats: SEASON_SEATS, seed: 'dev', options: {}, carried: null, bots: [] });
    expect(table.play(STEWARD, { move: 'open', picks: {}, step: 0 }, 0)).toEqual({ ok: true });
    expect(table.play(STEWARD, { move: 'call', picks: {}, step: 1 }, 10)).toEqual({ ok: true });
    expect(table.shown().frames[2]).toMatchObject({ ending: { winners: [] }, view: { offers: { moves: [] } } });
    expect(table.due()).toBeNull();
    expect(table.presence(2, 'arrive', 20)).toEqual({ ok: true });
    expect(table.shown()).toMatchObject({ moves: [{ move: 'open' }, { move: 'call' }] });
    expect(table.shown().notice).toBeUndefined();
  });

  it('records no presence change that arrives after a wake due before it has ended the world', () => {
    const table = createDevTable(ending, { seats: SEASON_SEATS, seed: 'dev', options: {}, carried: null, bots: [] });
    table.play(STEWARD, { move: 'open', picks: {}, step: 0 }, 0);
    expect(table.presence(2, 'arrive', SEASON_MS + 1)).toEqual({ ok: true });
    expect(table.shown().moves).toMatchObject([{ move: 'open' }, { wake: 'noon' }, { wake: 'close' }]);
  });
});
