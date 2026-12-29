import { describe, expect, expectTypeOf, it } from 'vitest';
import path from 'node:path';
import ts from 'typescript';
import { toPosix } from '../cli/lib/posix-path.js';
import { fileURLToPath } from 'node:url';
import { defineSchema, nextPick, nextSeat, offers, perSeat, piece, play, rulesFor, start, value, zone, type MovesOf, type PicksOf, type State, type StateOf } from './index.js';

// Links the files the snippets below compile against, so `--changed` runs this test when it changes; nothing loads.
import.meta.glob(['./*.ts', '../types/node-globals.d.ts']);

const HERE = path.dirname(fileURLToPath(import.meta.url));
// TypeScript names every file with /, so the snippet is named that way to be recognised when asked for.
const SNIPPET = toPosix(path.join(HERE, 'moves.snippet.ts'));

function compile(text: string): string[] {
  const options: ts.CompilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true, noEmit: true, skipLibCheck: true };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (file, language) => (file === SNIPPET ? ts.createSourceFile(file, text, language, true) : getSourceFile(file, language));
  const fileExists = host.fileExists.bind(host);
  host.fileExists = (file) => file === SNIPPET || fileExists(file);
  const program = ts.createProgram([SNIPPET], options, host);
  return ts.getPreEmitDiagnostics(program).map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
}
// Built once, at the top of the file, where no test timeout applies.
const EMPTY_STAGE = compile(`
import { defineSchema, rulesFor, value } from './index.js';
const { move } = rulesFor(defineSchema({ total: value<number>() }));
export const pass = move({ label: 'Pass', who: () => 1 })
  .choose('card', () => [])
  .apply(({ draft }) => { draft.total += 1; });
`);

const card = piece({ rank: value<number>() });
const schema = defineSchema({
  phase: value<'bid' | 'play'>(),
  turn: value<number>(),
  bids: perSeat(value<number | null>()),
  hands: perSeat(zone(card)),
  table: zone(card),
  deals: value<number>(),
});
type Data = StateOf<typeof schema>;
const rules = rulesFor(schema, { phase: 'phase' });
const { move } = rules;

const bid = move({ label: 'Bid', prompt: 'Bid how many tricks you will take', phase: 'bid', group: 'Bidding', who: (state) => [1, 2].filter((seat) => state.bids[seat] === null) })
  .number('tricks', () => ({ min: 0, max: 3 }))
  .apply(({ draft, seat, picks }) => {
    draft.bids[seat] = picks.tricks;
  });

const playCard = move({
  label: 'Play a card',
  phase: 'play',
  order: 1,
  who: (state) => state.turn,
  when: ({ state, seat }) => (Object.keys(state.hands[seat]!).length > 0 ? true : 'You have no cards left'),
})
  .choose('card', ({ state, seat }) => Object.keys(state.hands[seat]!), 'Choose a card')
  .chooseMany('also', ({ state, seat, picks }) => ({ from: Object.keys(state.hands[seat]!).filter((id) => id !== picks.card), min: 0, max: 1 }))
  .check(({ state, seat, picks }) => (picks.also.length === 0 || state.hands[seat]![picks.also[0]!]!.rank !== state.hands[seat]![picks.card]!.rank ? true : 'Two cards of one rank cannot be played together'))
  .apply(({ draft, seat, picks }) => {
    for (const id of [picks.card, ...picks.also]) {
      draft.table[id] = draft.hands[seat]![id]!;
      delete draft.hands[seat]![id];
    }
    draft.turn = 3 - seat;
  });

const pass = move({ label: 'Pass', phase: 'play', order: 0, who: (state) => state.turn }).apply(({ draft, seat }) => {
  draft.turn = 3 - seat;
});

const game = rules.game({
  name: 'Test',
  players: { min: 1, max: 4 },
  setup: ({ perSeat: eachSeat }) => ({ phase: 'bid', turn: 1, bids: eachSeat(() => null), hands: eachSeat(() => ({})), table: {}, deals: 0 }),
  after: (draft, { newId }) => {
    if (draft.phase === 'bid' && Object.values(draft.bids).every((tricks) => tricks !== null)) {
      draft.phase = 'play';
      for (const seat of [1, 2]) for (const rank of [5, 5, 9]) draft.hands[seat]![newId()] = { rank };
      draft.deals += 1;
    }
  },
  moves: { bid, playCard, pass },
});

function played(state: State<Data>, seat: number, name: string, picks: Record<string, unknown> = {}): State<Data> {
  const result = play(game, state, { seat, move: name, picks, step: state.steps[seat]! });
  if (!result.ok) throw new Error(result.reason);
  return result.state;
}

function inPlay(): State<Data> {
  return played(played(start(game, { seed: 's', seats: 2 }).state, 1, 'bid', { tricks: 1 }), 2, 'bid', { tricks: 2 });
}

describe('moves', () => {
  it('refuses a bare move object and types each pick inside apply', () => {
    rules.game({
      name: 'Test',
      players: { min: 1, max: 4 },
      setup: () => ({ phase: 'bid', turn: 1, bids: {}, hands: {}, table: {}, deals: 0 }),
      // @ts-expect-error a move is made by `rulesFor(schema).move`, never written as an object
      moves: { pass: { label: 'Pass', who: () => 1, apply: () => {} } },
    });
    move({ label: 'Typed', who: () => 1 })
      .choose('card', () => ['a', 'b'] as const)
      .chooseMany('more', () => ({ from: [1, 2], min: 0, max: 2 }))
      .number('count', () => ({ min: 1, max: 2 }))
      .text('note', () => ({ minLength: 0, maxLength: 20 }))
      .apply(({ picks }) => {
        expectTypeOf(picks).toEqualTypeOf<{ readonly card: 'a' | 'b'; readonly more: readonly (1 | 2)[]; readonly count: number; readonly note: string }>();
      });
  });

  it('types each move by name and the picks it takes, for a UI to import', () => {
    const typed = rules.game({
      name: 'Typed',
      players: { min: 1, max: 4 },
      setup: () => ({ phase: 'bid', turn: 1, bids: {}, hands: {}, table: {}, deals: 0 }),
      moves: {
        bid: move({ label: 'Bid', who: () => 1 })
          .number('amount', () => ({ min: 1, max: 9 }))
          .apply(() => {}),
        pass: move({ label: 'Pass', who: () => 1 }).apply(() => {}),
      },
    });
    expectTypeOf<keyof MovesOf<typeof typed>>().toEqualTypeOf<'bid' | 'pass'>();
    expectTypeOf<PicksOf<typeof typed, 'bid'>>().toEqualTypeOf<{ readonly amount: number }>();
    expectTypeOf<PicksOf<typeof typed, 'pass'>>().toEqualTypeOf<{}>();
  });

  it('refuses a move from a phase the game does not have', () => {
    // @ts-expect-error 'score' is not a value of this game's phase field
    move({ label: 'Stray', phase: 'score', who: () => 1 });
    // @ts-expect-error a game that names no phase field has no phases
    rulesFor(schema).move({ label: 'Stray', phase: 'bid', who: () => 1 });
    // @ts-expect-error the phase field holds strings
    rulesFor(schema, { phase: 'turn' });
  });

  it("refuses an optional answer to a reaction, which the table always waits on", () => {
    const asked = rulesFor(schema).reaction({ label: 'A challenge', asks: () => null });
    // @ts-expect-error a reaction's answer is waited on, so it cannot be optional
    expect(() => asked.move({ label: 'Answer', optional: true })).toThrow('Answer answers A challenge, which the table waits on, so it cannot be optional. Leave optional out.');
    const shared = { label: 'Answer', optional: true as const };
    expect(() => asked.move(shared)).toThrow('Answer answers A challenge, which the table waits on, so it cannot be optional. Leave optional out.');
  });

  it('says plainly when a pick stage can never offer an option', () => {
    const [message] = EMPTY_STAGE;
    expect(message).toMatch(/can never offer an option/);
    expect(message!.length).toBeLessThan(300);
  });

  it('runs after once setup is done and after every move, so a game deals and advances on its own', () => {
    const first = start(game, { seed: 's', seats: 2 }).state;
    expect(first.data.phase).toBe('bid');
    const dealt = inPlay();
    expect(dealt.data.phase).toBe('play');
    expect(dealt.data.deals).toBe(1);
    expect(Object.keys(dealt.data.hands[1]!)).toHaveLength(3);
  });

  it('tells who, when, each pick, apply, after and asks how many seats the game has, so a rule can pass the turn', () => {
    const ring = rulesFor(defineSchema({ turn: value<number>(), passes: value<number>(), asked: value<boolean>() }));
    const pass = ring
      .move({ label: 'Pass', who: (state) => state.turn, when: ({ seats }) => (seats === 3 ? true : 'three seats') })
      .choose('to', ({ seat, seats }) => [nextSeat(seat, seats)])
      .apply(({ draft, picks, seats }) => {
        draft.turn = picks.to;
        draft.passes += seats;
      });
    const ask = ring.reaction({ label: 'everyone', asks: (state, seats) => (state.asked ? Array.from({ length: seats }, (_, i) => i + 1) : null) });
    const nod = ask.move({ label: 'Nod' }).apply(({ draft }) => {
      draft.asked = false;
    });
    const circle = ring.game({
      name: 'Ring',
      players: { min: 3, max: 3 },
      setup: () => ({ turn: 1, passes: 0, asked: false }),
      after: (draft, { seats }) => {
        if (draft.passes === seats * 2) draft.asked = true;
      },
      moves: { pass, nod },
    });
    let state = start(circle, { seed: 's', seats: 3 }).state;
    for (const seat of [1, 2]) {
      const result = play(circle, state, { seat, move: 'pass', picks: { to: nextSeat(seat, 3) }, step: state.steps[seat]! });
      if (!result.ok) throw new Error(result.reason);
      state = result.state;
    }
    expect(state.data).toEqual({ turn: 3, passes: 6, asked: true });
    expect([1, 2, 3].map((seat) => offers(circle, state)[seat]!.moves.find((offer) => offer.move === 'nod')?.available)).toEqual([true, true, true]);
  });

  it('throws when an answer to a reaction changes nothing, since the reaction would ask the same seat forever', () => {
    const duel = rulesFor(defineSchema({ hit: value<boolean>() }));
    const struck = duel.reaction({ label: 'a block', asks: (state) => (state.hit ? 2 : null) });
    const shrug = struck.move({ label: 'Shrug' }).apply(() => {});
    const block = struck.move({ label: 'Block' }).apply(({ draft }) => {
      draft.hit = false;
    });
    const game = duel.game({ name: 'Duel', players: { min: 2, max: 2 }, setup: () => ({ hit: true }), moves: { shrug, block, wait: duel.move({ label: 'Wait', who: () => 1 }).apply(() => {}) } });
    const first = start(game, { seed: 's', seats: 2 }).state;
    expect(() => play(game, first, { seat: 2, move: 'shrug', picks: {}, step: 0 })).toThrow(
      'Duel: Shrug answers a block but changed nothing, so a block still asks seat 2 and the table would wait on it forever. Make every answer change the state so that asks stops naming the seat.',
    );
    expect(play(game, first, { seat: 2, move: 'block', picks: {}, step: 0 }).ok).toBe(true);
  });

  it('offers every seat its moves, with a reason on each move it cannot make', () => {
    const bidding = start(game, { seed: 's', seats: 2 }).state;
    expect(offers(game, bidding)[1]!.moves).toEqual([{ move: 'bid', label: 'Bid', prompt: 'Bid how many tricks you will take', group: 'Bidding', order: 0, available: true }]);
    const onlyTwo = played(bidding, 1, 'bid', { tricks: 0 });
    expect(offers(game, onlyTwo)[1]!.moves).toEqual([]);
    expect(offers(game, onlyTwo)[2]!.moves.map((offer) => offer.move)).toEqual(['bid']);

    let state = inPlay();
    expect(offers(game, state)[1]!.moves.map((offer) => offer.move)).toEqual(['pass', 'playCard']);
    for (let i = 0; i < 3; i += 1) {
      const [id] = Object.keys(state.data.hands[1]!);
      state = played(played(state, 1, 'playCard', { card: id, also: [] }), 2, 'pass');
    }
    expect(offers(game, state)[1]!.moves[1]).toMatchObject({ move: 'playCard', available: false, reason: 'You have no cards left' });
  });

  it('gives the options of each pick in turn, from the earlier picks', () => {
    const state = inPlay();
    const [a, b, c] = Object.keys(state.data.hands[1]!);
    expect(nextPick(game, state, { seat: 1, move: 'playCard', picks: {} })).toEqual({ ok: true, next: { name: 'card', kind: 'choose', prompt: 'Choose a card', options: [a, b, c] } });
    expect(nextPick(game, state, { seat: 1, move: 'playCard', picks: { card: b } })).toEqual({ ok: true, next: { name: 'also', kind: 'chooseMany', from: [a, c], min: 0, max: 1 } });
    expect(nextPick(game, state, { seat: 1, move: 'playCard', picks: { card: b, also: [c] } })).toEqual({ ok: true, next: null });
    expect(nextPick(game, state, { seat: 1, move: 'playCard', picks: { card: a, also: [b] } })).toEqual({ ok: false, reason: 'Two cards of one rank cannot be played together' });
  });

  it('refuses every submission the legal moves do not allow, with no rules code checking it', () => {
    const state = inPlay();
    const [a, b, c] = Object.keys(state.data.hands[1]!);
    const refusal = (seat: number, name: string, picks: Record<string, unknown>) => {
      const result = play(game, state, { seat, move: name, picks, step: state.steps[seat]! });
      return result.ok ? 'accepted' : result.reason;
    };
    expect(refusal(1, 'castle', {})).toMatch(/no move named "castle"/);
    expect(refusal(2, 'playCard', { card: a, also: [] })).toMatch(/not yours to make/);
    expect(refusal(1, 'bid', { tricks: 1 })).toMatch(/not part of this phase/);
    expect(refusal(1, 'playCard', { card: 'nope', also: [] })).toMatch(/"nope" is not one of the options for card/);
    expect(refusal(1, 'playCard', { card: a })).toMatch(/needs a pick for also/);
    expect(refusal(1, 'playCard', { card: a, also: [c], extra: 1 })).toMatch(/has no pick named extra/);
    expect(refusal(1, 'playCard', { card: a, also: [c, b] })).toMatch(/at most 1/);
    expect(refusal(1, 'playCard', { card: a, also: [b] })).toBe('Two cards of one rank cannot be played together');
    expect(refusal(1, 'playCard', { card: a, also: [c] })).toBe('accepted');
    const bidding = start(game, { seed: 's', seats: 2 }).state;
    const bidResult = play(game, bidding, { seat: 1, move: 'bid', picks: { tricks: 4 }, step: 0 });
    expect(bidResult.ok ? 'accepted' : bidResult.reason).toMatch(/whole number from 0 to 3/);
  });

  it('refuses a submission made against an earlier step, but not one a simultaneous choice by another seat left standing', () => {
    const bidding = start(game, { seed: 's', seats: 2 }).state;
    const afterOne = played(bidding, 1, 'bid', { tricks: 1 });
    const again = play(game, afterOne, { seat: 1, move: 'bid', picks: { tricks: 1 }, step: 0 });
    expect(again.ok ? 'accepted' : again.reason).toMatch(/earlier step/);
    const other = play(game, afterOne, { seat: 2, move: 'bid', picks: { tricks: 1 }, step: 0 });
    expect(other.ok).toBe(true);

    const state = inPlay();
    const stale = state.steps[2]!;
    const moved = played(state, 1, 'pass');
    const late = play(game, moved, { seat: 2, move: 'pass', picks: {}, step: stale });
    expect(late.ok ? 'accepted' : late.reason).toMatch(/earlier step/);
  });

  it('plays nothing on its own, even a seat\'s only legal move', () => {
    const state = inPlay();
    const onlyPass = play(game, state, { seat: 1, move: 'pass', picks: {}, step: state.steps[1]! });
    if (!onlyPass.ok) throw new Error(onlyPass.reason);
    expect(onlyPass.state.data.turn).toBe(2);
    expect(onlyPass.state.data.table).toEqual({});
  });

  it('matches a picked option by its content, whatever order its keys come in, and counts text in characters', () => {
    const { move: plain } = rulesFor(schema);
    const place = plain({ label: 'Place', who: () => 1 })
      .choose('at', () => [{ row: 1, col: 2 }])
      .text('name', () => ({ minLength: 1, maxLength: 3 }))
      .apply(() => {});
    const placing = rulesFor(schema).game({ name: 'Test', players: { min: 1, max: 4 }, setup: () => ({ phase: 'bid', turn: 1, bids: {}, hands: {}, table: {}, deals: 0 }), moves: { place } });
    const state = start(placing, { seed: 's', seats: 1 }).state;
    const result = play(placing, state, { seat: 1, move: 'place', picks: { at: { col: 2, row: 1 }, name: '😀😀😀' }, step: 0 });
    expect(result.ok ? 'accepted' : result.reason).toBe('accepted');
  });

  it('offers nothing to pick when a pick of several allows no whole number of options', () => {
    const some = rulesFor(schema).move({ label: 'Some', who: () => 1 })
      .chooseMany('few', () => ({ from: ['a', 'b', 'c'], min: 1.2, max: 1.8 }))
      .apply(() => {});
    const picking = rulesFor(schema).game({ name: 'Test', players: { min: 1, max: 4 }, setup: () => ({ phase: 'bid', turn: 1, bids: {}, hands: {}, table: {}, deals: 0 }), moves: { some } });
    expect(() => nextPick(picking, start(picking, { seed: 's', seats: 1 }).state, { seat: 1, move: 'some', picks: {} })).toThrow(/nothing to pick for few/);
  });

  it('counts each distinct option once when deciding whether a pick of several can be made', () => {
    const pair = rulesFor(schema).move({ label: 'Pair', who: () => 1 })
      .chooseMany('two', () => ({ from: ['a', 'a'], min: 2, max: 2 }))
      .apply(() => {});
    const pairing = rulesFor(schema).game({ name: 'Test', players: { min: 1, max: 4 }, setup: () => ({ phase: 'bid', turn: 1, bids: {}, hands: {}, table: {}, deals: 0 }), moves: { pair } });
    expect(() => nextPick(pairing, start(pairing, { seed: 's', seats: 1 }).state, { seat: 1, move: 'pair', picks: {} })).toThrow(/nothing to pick for two/);
  });

  it('says which move and pick ran out of options when a stage offers none', () => {
    const stuck = rulesFor(schema).move({ label: 'Stuck', who: () => 1 })
      .choose('card', ({ state }) => Object.keys(state.table))
      .apply(() => {});
    const bare = rulesFor(schema).game({ name: 'Test', players: { min: 1, max: 4 }, setup: () => ({ phase: 'bid', turn: 1, bids: {}, hands: {}, table: {}, deals: 0 }), moves: { stuck } });
    const state = start(bare, { seed: 's', seats: 1 }).state;
    expect(() => nextPick(bare, state, { seat: 1, move: 'stuck', picks: {} })).toThrow(/"stuck" offers seat 1 nothing to pick for card/);
  });

  it('offers a number pick with the starting value its range gives, and throws naming the move and pick when that value cannot be picked', () => {
    const ageing = (initial: number) => {
      const join = rulesFor(schema).move({ label: 'Join', who: () => 1 })
        .number('age', () => ({ min: 16, max: 65, initial }), 'How old are you?')
        .number('dice', () => ({ min: 0, max: 3, initial: 0 }))
        .apply(() => {});
      const game = rulesFor(schema).game({ name: 'Test', players: { min: 1, max: 4 }, setup: () => ({ phase: 'bid', turn: 1, bids: {}, hands: {}, table: {}, deals: 0 }), moves: { join } });
      return (picks: Record<string, number>) => nextPick(game, start(game, { seed: 's', seats: 1 }).state, { seat: 1, move: 'join', picks });
    };
    expect(ageing(35)({})).toEqual({ ok: true, next: { name: 'age', kind: 'number', prompt: 'How old are you?', min: 16, max: 65, initial: 35 } });
    expect(ageing(35)({ age: 20 })).toEqual({ ok: true, next: { name: 'dice', kind: 'number', min: 0, max: 3, initial: 0 } });
    expect(() => ageing(70)({})).toThrow('Move "join" starts seat 1\'s pick age at 70, which is not a whole number from 16 to 65. Give an initial value inside the range, or leave it out.');
    expect(() => ageing(35.5)({})).toThrow('Move "join" starts seat 1\'s pick age at 35.5, which is not a whole number from 16 to 65.');
  });

  it('throws naming the move and pick when a number range has no end, since a page cannot be sent Infinity', () => {
    const bidding = (min: number, max: number) => {
      const bid = rulesFor(schema).move({ label: 'Bid', who: () => 1 }).number('amount', () => ({ min, max })).apply(() => {});
      const game = rulesFor(schema).game({ name: 'Test', players: { min: 1, max: 4 }, setup: () => ({ phase: 'bid', turn: 1, bids: {}, hands: {}, table: {}, deals: 0 }), moves: { bid } });
      return () => nextPick(game, start(game, { seed: 's', seats: 1 }).state, { seat: 1, move: 'bid', picks: {} });
    };
    expect(bidding(1, Infinity)).toThrow('Move "bid" gives seat 1\'s pick amount the range 1 to Infinity. Give finite numbers for min and max, such as the most the seat can afford.');
    expect(bidding(-Infinity, 0)).toThrow('Move "bid" gives seat 1\'s pick amount the range -Infinity to 0.');
  });

  it('lists a choose option the rules say is unavailable with its reason, in its place, and refuses it with that reason', () => {
    const maze = rulesFor(defineSchema({ walls: value<string[]>(), went: value<string>() }));
    const walk = maze.move({ label: 'Walk', who: () => 1 })
      .choose('way', () => ['north', 'east', 'south'], { prompt: 'Which way?', when: ({ state, option }) => (state.walls.includes(option) ? `You remember a wall to the ${option}.` : true) })
      .apply(({ draft, picks }) => {
        draft.went = picks.way;
      });
    expectTypeOf<PicksOf<typeof walled, 'walk'>>().toEqualTypeOf<{ readonly way: 'north' | 'east' | 'south' }>();
    const walled = maze.game({ name: 'Maze', players: { min: 1, max: 1 }, setup: () => ({ walls: ['north', 'south'], went: '' }), moves: { walk } });
    const state = start(walled, { seed: 's', seats: 1 }).state;
    expect(nextPick(walled, state, { seat: 1, move: 'walk', picks: {} })).toEqual({
      ok: true,
      next: { name: 'way', kind: 'choose', prompt: 'Which way?', options: ['east'], unavailable: [{ option: 'north', at: 0, reason: 'You remember a wall to the north.' }, { option: 'south', at: 2, reason: 'You remember a wall to the south.' }] },
    });
    expect(play(walled, state, { seat: 1, move: 'walk', picks: { way: 'north' }, step: 0 })).toEqual({ ok: false, reason: 'You remember a wall to the north.' });
    expect(play(walled, state, { seat: 1, move: 'walk', picks: { way: 'west' }, step: 0 })).toEqual({ ok: false, reason: '"west" is not one of the options for way.' });
    expect(play(walled, state, { seat: 1, move: 'walk', picks: { way: 'east' }, step: 0 }).ok).toBe(true);
    const boxedIn = { ...state, data: { ...state.data, walls: ['north', 'east', 'south'] } };
    expect(() => nextPick(walled, boxedIn, { seat: 1, move: 'walk', picks: {} })).toThrow(/"walk" offers seat 1 nothing to pick for way/);
    const careless = maze.move({ label: 'Walk', who: () => 1 }).choose('way', () => ['north'], { when: () => false as unknown as true }).apply(() => {});
    const unchecked = maze.game({ name: 'Maze', players: { min: 1, max: 1 }, setup: () => ({ walls: [], went: '' }), moves: { careless } });
    expect(() => nextPick(unchecked, start(unchecked, { seed: 's', seats: 1 }).state, { seat: 1, move: 'careless', picks: {} })).toThrow('Move "careless"\'s when for way returned false for "north". Return true, or the reason it may not be picked now.');
    const silent = maze.move({ label: 'Walk', who: () => 1 }).choose('way', () => ['north'], { when: () => '' }).apply(() => {});
    const unexplained = maze.game({ name: 'Maze', players: { min: 1, max: 1 }, setup: () => ({ walls: [], went: '' }), moves: { silent } });
    expect(() => nextPick(unexplained, start(unexplained, { seed: 's', seats: 1 }).state, { seat: 1, move: 'silent', picks: {} })).toThrow('Move "silent"\'s when for way returned "" for "north". Return true, or the reason it may not be picked now.');
  });
});
