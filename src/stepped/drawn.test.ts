import { describe, expect, it } from 'vitest';
import { cardName, defineSchema, perSeat, piece, rulesFor, schemaJson, squareGrid, standardCard, value, view, viewOf, zone, type GameRules, type State } from './index.js';
import { drawnTable, type DrawnTable } from './drawn.js';
import { rulesWire } from './wire.js';
import { table } from './testing.js';

const spell = piece({ title: value<string>(), power: value<number>({ see: 'nobody' }), seenBy: value<number[]>() }, { name: ({ title }) => `The ${title}` });
const man = piece({ seat: value<number>(), king: value<boolean>(), square: value<string | null>() }, { name: ({ king }) => (king ? 'King' : 'Man') });

const schema = defineSchema({
  stock: zone(standardCard, { see: 'nobody', kind: 'deck' }),
  hands: perSeat(zone(standardCard, { kind: 'hand' }), { see: 'owner' }),
  discard: zone(standardCard, { kind: 'pile', top: 'top' }),
  top: value<string>(),
  row: zone(spell, { see: 'each' }),
  men: zone(man, { kind: 'grid', board: squareGrid(8, 8), at: 'square', owner: 'seat' }),
  scores: perSeat(value<number>({ kind: 'score' })),
  turn: value<number>(),
  secret: value<string>({ see: 'nobody' }),
});
const rules = rulesFor(schema);
const lay = rules
  .move({ label: 'Lay', who: ({ turn }) => turn })
  .choose('card', ({ state, seat }) => Object.keys(state.hands[seat]!), { prompt: 'Which card?', zone: 'hands' })
  .chooseMany('men', ({ state }) => ({ from: Object.keys(state.men), min: 0, max: 1 }), { zone: ['men', 'row'] })
  .choose('suit', () => ['hearts', 'spades'], 'Which suit?')
  .apply(() => {});

const data = {
  stock: { 1: { rank: 2, suit: 'H' }, 2: { rank: 3, suit: 'H' } },
  hands: { 1: { 5: { rank: 5, suit: 'H' } }, 2: { 9: { rank: 12, suit: 'S' }, 10: { rank: 1, suit: 'C' } } },
  discard: { 11: { rank: 13, suit: 'D' }, 4: { rank: 4, suit: 'D' } },
  top: '11',
  row: { 20: { title: 'Lantern', power: 77, seenBy: [1] }, 21: { title: 'Oubliette', power: 78, seenBy: [2] } },
  men: { 30: { seat: 1, king: false, square: 'a1' }, 31: { seat: 2, king: true, square: null } },
  scores: { 1: 3, 2: 8 },
  turn: 1,
  secret: 'xyzzy',
} as const;
const game = rules.game({ name: 'Drawn', players: { min: 2, max: 2 }, setup: () => data, moves: { lay } });
const state: State<unknown> = table(game, { seats: 2, data }).state;

const shown = (seat: number | 'spectator', from: State<unknown> = state): DrawnTable => drawnTable((view(game as unknown as GameRules<unknown>, from as never, seat as never) as { derived: unknown }).derived)!;

describe('what the rules tell the table to draw', () => {
  it('names each piece a seat sees, by zone and by whose it is', () => {
    const { zones, seat } = shown(1);
    expect(seat).toBe(1);
    expect(zones['hands/1']).toMatchObject({ field: 'hands', label: 'Hands', seat: 1, kind: 'hand', count: 1, names: { 5: '5 of hearts' } });
    expect(zones['hands/2']).toMatchObject({ seat: 2, count: 2, names: {} });
    expect(zones['stock']).toMatchObject({ seat: null, kind: 'deck', count: 2, names: {} });
    expect(zones['discard']).toMatchObject({ kind: 'pile', top: '11', names: { 11: 'King of diamonds', 4: '4 of diamonds' } });
    expect(zones['row']).toMatchObject({ kind: null, count: 2, names: { 20: 'The Lantern' } });
  });

  it('places a grid’s pieces on its cells, and leaves one with no cell off it', () => {
    expect(shown('spectator').zones['men']).toMatchObject({ kind: 'grid', grid: { cols: 8, rows: 8, hex: false }, cells: { 30: 'a1' }, owners: { 30: 1, 31: 2 }, names: { 30: 'Man', 31: 'King' } });
  });

  it('points at every other value a seat sees, but the one that says which card tops a pile', () => {
    const { facts } = shown(1);
    expect(Object.keys(facts)).toEqual(['scores/1', 'scores/2', 'turn']);
    expect(facts['scores/2']).toEqual({ label: 'Scores', seat: 2, at: ['scores', '2'], score: true });
    expect(facts['turn']).toEqual({ label: 'Turn', seat: null, at: ['turn'] });
  });

  it('says which zones a pick is made in', () => {
    expect(shown(1).picks).toEqual({ lay: { card: ['hands'], men: ['men', 'row'] } });
  });

  it('sends no seat, and no spectator, the name of a piece it cannot see', () => {
    const wire = rulesWire(game as never);
    const views = Object.fromEntries([1, 2].map((seat) => [seat, viewOf(schema, state, seat)]));
    const derived = wire.derived({ spectator: viewOf(schema, state, 'spectator'), seats: views });
    const everything = (seat: 1 | 2) => JSON.stringify([views[seat], derived.seats[seat], wire.about]);
    expect(everything(1)).toContain('Lantern');
    for (const hidden of ['Oubliette', 'Queen of spades', 'Ace of clubs', '2 of hearts', '78', 'xyzzy']) expect(everything(1)).not.toContain(hidden);
    for (const hidden of ['Lantern', '5 of hearts', '2 of hearts', '77']) expect(everything(2)).not.toContain(hidden);
    for (const hidden of ['Lantern', 'Oubliette', ' of hearts', 'Queen of spades']) expect(JSON.stringify(derived.spectator)).not.toContain(hidden);
  });

  it('gives a name nothing of a field nobody sees', () => {
    const nosy = piece({ power: value<number>({ see: 'nobody' }) }, { name: (seen) => JSON.stringify(seen) });
    const only = defineSchema({ row: zone(nosy, { kind: 'hand' }), turn: value<number>() });
    const own = rulesFor(only);
    const wait = own.move({ label: 'Wait', who: () => 1 }).apply(() => {});
    const nosyGame = own.game({ name: 'Nosy', players: { min: 1, max: 1 }, setup: () => ({ row: { a: { power: 9 } }, turn: 1 }), moves: { wait } });
    const seen = drawnTable(view(nosyGame, table(nosyGame, { seats: 1 }).state, 1).derived)!;
    expect(seen.zones['row']!.names).toEqual({ a: '{}' });
    // @ts-expect-error a name cannot read a field nobody sees
    piece({ power: value<number>({ see: 'nobody' }) }, { name: ({ power }) => String(power) });
  });

  it('has a name read a field only its owner sees in a way a spectator’s view allows', () => {
    const clue = { marks: perSeat(value<string>(), { see: 'owner' }) };
    // @ts-expect-error a spectator has no marks of its own
    piece(clue, { name: ({ marks }) => marks.mine });
    piece(clue, { name: (seen) => ('marks' in seen ? seen.marks.mine : 'Clue') });
  });

  it('names a piece with no name by its fields, in words', () => {
    const plain = defineSchema({ row: zone(piece({ goldCost: value<number>(), tags: value<string[]>(), tapped: value<boolean>() }), { kind: 'hand' }) });
    const own = rulesFor(plain);
    const wait = own.move({ label: 'Wait', who: () => 1 }).apply(() => {});
    const plainGame = own.game({ name: 'Plain', players: { min: 1, max: 1 }, setup: () => ({ row: { a: { goldCost: 3, tags: ['fire', 'fast'], tapped: false } } }), moves: { wait } });
    expect(drawnTable(view(plainGame, table(plainGame, { seats: 1 }).state, 1).derived)!.zones['row']!.names).toEqual({ a: 'Gold cost 3, Tags fire and fast, Tapped no' });
  });

  it('reaches zones each seat keeps in one record, and zones inside pieces', () => {
    interface Crate { label: string; inside: Record<string, Crate> }
    const crate: import('./index.js').PieceKind<Crate, never> = piece({ label: value<string>(), inside: zone((): never => crate as never) }, { name: ({ label }) => label }) as never;
    const nested = defineSchema({ players: perSeat(piece({ hand: zone(standardCard, { kind: 'hand' }), coins: value<number>() }), { see: 'owner' }), crates: zone(crate as never) });
    const own = rulesFor(nested as never);
    const wait = own.move({ label: 'Wait', who: () => 1 }).apply(() => {});
    const start = { players: { 1: { hand: { a: { rank: 1, suit: 'H' } }, coins: 4 }, 2: { hand: {}, coins: 5 } }, crates: { c: { label: 'Big crate', inside: { d: { label: 'Small crate', inside: {} } } } } };
    const nestedGame = own.game({ name: 'Nested', players: { min: 2, max: 2 }, setup: () => start as never, moves: { wait } });
    const seen = drawnTable((view(nestedGame as never, table(nestedGame as never, { seats: 2 }).state as never, 1) as { derived: unknown }).derived)!;
    expect(seen.zones['players/1/hand']).toMatchObject({ field: 'players', label: 'Hand', seat: 1, names: { a: 'Ace of hearts' } });
    expect(seen.zones['players/2/hand']).toMatchObject({ seat: 2, count: 0 });
    expect(seen.facts['players/1/coins']).toEqual({ label: 'Coins', seat: 1, at: ['players', 'mine', 'coins'] });
    expect(seen.zones['crates/c/inside']).toMatchObject({ label: 'Inside, Big crate', names: { d: 'Small crate' } });
  });

  it('leaves a game with no kinds and no pick in a zone as it was, in its derived values and its schema', () => {
    const own = rulesFor(defineSchema({ hands: perSeat(zone(standardCard), { see: 'owner' }) }));
    const pass = own.move({ label: 'Pass', who: () => 1 }).apply(() => {});
    const bare = own.game({ name: 'Bare', players: { min: 2, max: 2 }, setup: ({ perSeat: each }) => ({ hands: each(() => ({})) }), moves: { pass } });
    expect(view(bare, table(bare, { seats: 2 }).state, 1).derived).toEqual({});
    expect(schemaJson(schema).fields['stock']).toEqual({ kind: 'zone', see: 'nobody', of: 0 });
  });

  it('keeps the kit’s view to what the author derives', () => {
    expect(table(game, { seats: 2, data }).view(1).derived).toEqual({});
  });

  it('refuses a pick in a field that holds no zone, and a pile topped by no field, naming them', () => {
    const pick = (zoneName: string) => rules.move({ label: 'Lay', who: () => 1 }).choose('card', () => ['a'], { zone: zoneName as 'hands' }).apply(() => {});
    const declare = (zoneName: string) => () => rules.game({ name: 'Drawn', players: { min: 2, max: 2 }, setup: () => data, moves: { lay: pick(zoneName) } });
    expect(declare('turn')).toThrow('Drawn’s move "Lay" makes the pick card in turn, which holds no zone. Name one of stock, hands, discard, row, men.');
    expect(declare('hands')).not.toThrow();
    const topless = rulesFor(defineSchema({ discard: zone(standardCard, { kind: 'pile', top: 'tpo' }) }));
    const pass = topless.move({ label: 'Pass', who: () => 1 }).apply(() => {});
    expect(() => topless.game({ name: 'Topless', players: { min: 1, max: 1 }, setup: () => ({ discard: {} }), moves: { pass } })).toThrow('Topless’s pile discard is topped by tpo, which is not a field beside it. Name the field that holds the top piece’s id.');
  });

  it('names a card in full', () => {
    expect([1, 7, 11, 12, 13].map((rank) => cardName({ rank, suit: 'C' }))).toEqual(['Ace of clubs', '7 of clubs', 'Jack of clubs', 'Queen of clubs', 'King of clubs']);
  });
});
