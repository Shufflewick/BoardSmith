import { describe, expect, it, vi } from 'vitest';
import { checkHiddenInformation, defineSchema, events, perSeat, piece, rulesFor, value, wakes, worldRulesFor, zone, type Move, type StateOf } from './index.js';
import { cribbage } from './examples/cribbage.js';
import { checkers } from './examples/checkers.js';

const card = piece({ rank: value<number>() });
const schema = defineSchema({
  deck: zone(card, { see: 'nobody' }),
  order: value<string[]>({ see: 'nobody' }),
  hands: perSeat(zone(card), { see: 'owner' }),
  table: zone(card),
  turn: value<number>(),
  secret: value<number>({ see: 'nobody' }),
  colours: perSeat(value<string | null>(), { see: 'owner' }),
  announced: value<string | null>(),
});
type Data = StateOf<typeof schema>;
const rules = rulesFor(schema, { events: events<{ type: 'drew'; card: StateOf<typeof card> }>() });
const toMove = (state: { readonly turn: number }) => state.turn;

const draw = rules.move({ label: 'Draw', who: toMove, when: ({ state }) => (Object.keys(state.deck).length > 0 ? true : 'The deck is empty') }).apply(({ draft, seat }) => {
  const [top, ...rest] = draft.order;
  draft.hands[seat]![top!] = draft.deck[top!]!;
  delete draft.deck[top!];
  draft.order = rest;
});

const playCard = rules
  .move({ label: 'Play', who: toMove, when: ({ state, seat }) => (Object.keys(state.hands[seat]!).length > 0 ? true : 'You hold no cards') })
  .choose('card', ({ state, seat }) => Object.keys(state.hands[seat]!))
  .apply(({ draft, seat, picks }) => {
    draft.table[picks.card] = draft.hands[seat]![picks.card]!;
    delete draft.hands[seat]![picks.card];
    draft.turn = 3 - seat;
  });

const reroll = rules.move({ label: 'Reroll', who: toMove }).apply(({ draft, random }) => {
  draft.secret = random.nextInt(10);
});

const pickColour = rules
  .move({ label: 'Pick a colour', who: toMove })
  .choose('colour', () => ['red', 'blue'])
  .apply(({ draft, seat, picks }) => {
    draft.colours[seat] = picks.colour;
  });

function withMoves(extra: Readonly<Record<string, Move<Data>>>, after?: Parameters<typeof rules.game>[0]['after']) {
  return rules.game({
    name: 'Test',
    players: { min: 1, max: 4 },
    ...(after ? { after } : {}),
    setup: ({ newId, perSeat: eachSeat, random }) => {
      const deck: Data['deck'] = {};
      for (let rank = 1; rank <= 13; rank += 1) deck[newId()] = { rank };
      return { deck, order: random.shuffle(Object.keys(deck)), hands: eachSeat(() => ({})), table: {}, turn: 1, secret: 0, colours: eachSeat(() => null), announced: null };
    },
    moves: { draw, playCard, reroll, pickColour, ...extra },
  });
}

// The three leaks the spike found compiling in rules code.
const accuse = rules
  .move({ label: 'Accuse', who: toMove })
  .choose('seat', ({ state, seat }) => [1, 2].filter((other) => other !== seat && Object.values(state.hands[other]!).some((c) => c.rank === 7)).concat([0]))
  .apply(() => {});

const drawAndDecide = rules
  .move({ label: 'Draw and decide', who: toMove, when: ({ state }) => (Object.keys(state.deck).length > 0 ? true : 'The deck is empty') })
  .choose('keep', ({ state }) => (state.deck[state.order[0]!]!.rank > 7 ? ['keep', 'discard'] : ['discard']))
  .apply(({ draft, seat, picks }) => {
    const [top, ...rest] = draft.order;
    if (picks.keep === 'keep') draft.hands[seat]![top!] = draft.deck[top!]!;
    delete draft.deck[top!];
    draft.order = rest;
  });

const blindPick = rules
  .move({ label: 'Take a card from the other hand', who: toMove, when: ({ state, seat }) => (Object.keys(state.hands[3 - seat]!).length > 0 ? true : 'The other hand is empty') })
  .choose('card', ({ state, seat }) => Object.keys(state.hands[3 - seat]!).slice(0, 1))
  .apply(({ draft, seat, picks }) => {
    draft.hands[seat]![picks.card] = draft.hands[3 - seat]![picks.card]!;
    delete draft.hands[3 - seat]![picks.card];
  });

const guessHigh = rules.move({ label: 'Guess high', who: toMove, when: ({ state }) => (state.secret > 5 ? true : 'Not now') }).apply(() => {});

const matchColour = rules
  .move({ label: 'Match a colour', who: toMove })
  .choose('colour', ({ state, seat }) => [state.colours[3 - seat] ?? 'none'])
  .apply(() => {});

const announcing = (undo: { irreversible: string } | { skipsUndo: true } | Record<string, never>) =>
  rules.move({ label: 'Announce the other colour', who: toMove, ...undo }).apply(({ draft, seat }) => {
    draft.announced = draft.colours[3 - seat]!;
  });

const wager = rules.move({ label: 'Wager', who: toMove, irreversible: ({ state }) => (state.secret > 5 ? 'A high wager stands.' : undefined) }).apply(() => {});

const drawing = (tell: (told: { log: (text: string, options?: { to: number[] }) => void; emit: (event: { type: 'drew'; card: StateOf<typeof card> }, options?: { to: number[] }) => void }, seat: number, drawn: StateOf<typeof card>) => void) =>
  rules.move({ label: 'Draw and tell', who: toMove, when: ({ state }) => (Object.keys(state.deck).length > 0 ? true : 'The deck is empty') }).apply(({ draft, seat, log, emit }) => {
    const [top, ...rest] = draft.order;
    draft.hands[seat]![top!] = draft.deck[top!]!;
    delete draft.deck[top!];
    draft.order = rest;
    tell({ log, emit }, seat, draft.hands[seat]![top!]!);
  });

describe('the hidden-information check', () => {
  it('passes a game whose offers depend only on what each seat sees, and says how much it compared', () => {
    const { comparisons } = checkHiddenInformation(withMoves({}), { seats: 2, games: 3, plies: 30 });
    expect(comparisons).toBeGreaterThan(0);
  });

  it('catches pick options computed from another seat\'s hidden hand', () => {
    expect(() => checkHiddenInformation(withMoves({ accuse }), { seats: 2, games: 5, plies: 30 })).toThrow(/Seat \d is offered something that depends on what it cannot see.*Accuse/s);
  });

  it('catches a draw and the decision about it written as one move', () => {
    expect(() => checkHiddenInformation(withMoves({ drawAndDecide }), { seats: 2, games: 5, plies: 30 })).toThrow(/Draw and decide/);
  });

  it('catches an option that names a hidden card by its id', () => {
    expect(() => checkHiddenInformation(withMoves({ blindPick }), { seats: 2, games: 5, plies: 30 })).toThrow(/Take a card from the other hand/);
  });

  it('catches a reason or an option read from a hidden value', () => {
    expect(() => checkHiddenInformation(withMoves({ guessHigh }), { seats: 2, games: 5, plies: 30 })).toThrow(/Guess high/);
    expect(() => checkHiddenInformation(withMoves({ matchColour }), { seats: 2, games: 5, plies: 30 })).toThrow(/Match a colour/);
  });

  it('catches a move undo could take back that copies a hidden value into view, and passes it once marked irreversible', () => {
    expect(() => checkHiddenInformation(withMoves({ announce: announcing({}) }), { seats: 2, games: 5, plies: 30 })).toThrow(/move "announce" by seat \d showed seat \d something hidden from it/);
    expect(checkHiddenInformation(withMoves({ announce: announcing({ irreversible: 'An announcement stands.' }) }), { seats: 2, games: 5, plies: 30 }).positions).toBeGreaterThan(0);
  });

  it('catches a move undo skips that copies a hidden value into view, since the seat could still take back its earlier moves knowing it', () => {
    expect(() => checkHiddenInformation(withMoves({ announce: announcing({ skipsUndo: true }) }), { seats: 2, games: 5, plies: 30 })).toThrow(/move "announce" by seat \d showed seat \d something hidden from it, and undo could still take back the move or the seat's moves before it/);
  });

  it('catches whether a move may be taken back read from a hidden value', () => {
    expect(() => checkHiddenInformation(withMoves({ wager }), { seats: 2, games: 5, plies: 30 })).toThrow(/move "wager" by seat \d let seat \d take it back or not by what it cannot see/);
  });

  it('catches a public log line or event that names a hidden card, and passes one addressed to the seat that drew it', () => {
    const publicLine = drawing(({ log }, seat, drawn) => log(`Seat ${seat} drew a ${drawn.rank}.`));
    expect(() => checkHiddenInformation(withMoves({ publicLine }), { seats: 2, games: 5, plies: 30 })).toThrow(/move "publicLine" by seat \d told seat \d something hidden from it.*drew a/s);
    const publicEvent = drawing(({ emit }, _seat, drawn) => emit({ type: 'drew', card: drawn }));
    expect(() => checkHiddenInformation(withMoves({ publicEvent }), { seats: 2, games: 5, plies: 30 })).toThrow(/move "publicEvent" by seat \d told seat \d something hidden from it/);
    const toTheDrawer = drawing(({ log, emit }, seat, drawn) => {
      log(`You drew a ${drawn.rank}.`, { to: [seat] });
      emit({ type: 'drew', card: drawn }, { to: [seat] });
      log(`Seat ${seat} drew a card.`);
    });
    expect(checkHiddenInformation(withMoves({ toTheDrawer }), { seats: 2, games: 5, plies: 30 }).comparisons).toBeGreaterThan(0);
  });

  it('catches a public log line about a hidden card written while the game starts', () => {
    const dealing = (to?: number[]) =>
      withMoves({}, (draft, { log }) => {
        if (Object.keys(draft.hands[1]!).length > 0) return;
        const [top, ...rest] = draft.order;
        draft.hands[1]![top!] = draft.deck[top!]!;
        delete draft.deck[top!];
        draft.order = rest;
        log(`Seat 1 was dealt a ${draft.hands[1]![top!]!.rank}.`, ...(to ? [{ to }] : []));
      });
    expect(() => checkHiddenInformation(dealing(), { seats: 2, games: 2, plies: 0 })).toThrow(/the start of the game told seat 2 something hidden from it/);
    expect(checkHiddenInformation(dealing([1]), { seats: 2, games: 2, plies: 0 }).positions).toBe(2);
  });

  it('checks the start and then plays at most the moves it is given', () => {
    expect(checkHiddenInformation(withMoves({}), { seats: 2, games: 2, plies: 0 }).positions).toBe(2);
    expect(checkHiddenInformation(withMoves({}), { seats: 2, games: 1, plies: 3 }).positions).toBe(4);
  });

  it('passes the example games', () => {
    expect(checkHiddenInformation(cribbage, { seats: 2, games: 2, plies: 60 }).comparisons).toBeGreaterThan(0);
    expect(checkHiddenInformation(checkers, { seats: 2, games: 2, plies: 40 }).comparisons).toBe(0);
  });

  it('lets a world show a seat what it could not see, since a world has no undo', () => {
    const roomSchema = defineSchema({ rooms: zone(piece({ seenBy: value<number[]>(), gold: value<number>() }), { see: 'each' }), heard: value<number[]>() });
    const roomRules = worldRulesFor(roomSchema);
    const listen = roomRules.move({ label: 'Listen', who: () => [1, 2] }).apply(({ draft, seat }) => {
      draft.heard = [...draft.heard, draft.rooms[seat === 1 ? 'b' : 'a']!.gold];
    });
    const rooms = roomRules.world({
      name: 'Rooms',
      seats: 2,
      setup: ({ random }) => ({ rooms: { a: { seenBy: [1], gold: random.nextInt(9) }, b: { seenBy: [2], gold: random.nextInt(9) }, c: { seenBy: [2], gold: random.nextInt(9) } }, heard: [] }),
      moves: { listen },
    });
    expect(checkHiddenInformation(rooms, { seats: 2, games: 3, plies: 4 }).comparisons).toBeGreaterThan(0);
  });

  it("catches a world's wake move that logs a hidden value to everyone, naming the wake, and passes it addressed to the seat that sees it", () => {
    const paying = (to: (seat: number) => { to: number[] } | undefined) =>
      purseWorld(({ draft, args, random, log }) => {
        draft.purse[args.seat] = draft.purse[args.seat]! + 1 + random.nextInt(9);
        log(`Seat ${args.seat} now holds ${draft.purse[args.seat]}.`, to(args.seat));
      }, (seat) => seat);
    expect(() => checkHiddenInformation(paying(() => undefined), { seats: 2, games: 2, plies: 20 })).toThrow(/the wake "pay" \(payday\) at \d+ told seat 2 something hidden/);
    expect(checkHiddenInformation(paying((seat) => ({ to: [seat] })), { seats: 2, games: 2, plies: 20 }).comparisons).toBeGreaterThan(0);
  });

  it("catches a world's wake move that leaves a seat's offers depending on what it cannot see, naming the wake", () => {
    const paid = purseWorld(({ draft, args }) => {
      draft.purse[args.seat] = 100;
    }, () => 1);
    expect(() => checkHiddenInformation(paid, { seats: 2, games: 2, plies: 20 })).toThrow(/Seat 2 is offered something that depends on what it cannot see\. .* and the wake "pay" \(payday\) at \d+, /);
  });

  it("runs a world's pending wake when no seat has a move until it falls due", () => {
    const slowSchema = defineSchema({ purse: perSeat(value<number>(), { see: 'owner' }), waiting: value<boolean>() });
    const slowRules = worldRulesFor(slowSchema, { wakes: wakes<{ payday: null }>() });
    const work = slowRules.move({ label: 'Work', who: () => [1], when: ({ state }) => (state.waiting ? 'Wait for payday' : true) }).apply(({ draft, now, wake }) => {
      draft.waiting = true;
      wake('pay', { at: now + 3_600_000, move: 'payday', args: null });
    });
    const slow = slowRules.world({
      name: 'Slow pay',
      seats: 2,
      setup: ({ perSeat: eachSeat }) => ({ purse: eachSeat(() => 0), waiting: false }),
      moves: { work },
      wakes: {
        payday: slowRules.wake({
          args: () => null,
          apply: ({ draft, random, log }) => {
            draft.purse[1] = draft.purse[1]! + 1 + random.nextInt(9);
            draft.waiting = false;
            log(`Seat 1 now holds ${draft.purse[1]}.`);
          },
        }),
      },
    });
    expect(() => checkHiddenInformation(slow, { seats: 2, games: 1, plies: 10 })).toThrow(/the wake "pay" \(payday\) at \d+ told seat 2 something hidden/);
  });

  // A world of hidden values, hidden cards and one public value, that notes each state its rules are asked about.
  function noted(seats: number, purse = (seat: number) => [seat]) {
    const asked: { readonly atlas: unknown; readonly cards: Readonly<Record<string, unknown>> }[] = [];
    const notedSchema = defineSchema({ atlas: value<number[]>(), purse: perSeat(value<number[]>(), { see: 'owner' }), cards: zone(card, { see: 'secret' }), taps: value<number>() });
    const notedRules = worldRulesFor(notedSchema);
    const tap = notedRules
      .move({
        label: 'Tap',
        who: () => [1],
        when: ({ state }) => {
          asked.push(state);
          return true;
        },
      })
      .apply(({ draft }) => {
        draft.taps += 1;
      });
    const game = notedRules.world({
      name: 'Noted',
      seats,
      setup: ({ newId, perSeat: eachSeat }) => ({ atlas: [1, 2, 3], purse: eachSeat(purse), cards: Object.fromEntries([1, 2, 3].map((rank) => [newId(), { rank }])), taps: 0 }),
      moves: { tap },
    });
    return { game, asked };
  }

  it('changes only what a seat cannot see, so its copies share the rest and the hidden pieces themselves', () => {
    const { game, asked } = noted(2);
    checkHiddenInformation(game, { seats: 2, games: 1, plies: 1 });
    expect(new Set(asked.map((state) => state.atlas)).size).toBe(1);
    expect(new Set(asked.flatMap((state) => Object.values(state.cards))).size).toBe(3);
  });

  it('is done with one changed copy before it makes the next, so it never holds them all', () => {
    const { game, asked } = noted(4);
    const { comparisons } = checkHiddenInformation(game, { seats: 4, games: 1, plies: 1 });
    const turns = asked.filter((state, i) => state !== asked[i - 1]);
    const returnedTo = new Set(turns.filter((state, i) => turns.indexOf(state) !== i));
    expect(comparisons).toBeGreaterThan(4);
    // Only the first position itself is asked about again, once its copies are done with.
    expect(returnedTo.size).toBeLessThanOrEqual(1);
  });

  it.each([
    ['different', (seat: number) => [seat]],
    ['equal', () => [0]],
  ])('writes each of many %s hidden values out once at a position, not once for every copy of its field', (_, purse) => {
    const written = (seats: number) => {
      const { game } = noted(seats, purse);
      const stringify = vi.spyOn(JSON, 'stringify');
      try {
        checkHiddenInformation(game, { seats, games: 1, plies: 0, watched: 3 });
        return stringify.mock.calls.filter(([written]) => Array.isArray(written) && written.length === 1 && typeof written[0] === 'number').length;
      } finally {
        stringify.mockRestore();
      }
    };
    // Each at most once in the state before the game starts, and once at the first position.
    expect(written(40)).toBeGreaterThan(0);
    expect(written(40)).toBeLessThanOrEqual(2 * 40);
  });

  it('refuses a hidden field the setup gave no value', () => {
    const game = withMoves({});
    const unset = { ...game, setup: (tools: Parameters<typeof game.setup>[0]) => Object.fromEntries(Object.entries(game.setup(tools)).filter(([name]) => name !== 'secret')) } as unknown as typeof game;
    expect(() => checkHiddenInformation(unset, { seats: 2, games: 1, plies: 0 })).toThrow(/^In random game 0 .*: the state holds no value for the hidden field secret\./);
  });

  it('names a leak at a position even when the next move or wake from it fails', () => {
    const failing = rules.move({ label: 'Fail', who: toMove, when: ({ state }) => (state.order[0] === undefined ? true : `The top card is ${state.order[0]}`) }).apply(() => {});
    const broken = rules.move({ label: 'Break', who: toMove }).apply(() => {
      throw new Error('This move is broken.');
    });
    const game = rules.game({ ...withMoves({}), moves: { failing, broken } } as unknown as Parameters<typeof rules.game>[0]);
    expect(() => checkHiddenInformation(game, { seats: 2, games: 1, plies: 1 })).toThrow(/is offered something that depends on what it cannot see/);

    const brokenWake = purseWorld(() => {
      throw new Error('This wake is broken.');
    }, () => 1);
    const rich = { ...brokenWake, setup: () => ({ purse: { 1: 100, 2: 0 } }) } as typeof brokenWake;
    expect(() => checkHiddenInformation(rich, { seats: 2, games: 1, plies: 5 })).toThrow(/is offered something that depends on what it cannot see/);
  });

  it('checks only as many seats at each position as it is asked to watch', () => {
    const all = checkHiddenInformation(withMoves({}), { seats: 4, games: 2, plies: 10 });
    const watched = checkHiddenInformation(withMoves({}), { seats: 4, games: 2, plies: 10, watched: 1 });
    expect(watched.comparisons).toBeGreaterThan(0);
    expect(watched.comparisons).toBeLessThan(all.comparisons);
  });
});

// A world where seat 1 works and the clock then pays it into a purse only it sees; seat 2 may spend once the purse it is given is full.
function purseWorld(payday: (context: { draft: { purse: Record<number, number> }; args: { seat: number }; random: { nextInt(max: number): number }; log: (text: string, options?: { to: number[] }) => void }) => void, spentFrom: (seat: number) => number) {
  const purseSchema = defineSchema({ purse: perSeat(value<number>(), { see: 'owner' }) });
  const purseRules = worldRulesFor(purseSchema, { wakes: wakes<{ payday: { seat: number } }>() });
  const work = purseRules.move({ label: 'Work', who: () => [1] }).apply(({ seat, now, wake }) => {
    wake('pay', { at: now + 1, move: 'payday', args: { seat } });
  });
  const spend = purseRules.move({ label: 'Spend', who: () => [2], when: ({ state, seat }) => (state.purse[spentFrom(seat)]! >= 100 ? true : 'Not yet') }).apply(() => {});
  return purseRules.world({
    name: 'Purses',
    seats: 2,
    setup: ({ perSeat: eachSeat }) => ({ purse: eachSeat(() => 0) }),
    moves: { work, spend },
    wakes: { payday: purseRules.wake({ args: (stored) => stored as { seat: number }, apply: payday }) },
  });
}
