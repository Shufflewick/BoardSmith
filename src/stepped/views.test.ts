import { describe, expect, expectTypeOf, it } from 'vitest';
import { applyChanges, createState, defineSchema, perSeat, piece, play, rulesFor, schemaFromJson, schemaJson, start, value, view, viewChanges, viewOf, zone, type FaceDown, type PieceKind, type FaceUp, type Hidden, type SeatView, type SpectatorView, type State, type StateOf } from './index.js';

const card = piece({ rank: value<number>() });
const rowCard = piece({ rank: value<number>(), seenBy: value<number[]>() });
const schema = defineSchema({
  deck: zone(card, { see: 'nobody' }),
  reserve: zone(card, { see: 'secret' }),
  hands: perSeat(zone(card), { see: 'owner' }),
  bids: perSeat(value<number>(), { see: 'owner' }),
  row: zone(rowCard, { see: 'each' }),
  scores: perSeat(value<number>()),
  order: value<string[]>({ see: 'nobody' }),
  turn: value<number>(),
});
type Data = StateOf<typeof schema>;
const rules = rulesFor(schema);

const draw = rules.move({ label: 'Draw', who: (state) => state.turn }).apply(({ draft, seat }) => {
  const [top, ...rest] = draft.order;
  draft.hands[seat]![top!] = draft.deck[top!]!;
  delete draft.deck[top!];
  draft.order = rest;
  draft.turn = 3 - seat;
});

const shuffle = rules.move({ label: 'Shuffle', who: (state) => state.turn }).apply(({ draft, random, seat }) => {
  draft.order = random.shuffle(draft.order);
  draft.turn = 3 - seat;
});

const peek = rules
  .move({ label: 'Peek', who: (state) => state.turn })
  .choose('card', ({ state, seat }) => Object.keys(state.row).filter((id) => !state.row[id]!.seenBy.includes(seat)))
  .apply(({ draft, seat, picks }) => {
    draft.row[picks.card]!.seenBy = [...draft.row[picks.card]!.seenBy, seat];
  });

const game = rules.game({
  name: 'Test',
  players: { min: 1, max: 4 },
  setup: ({ newId, perSeat: eachSeat }) => {
    const deck: Data['deck'] = {};
    for (let rank = 1; rank <= 6; rank += 1) deck[newId()] = { rank };
    const row: Data['row'] = {};
    for (let rank = 7; rank <= 9; rank += 1) row[newId()] = { rank, seenBy: [] };
    return {
      deck,
      reserve: { [newId()]: { rank: 10 } },
      hands: eachSeat(() => ({})),
      bids: eachSeat((seat) => seat * 10),
      row,
      scores: eachSeat(() => 0),
      order: Object.keys(deck),
      turn: 1,
    };
  },
  moves: { draw, shuffle, peek },
  derived: {
    shared: (seen) => ({ leader: Object.entries(seen.scores).reduce((best, [seat, score]) => (score > best.score ? { seat: Number(seat), score } : best), { seat: 0, score: -1 }).seat }),
    mine: (seen) => ({ handTotal: Object.values(seen.hands.mine).reduce((total, { rank }) => total + rank, 0) }),
  },
});

function played(state: State<Data>, seat: number, name: string, picks: Record<string, unknown> = {}): State<Data> {
  const result = play(game, state, { seat, move: name, picks, step: state.steps[seat]! });
  if (!result.ok) throw new Error(result.reason);
  return result.state;
}

describe('views', () => {
  it('types each audience\'s view from the schema, leaving out what it may not see', () => {
    type Mine = SeatView<typeof game>['data'];
    type Watching = SpectatorView<typeof game>['data'];
    expectTypeOf<Mine['hands']['mine']>().toEqualTypeOf<{ readonly [id: string]: { readonly rank: number } }>();
    expectTypeOf<Mine['hands']['others'][string]>().toEqualTypeOf<Hidden>();
    expectTypeOf<Mine['deck']>().toEqualTypeOf<Hidden>();
    expectTypeOf<Mine['bids']>().toEqualTypeOf<{ readonly mine: number }>();
    expectTypeOf<Mine['row'][number]>().toEqualTypeOf<FaceUp<{ readonly rank: number; readonly seenBy: readonly number[] }> | FaceDown>();
    expectTypeOf<SeatView<typeof game>['derived']>().toEqualTypeOf<{ leader: number } & { handTotal: number }>();
    expectTypeOf<SpectatorView<typeof game>['derived']>().toEqualTypeOf<{ leader: number }>();
    const nobodys = defineSchema({ vault: perSeat(zone(card, { see: 'secret' }), { see: 'owner' }) });
    const vaulted = rulesFor(nobodys).game({ name: 'Test', players: { min: 1, max: 4 }, setup: ({ perSeat: eachSeat }) => ({ vault: eachSeat(() => ({})) }), moves: {}, after: (_, { end }) => end({ draw: true }) });
    expectTypeOf<SeatView<typeof vaulted>['data']['vault']>().toEqualTypeOf<{}>();
    expect(view(vaulted, start(vaulted, { seed: 's', seats: 2 }).state, 1).data.vault).toEqual({});
    // Compiled, never called: these lines check types only.
    const unread = (seen: Mine, watching: Watching): void => {
      // @ts-expect-error another seat's hand shows only its count
      void seen.hands.others[2]!['1'];
      for (const [, hand] of Object.entries(seen.hands.others)) {
        // @ts-expect-error walking the other seats gives each one's count, never its cards
        void hand['1'];
      }
      // @ts-expect-error a zone whose count is secret is in no view
      void seen.reserve;
      // @ts-expect-error a value nobody sees is in no view
      void seen.order;
      // @ts-expect-error a spectator has no hand of its own
      void watching.hands.mine;
      // @ts-expect-error a value only its owner sees is in no spectator's view
      void watching.bids;
      // @ts-expect-error a piece in a zone seen piece by piece may be face down
      void seen.row[0]!.piece;
    };
    expect(unread).toBeTypeOf('function');
  });

  it('builds each seat\'s view from the state and the declared visibility, with no game code', () => {
    const first = played(played(start(game, { seed: 's', seats: 2 }).state, 1, 'draw'), 2, 'peek', { card: '7' });
    const [drawn] = Object.keys(first.data.hands[1]!);
    expect(view(game, first, 1).data).toEqual({
      deck: { hidden: true, count: 5 },
      hands: { mine: { [drawn!]: first.data.hands[1]![drawn!] }, others: { 2: { hidden: true, count: 0 } } },
      bids: { mine: 10 },
      row: [{ faceDown: true }, { faceDown: true }, { faceDown: true }],
      scores: { 1: 0, 2: 0 },
      turn: 2,
    });
    expect(view(game, first, 2).data.row).toEqual([{ faceDown: false, id: '7', piece: { rank: 7, seenBy: [2] } }, { faceDown: true }, { faceDown: true }]);
    expect(view(game, first, 'spectator').data).toEqual({
      deck: { hidden: true, count: 5 },
      hands: { others: { 1: { hidden: true, count: 1 }, 2: { hidden: true, count: 0 } } },
      row: [{ faceDown: true }, { faceDown: true }, { faceDown: true }],
      scores: { 1: 0, 2: 0 },
      turn: 2,
    });
  });

  it('shows a piece in a zone seen piece by piece to a spectator once every seat has seen it', () => {
    const seenByOne = played(start(game, { seed: 's', seats: 2 }).state, 1, 'peek', { card: '8' });
    expect(view(game, seenByOne, 'spectator').data.row).toEqual([{ faceDown: true }, { faceDown: true }, { faceDown: true }]);
    const seenByAll = played(played(seenByOne, 1, 'draw'), 2, 'peek', { card: '8' });
    expect(view(game, seenByAll, 'spectator').data.row[0]).toEqual({ faceDown: false, id: '8', piece: { rank: 8, seenBy: [1, 2] } });
  });

  it('sends a seat the diff of its own view: nothing of a hidden card, and nothing when only hidden order or the random state changed', () => {
    const first = start(game, { seed: 's', seats: 2 }).state;
    const drawn = played(first, 1, 'draw');
    expect(viewChanges(view(game, first, 2), view(game, drawn, 2))).toEqual([
      { op: 'set', path: ['data', 'deck', 'count'], value: 5 },
      { op: 'set', path: ['data', 'hands', 'others', '1', 'count'], value: 1 },
      { op: 'set', path: ['data', 'turn'], value: 2 },
    ]);
    const shuffled = played(drawn, 2, 'shuffle');
    expect(shuffled.random).not.toEqual(drawn.random);
    expect(viewChanges(view(game, drawn, 1), view(game, shuffled, 1))).toEqual([{ op: 'set', path: ['data', 'turn'], value: 1 }]);
  });

  it('rebuilds the new view from the old one and its diff', () => {
    const first = start(game, { seed: 's', seats: 2 }).state;
    const later = played(played(first, 1, 'draw'), 2, 'draw');
    const before = view(game, first, 1);
    const after = view(game, later, 1);
    expect(applyChanges(before, viewChanges(before, after))).toEqual(after);
  });

  it('refuses derived values that would change what is sent, or that use one name twice', () => {
    const base = { name: game.name, players: game.players, setup: game.setup, moves: game.moves };
    const sorting = rules.game({ ...base, derived: { mine: (seen) => { (seen as { turn: number }).turn = 9; return {}; } } });
    expect(() => view(sorting, start(sorting, { seed: 's', seats: 2 }).state, 1)).toThrow(TypeError);
    const twice = rules.game({ ...base, derived: { shared: () => ({ score: 1 }), mine: () => ({ score: 2 }) } });
    expect(() => view(twice, start(twice, { seed: 's', seats: 2 }).state, 1)).toThrow(/score.*both shared and mine/);
  });

  it('computes derived values from each audience\'s view', () => {
    const drawn = played(start(game, { seed: 's', seats: 2 }).state, 1, 'draw');
    const rank = Object.values(drawn.data.hands[1]!)[0]!.rank;
    expect(view(game, drawn, 1).derived).toEqual({ leader: 1, handTotal: rank });
    expect(view(game, drawn, 2).derived).toEqual({ leader: 1, handTotal: 0 });
    expect(view(game, drawn, 'spectator').derived).toEqual({ leader: 1 });
  });

  it('builds every audience\'s view from the schema as plain data, with no game code', () => {
    const shipped = schemaFromJson(JSON.parse(JSON.stringify(schemaJson(game.schema))));
    const later = played(played(played(start(game, { seed: 's', seats: 2 }).state, 1, 'draw'), 2, 'peek', { card: '7' }), 2, 'draw');
    for (const audience of [1, 2, 'spectator'] as const) expect(viewOf(shipped, later, audience)).toEqual(view(game, later, audience as 1).data);
  });

  it('ships a piece that holds pieces of its own kind', () => {
    interface Crate { label: string; inner: Record<string, Crate> }
    const crate: PieceKind<Crate> = piece({ label: value<string>(), inner: zone(() => crate) });
    const nested = defineSchema({ crates: zone(crate), secret: zone(crate, { see: 'nobody' }) });
    const state = createState({ schema: nested, seed: 's', seats: 1, setup: () => ({ crates: { a: { label: 'A', inner: { b: { label: 'B', inner: {} } } } }, secret: {} }) });
    const shipped = schemaFromJson(JSON.parse(JSON.stringify(schemaJson(nested))));
    expect(viewOf(shipped, state, 1)).toEqual({ crates: { a: { label: 'A', inner: { b: { label: 'B', inner: {} } } } }, secret: { hidden: true, count: 0 } });
  });
});
