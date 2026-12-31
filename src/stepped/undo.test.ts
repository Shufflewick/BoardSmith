import { describe, expect, it } from 'vitest';
import { canUndo, defineSchema, perSeat, piece, play, rulesFor, start, undo, value, zone, type State, type StateOf, type UndoRow } from './index.js';

const card = piece({ rank: value<number>(), seenBy: value<number[]>() });
const schema = defineSchema({
  phase: value<'choose' | 'turns'>(),
  turn: value<number>(),
  marks: perSeat(value<number>()),
  choices: perSeat(value<string | null>(), { see: 'owner' }),
  shown: value<(string | null)[]>(),
  tally: value<number>(),
  roll: value<number | null>(),
  deck: zone(card, { see: 'nobody' }),
  order: value<string[]>({ see: 'nobody' }),
  hands: perSeat(zone(card), { see: 'owner' }),
  table: zone(card, { see: 'each' }),
});
type Data = StateOf<typeof schema>;
const rules = rulesFor(schema, { phase: 'phase' });
const { move } = rules;
const SEATS = [1, 2, 3];
const toMove = (state: { readonly turn: number }) => state.turn;

const choose = move({ label: 'Choose', phase: 'choose', who: (state) => SEATS.filter((seat) => state.choices[seat] === null) })
  .choose('colour', () => ['red', 'blue'])
  .apply(({ draft, seat, picks }) => {
    draft.choices[seat] = picks.colour;
  });
const cheer = move({ label: 'Cheer', phase: 'choose', who: () => SEATS }).apply(({ draft }) => {
  draft.tally += 1;
});
const promise = move({ label: 'Promise', phase: 'choose', who: () => SEATS, irreversible: 'A promise stands.' }).apply(({ draft, seat }) => {
  draft.marks[seat]! += 1;
});
const pledge = move({ label: 'Pledge', phase: 'choose', who: () => SEATS, irreversible: ({ state }) => (state.tally > 0 ? undefined : 'The first pledge after no cheer stands.') }).apply(({ draft, seat }) => {
  draft.marks[seat]! += 1;
});
const copyTally = move({ label: 'Copy the tally', phase: 'choose', who: () => SEATS }).apply(({ draft, seat }) => {
  draft.marks[seat] = draft.tally;
});
const drawWhole = move({ label: 'Draw by rebuilding the piles', phase: 'turns', who: toMove }).apply(({ draft, seat }) => {
  const [top, ...rest] = draft.order;
  const { [top!]: drawn, ...deck } = draft.deck;
  draft.deck = deck;
  draft.hands[seat] = { ...draft.hands[seat], [top!]: drawn! };
  draft.order = rest;
});
const mark = move({ label: 'Mark', phase: 'turns', who: toMove }).apply(({ draft, seat }) => {
  draft.marks[seat]! += 1;
});
const pass = move({ label: 'Pass', phase: 'turns', who: toMove }).apply(({ draft, seat }) => {
  draft.turn = (seat % SEATS.length) + 1;
});
const roll = move({ label: 'Roll', phase: 'turns', who: toMove }).apply(({ draft, random }) => {
  draft.roll = random.nextInt(6);
});
const draw = move({ label: 'Draw', phase: 'turns', who: toMove }).apply(({ draft, seat }) => {
  const [top, ...rest] = draft.order;
  draft.hands[seat]![top!] = draft.deck[top!]!;
  delete draft.deck[top!];
  draft.order = rest;
});
const flip = move({ label: 'Flip the table', phase: 'turns', who: toMove }).apply(({ draft }) => {
  for (const id of Object.keys(draft.table)) draft.table[id]!.seenBy = SEATS;
});
const vow = move({ label: 'Vow', phase: 'turns', who: toMove, irreversible: ({ state, seat }) => (state.marks[seat]! > 0 ? 'A vow on a marked seat cannot be taken back.' : undefined) }).apply(({ draft, seat }) => {
  draft.marks[seat]! += 10;
});

const tune = move({ label: 'Tune', phase: 'turns', who: toMove })
  .choose('how', () => ['loud', 'soft'])
  .irreversible(({ picks, state, seat }) => (picks.how === 'loud' && state.marks[seat] === 0 ? 'A loud tune is heard.' : undefined))
  .apply(({ draft, seat }) => {
    draft.marks[seat]! += 1;
  });
// @ts-expect-error a pick the move does not take
move({ label: 'Typo', who: toMove }).choose('how', () => ['loud']).irreversible(({ picks }) => picks.hwo);

const vote = move({ label: 'Vote to hurry', phase: 'turns', who: toMove, skipsUndo: true }).apply(({ draft }) => {
  draft.tally += 1;
});
const voteByMarks = move({ label: 'Vote by marks', phase: 'turns', who: toMove, skipsUndo: true }).apply(({ draft, seat }) => {
  draft.tally = draft.marks[seat]!;
});
const votePass = move({ label: 'Vote and pass', phase: 'turns', who: toMove, skipsUndo: true }).apply(({ draft, seat }) => {
  draft.turn = (seat % SEATS.length) + 1;
});
// @ts-expect-error a move that undo skips is never taken back, so it has no reason not to be
move({ label: 'Both', who: toMove, skipsUndo: true, irreversible: 'Never.' });

const game = rules.game({
  name: 'Test',
  players: { min: 1, max: 4 },
  setup: ({ newId, perSeat: eachSeat }) => {
    const deck: Data['deck'] = {};
    for (let rank = 1; rank <= 5; rank += 1) deck[newId()] = { rank, seenBy: [] };
    return {
      phase: 'choose',
      turn: 1,
      marks: eachSeat(() => 0),
      choices: eachSeat(() => null),
      shown: [],
      tally: 0,
      roll: null,
      deck,
      order: Object.keys(deck),
      hands: eachSeat(() => ({})),
      table: { t: { rank: 9, seenBy: [] } },
    };
  },
  after: (draft) => {
    if (draft.phase === 'choose' && SEATS.every((seat) => draft.choices[seat] !== null)) {
      draft.shown = SEATS.map((seat) => draft.choices[seat]!);
      draft.phase = 'turns';
    }
  },
  moves: { choose, cheer, copyTally, pledge, promise, drawWhole, mark, pass, roll, draw, flip, vow, tune, vote, voteByMarks, votePass },
});

interface Table {
  readonly state: State<Data>;
  readonly rows: readonly UndoRow[];
}

function played(table: Table, seat: number, name: string, picks: Record<string, unknown> = {}): Table {
  const result = play(game, table.state, { seat, move: name, picks, step: table.state.steps[seat]! });
  if (!result.ok) throw new Error(result.reason);
  return { state: result.state, rows: [...table.rows, result.undo] };
}

function undone(table: Table, seat: number): Table {
  const result = undo(game, table.state, table.rows, { seat, step: table.state.steps[seat]! });
  if (!result.ok) throw new Error(result.reason);
  return { state: result.state, rows: result.rows };
}

const undoable = (table: Table, seat: number): true | string => canUndo(game, table.state, table.rows, seat);

const begun = (): Table => ({ state: start(game, { seed: 'undo', seats: 3 }).state, rows: [] });
const inTurns = (): Table => played(played(played(begun(), 1, 'choose', { colour: 'red' }), 2, 'choose', { colour: 'blue' }), 3, 'choose', { colour: 'red' });

describe('undo', () => {
  it('takes a seat back move by move to the start of its turn, and no further', () => {
    const turnStart = played(inTurns(), 1, 'pass');
    const twice = played(played(turnStart, 2, 'mark'), 2, 'mark');
    const once = undone(twice, 2);
    expect(once.state.data.marks[2]).toBe(1);
    const back = undone(once, 2);
    expect(back.state.data).toEqual(turnStart.state.data);
    expect(undoable(back, 2)).toBe("Another player's move since then changed what you may do, so your earlier moves cannot be taken back.");
    const ended = played(twice, 2, 'pass');
    expect(undoable(ended, 2)).toBe('Your last move changed what another player may do, so it cannot be taken back.');
  });

  it('lets each seat take back its own choice in a simultaneous step and leaves the others\' choices in place', () => {
    const two = played(played(begun(), 1, 'choose', { colour: 'red' }), 2, 'choose', { colour: 'blue' });
    const withdrawn = undone(two, 1);
    expect(withdrawn.state.data.choices).toEqual({ 1: null, 2: 'blue', 3: null });
    const alsoTwo = undone(withdrawn, 2);
    expect(alsoTwo.state.data.choices).toEqual({ 1: null, 2: null, 3: null });
    const all = played(played(withdrawn, 1, 'choose', { colour: 'blue' }), 3, 'choose', { colour: 'red' });
    expect(all.state.data.phase).toBe('turns');
    for (const seat of SEATS) expect(undoable(all, seat)).not.toBe(true);
  });

  it('refuses to take back a move another seat\'s later move built on, by writing the same state or reading it', () => {
    const both = played(played(begun(), 1, 'cheer'), 2, 'cheer');
    expect(undoable(played(played(begun(), 1, 'cheer'), 2, 'copyTally'), 1)).toBe("Another player's move since then depends on your last move, so it cannot be taken back.");
    expect(undoable(both, 1)).toBe("Another player's move since then depends on your last move, so it cannot be taken back.");
    expect(undone(both, 2).state.data.tally).toBe(1);
  });

  it('stops at a random draw, with no author setting, and at every move before it', () => {
    const rolled = played(played(played(inTurns(), 1, 'mark'), 1, 'roll'), 1, 'mark');
    const back = undone(rolled, 1);
    expect(undoable(back, 1)).toBe('Your last move led to a random draw, so it cannot be taken back.');
  });

  it('stops at a move that shows a seat a hidden piece, with no author setting', () => {
    expect(undoable(played(inTurns(), 1, 'draw'), 1)).toBe('Your last move showed hidden information, so it cannot be taken back.');
    expect(undoable(played(inTurns(), 1, 'drawWhole'), 1)).toBe('Your last move showed hidden information, so it cannot be taken back.');
    expect(undoable(played(inTurns(), 1, 'flip'), 1)).toBe('Your last move showed hidden information, so it cannot be taken back.');
  });

  it('stops a seat at its own move the author marks irreversible, with the author\'s reason, and no other seat', () => {
    const promised = played(played(begun(), 1, 'choose', { colour: 'red' }), 2, 'promise');
    expect(undoable(promised, 2)).toBe('A promise stands.');
    expect(undone(promised, 1).state.data.choices[1]).toBeNull();
  });

  it('asks a move whose irreversible is a function, in the position before the move, whether it may be taken back', () => {
    expect(undone(played(inTurns(), 1, 'vow'), 1).state.data.marks[1]).toBe(0);
    expect(undoable(played(played(inTurns(), 1, 'mark'), 1, 'vow'), 1)).toBe('A vow on a marked seat cannot be taken back.');
  });

  it('asks a move that reads its picks whether it may be taken back, in the position before the move (#2265)', () => {
    expect(undoable(played(inTurns(), 1, 'tune', { how: 'soft' }), 1)).toBe(true);
    expect(undoable(played(inTurns(), 1, 'tune', { how: 'loud' }), 1)).toBe('A loud tune is heard.');
    expect(undoable(played(played(inTurns(), 1, 'mark'), 1, 'tune', { how: 'loud' }), 1)).toBe(true);
  });

  it.each([
    ['irreversible', { irreversible: 'Never.' }],
    ['skipsUndo', { skipsUndo: true }],
  ] as const)('refuses a move that says twice whether it may be taken back: %s and .irreversible (#2265)', (given, option) => {
    expect(() => move({ label: 'Both', who: toMove, ...option }).irreversible(() => undefined)).toThrow(`Move "Both" gives ${given} and .irreversible(...). Give one of them.`);
    expect(() => move({ label: 'Both', who: toMove }).irreversible(() => undefined).irreversible(() => undefined)).toThrow('Move "Both" gives .irreversible(...) twice. Give it once.');
  });

  it("refuses to take back a move when that would change whether another seat's later move may be taken back", () => {
    const pledged = played(played(begun(), 1, 'cheer'), 2, 'pledge');
    expect(undoable(pledged, 2)).toBe(true);
    expect(undoable(pledged, 1)).toBe("Another player's move since then depends on your last move, so it cannot be taken back.");
  });

  it('passes over a move that skips undo: it stays, and the seat can still take back its earlier moves', () => {
    const voted = played(played(inTurns(), 1, 'mark'), 1, 'vote');
    const back = undone(voted, 1);
    expect(back.state.data.marks[1]).toBe(0);
    expect(back.state.data.tally).toBe(1);
    expect(back.rows.at(-1)?.move).toBe('vote');
  });

  it('refuses to take back a move that a later move undo skips depends on', () => {
    const voted = played(played(inTurns(), 1, 'mark'), 1, 'voteByMarks');
    expect(undoable(voted, 1)).toBe('A move since then depends on your last move, so it cannot be taken back.');
  });

  it('refuses to take a seat back past a fenced move that undo skips', () => {
    expect(undoable(played(played(inTurns(), 1, 'mark'), 1, 'votePass'), 1)).toBe('A move since then cannot be taken back, so neither can your earlier ones.');
  });

  it('never lowers a step, so a submission made before an undo cannot match a later position', () => {
    const before = inTurns();
    const marked = played(before, 1, 'mark');
    const staleStep = marked.state.steps[1]!;
    const replayed = played(undone(marked, 1), 1, 'mark');
    const stale = play(game, replayed.state, { seat: 1, move: 'pass', picks: {}, step: staleStep });
    expect(stale.ok ? 'accepted' : stale.reason).toMatch(/earlier step/);
    const late = undo(game, replayed.state, replayed.rows, { seat: 1, step: staleStep });
    expect(late.ok ? 'accepted' : late.reason).toMatch(/earlier step/);
  });

  it('keeps undo data out of the game state and returns it as plain rows', () => {
    const marked = played(inTurns(), 1, 'mark');
    expect(Object.keys(marked.state)).toEqual(['data', 'random', 'nextId', 'steps']);
    expect(JSON.parse(JSON.stringify(marked.rows.at(-1)))).toEqual({ seat: 1, move: 'mark', picks: {}, nextId: 6, inverses: [{ op: 'set', path: ['data', 'marks', '1'], value: 0 }], raised: [1] });
  });
});
