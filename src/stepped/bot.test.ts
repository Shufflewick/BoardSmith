import { types } from 'node:util';
import { describe, expect, it } from 'vitest';
import { checkHiddenInformation, defineSchema, handOf, perSeat, piece, play, rulesFor, searchMove, start, value, viewOf, type GameRules, type Json, type State, type Views, zone } from './index.js';
import { checkers } from './examples/checkers.js';
import { candidates } from './picking.js';

const nimSchema = defineSchema({ pile: value<number>(), turn: value<number>(), winner: value<number | null>() });
const nimRules = rulesFor(nimSchema);
const take = nimRules
  .move({ label: 'Take', who: (state) => (state.winner === null ? state.turn : []) })
  .choose('count', ({ state }) => [1, 2].filter((count) => count <= state.pile))
  .apply(({ draft, seat, picks }) => {
    if (types.isProxy(draft)) throw new Error('The search made this move on a tracked draft.');
    draft.pile -= picks.count;
    if (draft.pile === 0) draft.winner = seat;
    draft.turn = 3 - seat;
  });
const nim = nimRules.game({
  name: 'Nim',
  players: { min: 2, max: 2 },
  setup: () => ({ pile: 5, turn: 1, winner: null }),
  moves: { take },
  bot: {
    fill: (view) => view,
    score: (state, seat) => (state.winner === null ? 0.5 : state.winner === seat ? 1 : 0),
  },
});

const secretSchema = defineSchema({ secrets: perSeat(value<number>(), { see: 'owner' }), turn: value<number>(), passes: value<number>() });
const secretRules = rulesFor(secretSchema);
const pass = secretRules.move({ label: 'Pass', who: (state) => (state.passes < 2 ? state.turn : []) }).apply(({ draft, seat }) => {
  draft.passes += 1;
  draft.turn = 3 - seat;
});
const filled: unknown[] = [];
const secrets = (fill: (view: { readonly secrets: { readonly mine: number }; readonly turn: number; readonly passes: number }, seat: number) => { secrets: Record<number, number>; turn: number; passes: number }) =>
  secretRules.game({
    name: 'Secrets',
    players: { min: 2, max: 2 },
    setup: () => ({ secrets: { 1: 11, 2: 22 }, turn: 1, passes: 0 }),
    moves: { pass },
    bot: {
      fill: (view, { seat }) => {
        filled.push(view);
        // @ts-expect-error The view holds only this seat's own secret.
        void view.secrets.others;
        return fill(view, seat);
      },
      score: () => 0.5,
    },
  });

const card = piece({ id: value<string>(), up: value<boolean>() });
const tableSchema = defineSchema({ hand: zone(card), table: zone(card), turn: value<number>() });
const tableRules = rulesFor(tableSchema);
const lay = tableRules
  .move({ label: 'Lay', who: (state) => state.turn })
  .choose('card', ({ state }) => Object.values(state.hand))
  .apply(({ draft, picks }) => {
    draft.table[picks.card.id] = picks.card;
    draft.table[picks.card.id]!.up = true;
    if (draft.hand[picks.card.id]!.up) throw new Error('Laying a card turned over the one in hand too.');
  });
const laying = tableRules.game({
  name: 'Laying',
  players: { min: 1, max: 1 },
  setup: () => ({ hand: { a: { id: 'a', up: false }, b: { id: 'b', up: false } }, table: {}, turn: 1 }),
  moves: { lay },
  bot: { fill: (view) => view, score: () => 0.5 },
});

const HAND = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const combinations = (items: readonly number[], size: number): number[][] =>
  size === 0 ? [[]] : items.flatMap((item, i) => combinations(items.slice(i + 1), size - 1).map((rest) => [item, ...rest]));
const handSum = (cards: readonly number[]) => cards.reduce((sum, card) => sum + HAND[card]!, 0);
const scoringSchema = defineSchema({ kept: value<readonly number[] | null>() });
const scoringRules = rulesFor(scoringSchema);
const keep = scoringRules
  .move({ label: 'Keep', who: (state) => (state.kept === null ? 1 : []) })
  .chooseMany('cards', () => ({ from: HAND.map((_, i) => i), min: 7, max: 7 }))
  .apply(({ draft, picks }) => {
    draft.kept = picks.cards;
  });
const scoring = scoringRules.game({
  name: 'Scoring',
  players: { min: 1, max: 1 },
  setup: () => ({ kept: null }),
  moves: { keep },
  bot: {
    fill: (view) => view,
    score: (state) => (state.kept === null ? 0 : handSum(state.kept) / handSum([3, 4, 5, 6, 7, 8, 9])),
    candidates: () => combinations(HAND.map((_, i) => i), 7)
      .sort((a, b) => handSum(b) - handSum(a))
      .map((cards) => ({ move: 'keep' as const, picks: { cards } })),
  },
});

const takenSchema = defineSchema({ taken: value<readonly number[] | null>() });
const takenRules = rulesFor(takenSchema);
const taking = (pick: { readonly cards: number; readonly min: number; readonly max: number }, check: (cards: readonly number[]) => boolean) =>
  takenRules.game({
    name: 'Taking',
    players: { min: 1, max: 1 },
    setup: () => ({ taken: null }),
    moves: {
      take: takenRules
        .move({ label: 'Take', who: () => 1 })
        .chooseMany('cards', () => ({ from: Array.from({ length: pick.cards }, (_, i) => i), min: pick.min, max: pick.max }))
        .check(({ picks }) => (check(picks.cards) ? true : 'Those cards stay in hand.'))
        .apply(({ draft, picks, end }) => {
          draft.taken = picks.cards;
          end({ winners: [1] });
        }),
    },
    bot: { fill: (view) => view, score: () => 0.5 },
  });
const withoutCard0 = taking({ cards: 32, min: 2, max: 2 }, (cards) => !cards.includes(0));

const pointSchema = defineSchema({ point: value<number | null>() });
const pointRules = rulesFor(pointSchema);
const placeStone = pointRules
  .move({ label: 'Place', who: () => 1 })
  .number('point', () => ({ min: 1, max: 361 }))
  .apply(({ draft, picks, end }) => {
    draft.point = picks.point;
    end({ winners: [1] });
  });
const points = (listed: readonly number[]) =>
  pointRules.game({
    name: 'Points',
    players: { min: 1, max: 1 },
    setup: () => ({ point: null }),
    moves: { place: placeStone },
    bot: {
      fill: (view) => view,
      score: (state) => (state.point === null ? 0 : 1 - Math.abs(state.point - 300) / 361),
      candidates: () => listed.map((point) => ({ move: 'place' as const, picks: { point } })),
    },
  });

const gridSchema = defineSchema({ placed: value<{ readonly x: number; readonly y: number } | null>() });
const gridRules = rulesFor(gridSchema);
const cells = Array.from({ length: 50 * 62 }, (_, i) => ({ x: i % 50, y: Math.floor(i / 50) }));
const distance = (cell: { readonly x: number; readonly y: number }) => Math.abs(cell.x - 40) + Math.abs(cell.y - 50);
const placeUnit = gridRules
  .move({ label: 'Place', who: () => 1 })
  .choose('space', () => cells)
  .apply(({ draft, picks, end }) => {
    draft.placed = picks.space;
    end({ winners: [1] });
  });
const grid = gridRules.game({
  name: 'Grid',
  players: { min: 1, max: 1 },
  setup: () => ({ placed: null }),
  moves: { place: placeUnit },
  bot: {
    fill: (view) => view,
    score: (state) => (state.placed === null ? 0 : Math.max(0, 1 - distance(state.placed) / 5)),
    // Promising spaces lie near the front line, row 50; the best of them is not listed first.
    candidates: () => cells.filter((cell) => cell.y === 50 && cell.x >= 30).map((space) => ({ move: 'place' as const, picks: { space } })),
  },
});

const markSchema = defineSchema({ marks: value<readonly number[]>(), turn: value<number>() });
const markRules = rulesFor(markSchema);
const mark = markRules
  .move({ label: 'Mark', who: (state) => state.turn })
  .choose('mark', () => Array.from({ length: 20 }, (_, i) => i + 1))
  .apply(({ draft, seat, picks, end }) => {
    draft.marks = [...draft.marks, picks.mark];
    draft.turn = 3 - seat;
    if (draft.marks.length === 10) end({ draw: true });
  });
const scored: (readonly number[])[] = [];
const marking = markRules.game({
  name: 'Marking',
  players: { min: 2, max: 2 },
  setup: () => ({ marks: [], turn: 1 }),
  moves: { mark },
  bot: {
    fill: (view) => view,
    score: (state) => {
      scored.push(state.marks);
      return 0.5;
    },
    candidates: (state) => [2, 4, 6].map((value) => ({ move: 'mark' as const, picks: { mark: value + state.marks.length } })),
  },
});

const turnSchema = defineSchema({ marks: value<readonly number[]>(), turn: value<number>(), marked: value<boolean>() });
const turnRules = rulesFor(turnSchema);
const markThenEnd = turnRules
  .move({ label: 'Mark', who: (state) => (state.marked ? [] : state.turn) })
  .choose('mark', () => Array.from({ length: 20 }, (_, i) => i + 1))
  .apply(({ draft, picks }) => {
    draft.marks = [...draft.marks, picks.mark];
    draft.marked = true;
  });
const endTurn = turnRules.move({ label: 'End turn', who: (state) => (state.marked ? state.turn : []) }).apply(({ draft, seat, end }) => {
  draft.marked = false;
  draft.turn = 3 - seat;
  if (draft.marks.length === 10) end({ draw: true });
});
const turnsScored: { readonly marks: number; readonly marked: boolean }[] = [];
const turnTaking = (listed: boolean) =>
  turnRules.game({
    name: 'Turn taking',
    players: { min: 2, max: 2 },
    setup: () => ({ marks: [], turn: 1, marked: false }),
    moves: { mark: markThenEnd, end: endTurn },
    bot: {
      fill: (view) => view,
      score: (state) => {
        turnsScored.push({ marks: state.marks.length, marked: state.marked });
        return 0.5;
      },
      levels: { easy: { iterations: 4, depth: 2 } },
      ...(listed ? { candidates: (state: { readonly marks: readonly number[]; readonly marked: boolean }) => (state.marked ? [{ move: 'end' as const, picks: {} }] : [2, 4, 6].map((value) => ({ move: 'mark' as const, picks: { mark: value + state.marks.length } }))) } : {}),
    },
  });

const fidgetSchema = defineSchema({ fidgets: value<number>(), ended: value<boolean>() });
const fidgetRules = rulesFor(fidgetSchema);
const fidgeting = (listed: boolean, stuck = false) =>
  fidgetRules.game({
    name: 'Fidgeting',
    players: { min: 2, max: 2 },
    setup: () => ({ fidgets: 0, ended: false }),
    moves: {
      fidget: fidgetRules.move({ label: 'Fidget', who: (state) => (state.ended ? [] : 1), optional: true }).apply(({ draft }) => {
        draft.fidgets += 1;
      }),
      end: fidgetRules
        .move({ label: 'End turn', who: (state) => (state.ended ? [] : 1) })
        .choose('now', () => [true])
        .check(({ state }) => (stuck && state.fidgets === 0 ? 'Fidget first.' : true))
        .apply(({ draft }) => {
          draft.ended = true;
        }),
    },
    bot: {
      fill: (view) => view,
      score: (state) => (state.fidgets > 0 ? 1 : 0),
      ...(listed ? { candidates: (_state: unknown, seat: number) => (seat === 1 ? [{ move: 'fidget' as const, picks: {} }, { move: 'end' as const, picks: { now: true as const } }] : []) } : {}),
    },
  });

const valued = piece({ value: value<number>() });
const hiddenRules = rulesFor(defineSchema({ hands: perSeat(zone(valued), { see: 'owner' }), turn: value<number>(), plays: value<readonly number[]>() }));
const playsAtScore: (readonly number[])[] = [];
// Each seat is dealt `hand` and the game ends when every card is played. The bot's fill deals the other seat what `guess` returns, with new ids on every pass.
const hiddenHands = (hand: readonly number[], guess: (roll: number) => readonly number[], score: (state: { readonly plays: readonly number[] }, seat: number) => number = () => 0.5) =>
  hiddenRules.game({
    name: 'Hidden hands',
    players: { min: 2, max: 2 },
    setup: ({ newId }) => {
      const dealt = () => Object.fromEntries(hand.map((one) => [newId(), { value: one }]));
      return { hands: { 1: dealt(), 2: dealt() }, turn: 1, plays: [] };
    },
    moves: {
      play: hiddenRules
        .move({ label: 'Play', who: (state) => (state.plays.length < hand.length * 2 ? state.turn : []) })
        .choose('card', ({ state, seat }) => Object.keys(handOf(state.hands, seat)))
        .apply(({ draft, seat, picks }) => {
          const held = handOf(draft.hands, seat);
          draft.plays = [...draft.plays, held[picks.card]!.value];
          delete held[picks.card];
          draft.turn = 3 - seat;
        }),
    },
    bot: {
      fill: (view, { seat, newId, random }) => {
        const { count } = view.hands.others[3 - seat]!;
        return { ...view, hands: { [seat]: view.hands.mine, [3 - seat]: Object.fromEntries(guess(random.next()).slice(0, count).map((one) => [newId(), { value: one }])) } };
      },
      score: (state, seat) => {
        playsAtScore.push(state.plays);
        return score(state, seat);
      },
      moveKey: (state, seat, { picks }) => String(handOf(state.hands, seat)[picks.card]!.value),
      levels: { easy: { iterations: 200, depth: 1 } },
    },
  });
const threeEach = hiddenHands([1, 2, 3], () => [1, 2, 3]);

function hiddenBotMove(game: ReturnType<typeof hiddenHands>) {
  playsAtScore.length = 0;
  return botMove(game, start(game, { seed: 'hidden', seats: 2 }).state, 1, 'hidden');
}

function botMove<T, W extends Views>(game: GameRules<T, W>, state: State<T>, seat: number, seed: string) {
  const found = searchMove(game, { view: viewOf(game.schema, state as State<unknown>, seat), seats: Object.keys(state.steps).length, seat, seed, level: 'easy' });
  if (!found.ok) throw new Error(found.reason);
  return found;
}

describe('the bot', () => {
  it('finds the winning move, searching plain copies of the state', () => {
    const { state } = start(nim, { seed: 'nim', seats: 2 });
    expect(botMove(nim, state, 1, 'a')).toEqual({ ok: true, move: 'take', picks: { count: 2 } });
  });

  it('plays checkers against itself to the end of the game', () => {
    let { state } = start(checkers, { seed: 'bots', seats: 2 });
    for (let ply = 0; state.data.outcome === null; ply += 1) {
      const seat = state.data.turn;
      const { move, picks } = botMove(checkers, state, seat, `ply ${ply}`);
      const played = play(checkers, state, { seat, move, picks, step: state.steps[seat]! });
      if (!played.ok) throw new Error(played.reason);
      state = played.state;
    }
    expect(state.data.outcome).not.toBeNull();
  }, 60_000);

  it('gives the same move for the same view and seed', () => {
    const { state } = start(checkers, { seed: 'same', seats: 2 });
    expect(botMove(checkers, state, 1, 'seed')).toEqual(botMove(checkers, state, 1, 'seed'));
  });

  it('hands the fill only what its seat sees', () => {
    filled.length = 0;
    const game = secrets((view, seat) => ({ secrets: { [seat]: view.secrets.mine, [3 - seat]: 0 }, turn: view.turn, passes: view.passes }));
    const { state } = start(game, { seed: 's', seats: 2 });
    botMove(game, state, 1, 'fill');
    expect(filled[0]).toEqual({ secrets: { mine: 11 }, turn: 1, passes: 0 });
  });

  it('refuses a fill that changes what its seat sees', () => {
    const game = secrets((view, seat) => ({ secrets: { [seat]: view.secrets.mine + 1, [3 - seat]: 0 }, turn: view.turn, passes: view.passes }));
    const { state } = start(game, { seed: 's', seats: 2 });
    expect(() => botMove(game, state, 1, 'fill')).toThrow("Secrets's bot filled in seat 1's view as a state the seat would see differently");
  });

  it('refuses a fill that leaves what its seat cannot see as something other than plain JSON data', () => {
    for (const [hidden, named] of [[undefined, 'undefined'], [Number.NaN, 'NaN']] as const) {
      const game = secrets((view, seat) => ({ secrets: { [seat]: view.secrets.mine, [3 - seat]: hidden as unknown as number }, turn: view.turn, passes: view.passes }));
      const { state } = start(game, { seed: 's', seats: 2 });
      expect(() => botMove(game, state, 1, 'fill')).toThrow(`Secrets's bot filled in ${named} at secrets.2. Fill in only plain JSON data: strings, finite numbers, booleans, null, arrays and plain objects.`);
    }
  });

  it('plays its picks on copies, so a move cannot change the piece it picked where it lay', () => {
    const { state } = start(laying, { seed: 'lay', seats: 1 });
    expect(botMove(laying, state, 1, 'lay').move).toBe('lay');
  });

  it('searches each pass on its own fill, leaving the view it was handed as it was', () => {
    let fills = 0;
    const fill = (view: Parameters<NonNullable<typeof nim.bot>['fill']>[0]) => {
      fills += 1;
      return view;
    };
    const counted = nimRules.game({ ...nim, bot: { ...nim.bot!, fill, levels: { easy: { iterations: 4, depth: 2 } } } });
    const { state } = start(counted, { seed: 'nim', seats: 2 });
    // A host hands the bot a view it parsed off the wire, which nothing has frozen.
    const view = structuredClone(viewOf(counted.schema, state as State<unknown>, 1));
    const before = structuredClone(view);
    searchMove(counted, { view, seats: 2, seat: 1, seed: 'own', level: 'easy' });
    expect({ fills, view }).toEqual({ fills: 4, view: before });
  });

  it('finds the best 7 of 10 cards, a hand past the first 30 combinations, when the game lists its candidates', () => {
    const { state } = start(scoring, { seed: 'scoring', seats: 1 });
    expect(botMove(scoring, state, 1, 'keep').picks).toEqual({ cards: [3, 4, 5, 6, 7, 8, 9] });
  });

  it('tries the candidates in the order listed when there are more of them than passes', () => {
    const nearest = points(Array.from({ length: 361 }, (_, i) => i + 1).sort((a, b) => Math.abs(a - 300) - Math.abs(b - 300)));
    const { state } = start(nearest, { seed: 'points', seats: 1 });
    expect(botMove(nearest, state, 1, 'place').picks).toEqual({ point: 300 });
  });

  it('finds the best space on a wide grid among the candidates it is given', () => {
    const { state } = start(grid, { seed: 'grid', seats: 1 });
    expect(botMove(grid, state, 1, 'place').picks).toEqual({ space: { x: 40, y: 50 } });
  });

  it('plays only the listed candidates in its playouts, for every seat', () => {
    scored.length = 0;
    const { state } = start(marking, { seed: 'marks', seats: 2 });
    botMove(marking, state, 1, 'marks');
    expect(scored.flatMap((marks) => marks.filter((value, ply) => ![2, 4, 6].includes(value - ply)))).toEqual([]);
  });

  it('refuses a listed candidate the move would refuse, even when it is the only one', () => {
    const { state } = start(points([]), { seed: 'points', seats: 1 });
    expect(() => botMove(points([362, 300]), state, 1, 'place')).toThrow("Points's bot listed a move seat 1 cannot make: point takes a whole number from 1 to 361, not 362. List only moves the seat may make now.");
    expect(() => botMove(points([0]), state, 1, 'place')).toThrow("Points's bot listed a move seat 1 cannot make: point takes a whole number from 1 to 361, not 0. List only moves the seat may make now.");
  });

  it('never picks an option the rules list as unavailable, even the one that would win', () => {
    const capped = nimRules.game({
      name: 'Capped Nim',
      players: { min: 2, max: 2 },
      setup: () => ({ pile: 2, turn: 1, winner: null }),
      moves: {
        take: nimRules
          .move({ label: 'Take', who: (state) => (state.winner === null ? state.turn : []) })
          .choose('count', ({ state }) => [1, 2].filter((count) => count <= state.pile), { when: ({ option }) => (option === 2 ? 'Take one at a time.' : true) })
          .apply(({ draft, seat, picks }) => {
            draft.pile -= picks.count;
            if (draft.pile === 0) draft.winner = seat;
            draft.turn = 3 - seat;
          }),
      },
      bot: { fill: (view) => view, score: (state, seat) => (state.winner === null ? 0.5 : state.winner === seat ? 1 : 0) },
    });
    const { state } = start(capped, { seed: 'capped', seats: 2 });
    expect(searchMove(capped, { view: viewOf(capped.schema, state, 1), seats: 2, seat: 1, seed: 's', level: 'easy' })).toEqual({ ok: true, move: 'take', picks: { count: 1 } });
  });

  it('takes an empty list of candidates as a seat with no move, when every pick its move offers is refused', () => {
    const stuck = markRules.game({
      name: 'Stuck',
      players: { min: 2, max: 2 },
      setup: () => ({ marks: [], turn: 1 }),
      moves: { mark: markRules.move({ label: 'Mark', who: (state) => state.turn }).choose('mark', () => [1, 2]).check(() => 'Nothing may be marked.').apply(() => {}) },
      bot: { fill: (view) => view, score: () => 0.5, candidates: () => [] },
    });
    const { state } = start(stuck, { seed: 'stuck', seats: 2 });
    expect(searchMove(stuck, { view: viewOf(stuck.schema, state, 1), seats: 2, seat: 1, seed: 's', level: 'easy' })).toEqual({ ok: false, reason: 'Seat 1 has no move to make now.' });
  });

  it('searches as many passes and playout moves as the game sets for the level', () => {
    scored.length = 0;
    const bounded = markRules.game({ name: 'Bounded', players: { min: 2, max: 2 }, setup: () => ({ marks: [], turn: 1 }), moves: { mark }, bot: { ...marking.bot!, levels: { easy: { iterations: 4, depth: 2 } } } });
    const { state } = start(bounded, { seed: 'bounded', seats: 2 });
    botMove(bounded, state, 1, 'bounded');
    expect(scored.map((marks) => marks.length)).toEqual([3, 3, 3, 3, 3, 3, 4, 4]);
  });

  it('revisits a move that names a piece the fill dealt when the game keys it by what matters, so the search reaches past it', () => {
    for (const [game, deepest] of [[{ ...threeEach, bot: { ...threeEach.bot!, moveKey: undefined } }, 3], [threeEach, 6]] as const) {
      hiddenBotMove(game);
      expect(Math.max(...playsAtScore.map((plays) => plays.length))).toBe(deepest);
    }
  });

  it('plays the first listed of the moves that share a key', () => {
    hiddenBotMove({ ...threeEach, bot: { ...threeEach.bot!, moveKey: () => 'any card' } });
    expect(playsAtScore.filter((plays) => plays.length >= 3).map((plays) => plays[1])).toEqual(expect.arrayContaining([1]));
    expect(playsAtScore.filter((plays) => plays.length >= 3 && plays[1] !== 1)).toEqual([]);
  });

  it('tries a move the guesses rarely deal only as often as its poor scores call for, not on nearly every pass that deals it', () => {
    let dealtRare = 0;
    const rare = hiddenHands([1, 2], (roll) => (roll < 0.03 ? (dealtRare += 1, [1, 9]) : [1, 2]), (state, seat) => (seat === 2 && state.plays[1] === 9 ? 0 : 1));
    hiddenBotMove({ ...rare, bot: { ...rare.bot!, levels: { easy: { iterations: 1000, depth: 1 } } } });
    expect(playsAtScore.filter((plays) => plays[1] === 9).length).toBeLessThan((dealtRare * 2) / 3);
  });

  it('refuses a move key that is not a string, naming the seat and move', () => {
    expect(() => hiddenBotMove({ ...threeEach, bot: { ...threeEach.bot!, moveKey: () => 5 as unknown as string } })).toThrow(
      "Hidden hands's bot moveKey returned 5 for seat 2's play. Return a string that tells this move apart from the seat's other play moves.",
    );
  });

  it('refuses a listed move the seat cannot make in the rules\' words, even where the move key cannot read it', () => {
    const listing = { ...threeEach, bot: { ...threeEach.bot!, candidates: (state: { readonly hands: Readonly<Record<number, Readonly<Record<string, unknown>>>> }, seat: number) => [...Object.keys(handOf(state.hands, seat)), ...(seat === 2 ? ['gone'] : [])].map((card) => ({ move: 'play' as const, picks: { card } })) } };
    expect(() => hiddenBotMove(listing)).toThrow("Hidden hands's bot listed a move seat 2 cannot make: ");
  });

  it('counts only moves with a choice toward a playout, and plays the forced moves after the last before scoring', () => {
    for (const [listed, marks] of [[true, [3, 3, 3, 3, 3, 3, 4, 4]], [false, [3, 3, 3, 3, 3, 3, 3, 3]]] as const) {
      turnsScored.length = 0;
      const game = turnTaking(listed);
      const { state } = start(game, { seed: 'turns', seats: 2 });
      botMove(game, state, 1, 'turns');
      expect(turnsScored).toEqual(marks.map((count) => ({ marks: count, marked: false })));
    }
  });

  it('counts a move toward a playout when the bot lists only it but the rules offer others', () => {
    scored.length = 0;
    const greedy = markRules.game({
      name: 'Greedy',
      players: { min: 2, max: 2 },
      setup: () => ({ marks: [], turn: 1 }),
      moves: { mark },
      bot: { ...marking.bot!, candidates: (state) => (state.marks.length === 0 ? [2, 4] : [1]).map((value) => ({ move: 'mark' as const, picks: { mark: value } })), levels: { easy: { iterations: 2, depth: 2 } } },
    });
    const { state } = start(greedy, { seed: 'greedy', seats: 2 });
    botMove(greedy, state, 1, 'greedy');
    expect(scored.map((marks) => marks.length)).toEqual([3, 3, 3, 3]);
  });

  it('ends a pass on a new move at the root that is the bot seat\'s only one while another seat also has a move', () => {
    const bothRules = rulesFor(defineSchema({ secret: value<number>({ see: 'nobody' }), moves: value<number>() }));
    const moved: number[] = [];
    let fills = 0;
    const both = bothRules.game({
      name: 'Both',
      players: { min: 2, max: 2 },
      setup: () => ({ secret: 0, moves: 0 }),
      moves: {
        go: bothRules
          .move({ label: 'Go', who: (state) => (state.moves < 6 ? [1, 2] : []) })
          .choose('way', () => [1, 2])
          .check(({ state, seat, picks }) => (seat === 2 || picks.way === 1 || state.secret === 0 ? true : 'Not that way.'))
          .apply(({ draft }) => { draft.moves += 1; }),
      },
      bot: {
        fill: (view) => ({ ...view, secret: fills++ === 0 ? 0 : 1 }),
        score: (state) => {
          moved.push(state.moves);
          return 0.5;
        },
        levels: { easy: { iterations: 4, depth: 1 } },
      },
    });
    const { state } = start(both, { seed: 'both', seats: 2 });
    botMove(both, state, 1, 'both');
    expect(moved.filter((_, i) => i % 2 === 0)).toEqual([2, 2, 3, 3]);
  });

  it('scores a position where every move is forced instead of playing it forever', () => {
    const tickRules = rulesFor(defineSchema({ ticks: value<number>(), opened: value<boolean>() }));
    const ticking = tickRules.game({
      name: 'Ticking',
      players: { min: 1, max: 1 },
      setup: () => ({ ticks: 0, opened: false }),
      moves: {
        open: tickRules.move({ label: 'Open', who: (state) => (state.opened ? [] : 1) }).choose('door', () => [1, 2]).apply(({ draft }) => { draft.opened = true; }),
        tick: tickRules.move({ label: 'Tick', who: (state) => (state.opened ? 1 : []) }).apply(({ draft }) => { draft.ticks += 1; }),
      },
      bot: { fill: (view) => view, score: (state) => (state.ticks > 0 ? 1 : 0) },
    });
    const { state } = start(ticking, { seed: 'ticks', seats: 1 });
    expect(botMove(ticking, state, 1, 'ticks').move).toBe('open');
  });

  it('keeps the default search for a level the game leaves undefined', () => {
    scored.length = 0;
    const bounded = markRules.game({ name: 'Bounded', players: { min: 2, max: 2 }, setup: () => ({ marks: [], turn: 1 }), moves: { mark }, bot: { ...marking.bot!, levels: { easy: undefined } } });
    const { state } = start(bounded, { seed: 'bounded', seats: 2 });
    botMove(bounded, state, 1, 'bounded');
    expect(scored).toHaveLength(300);
  });

  it('makes the best scored move when it has only passes enough to try each once', () => {
    const guessRules = rulesFor(defineSchema({ guess: value<number | null>() }));
    const guessing = guessRules.game({
      name: 'Guessing',
      players: { min: 1, max: 1 },
      setup: () => ({ guess: null }),
      moves: { guess: guessRules.move({ label: 'Guess', who: (state) => (state.guess === null ? 1 : []) }).choose('number', () => Array.from({ length: 20 }, (_, i) => i + 1)).apply(({ draft, picks }) => { draft.guess = picks.number; }) },
      bot: { fill: (view) => view, score: (state) => (state.guess === 13 ? 1 : 0), levels: { easy: { iterations: 20, depth: 1 } } },
    });
    const { state } = start(guessing, { seed: 'guess', seats: 1 });
    expect(botMove(guessing, state, 1, 'guess').picks).toEqual({ number: 13 });
  });

  it('refuses a level it does not know, or whose search is not a whole number of passes and moves above 0', () => {
    const levels = (easy: { iterations: number; depth: number }) => () =>
      markRules.game({ name: 'Bounded', players: { min: 2, max: 2 }, setup: () => ({ marks: [], turn: 1 }), moves: { mark }, bot: { ...marking.bot!, levels: { easy } } });
    expect(levels({ iterations: 0, depth: 2 })).toThrow('Bounded\'s bot searches easy with 0 passes and 2 playout moves. Give each a whole number of at least 1.');
    expect(levels({ iterations: 10, depth: 1.5 })).toThrow('Bounded\'s bot searches easy with 10 passes and 1.5 playout moves. Give each a whole number of at least 1.');
    // @ts-expect-error There is no level called Medium.
    expect(() => markRules.game({ name: 'Bounded', players: { min: 2, max: 2 }, setup: () => ({ marks: [], turn: 1 }), moves: { mark }, bot: { ...marking.bot!, levels: { Medium: { iterations: 1, depth: 1 } } } })).toThrow('Bounded\'s bot sets a level "Medium". Set easy, medium or hard.');
  });

  it('never picks one option twice when the options repeat', () => {
    expect(candidates({ name: 'goods', kind: 'chooseMany', from: ['gold', 'gold', 'wood'], min: 2, max: 2 })).toEqual([['gold', 'wood']]);
  });

  it('finds an answer to a choose-many pick of many options that leaves out the first option', () => {
    expect(botMove(withoutCard0, start(withoutCard0, { seed: 'taking', seats: 1 }).state, 1, 'take').move).toBe('take');
  });

  it('finds an answer to a choose-many pick of many options that takes only options late in the list', () => {
    const late = taking({ cards: 60, min: 2, max: 2 }, (cards) => cards.every((card) => card >= 40));
    expect(botMove(late, start(late, { seed: 'taking', seats: 1 }).state, 1, 'take').move).toBe('take');
  });

  it('tries answers of every size a long choose-many pick allows', () => {
    const answers = candidates({ name: 'cards', kind: 'chooseMany', from: Array.from({ length: 30 }, (_, i) => i), min: 1, max: 5 });
    expect(new Set(answers.map((answer) => (answer as unknown[]).length))).toEqual(new Set([1, 2, 3, 4, 5]));
  });

  it('tries the empty answer when a choose-many pick works its min out below 0', () => {
    expect(candidates({ name: 'cards', kind: 'chooseMany', from: [], min: -7, max: 0 })).toEqual([[]]);
  });

  it('plays a random game past a choose-many pick of many options that leaves out the first option', () => {
    expect(checkHiddenInformation(withoutCard0, { seats: 1, games: 1, plies: 1 }).positions).toBe(2);
  });

  it('plays random games past a choose-many pick whose bounds work out below 0 and between whole numbers', () => {
    const loose = taking({ cards: 5, min: -2, max: 2.5 }, () => true);
    expect(checkHiddenInformation(loose, { seats: 1, games: 5, plies: 1 }).positions).toBe(10);
  });

  it('lists the one answer at once when a pick must choose all of many options', () => {
    const hits = Array.from({ length: 40 }, (_, i) => `hit${i}`);
    expect(candidates({ name: 'hits', kind: 'chooseMany', from: hits, min: 40, max: 40 })).toEqual([hits]);
  });

  it('leaves optional moves out of its search unless the game lists them as candidates', () => {
    const unlisted = fidgeting(false);
    expect(botMove(unlisted, start(unlisted, { seed: 'f', seats: 2 }).state, 1, 'f')).toEqual({ ok: true, move: 'end', picks: { now: true } });
    const listed = fidgeting(true);
    expect(botMove(listed, start(listed, { seed: 'f', seats: 2 }).state, 1, 'f')).toEqual({ ok: true, move: 'fidget', picks: {} });
  });

  it('makes an optional move when the rules refuse every pick of the moves that are not', () => {
    const stuck = fidgeting(false, true);
    expect(botMove(stuck, start(stuck, { seed: 'f', seats: 2 }).state, 1, 'f')).toEqual({ ok: true, move: 'fidget', picks: {} });
  });

  it('names the levels when asked for another', () => {
    const { state } = start(checkers, { seed: 'level', seats: 2 });
    expect(searchMove(checkers, { view: viewOf(checkers.schema, state, 1), seats: 2, seat: 1, seed: 's', level: 'Hard' as 'hard' })).toEqual({ ok: false, reason: 'There is no bot level "Hard". Ask for easy, medium or hard.' });
  });

  it('says why it has no move to give', () => {
    const { state } = start(nim, { seed: 'nim', seats: 2 });
    expect(searchMove(nim, { view: viewOf(nim.schema, state, 2) as Json, seats: 2, seat: 2, seed: 's', level: 'easy' })).toEqual({ ok: false, reason: 'Seat 2 has no move to make now.' });
    const { bot: _none, ...withoutBot } = nim;
    expect(searchMove(withoutBot, { view: viewOf(nim.schema, state, 1), seats: 2, seat: 1, seed: 's', level: 'easy' })).toEqual({ ok: false, reason: 'Nim has no bot: give its rules a bot to fill in what a seat cannot see and score a position.' });
  });
});
