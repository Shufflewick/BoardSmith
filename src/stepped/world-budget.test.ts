// How large the call that shows a world's seat what it sees may grow, checked against the views the engine really builds.
import { describe, expect, it, vi } from 'vitest';
import { partitionsOf, residentState, schemaFromJson, viewOf, WorldBudget, type FieldJson, type Json, type Schema, type SchemaJson } from './index.js';

// Thousands of random worlds take seconds on a busy machine. A hang guard, not a budget.
vi.setConfig({ testTimeout: 120_000 });

const jsonByteLength = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
// Every sum here is checked against the call itself, never a limit.
const UNLIMITED = Number.MAX_SAFE_INTEGER;

type Random = () => number;
type Engine = { random: string; nextId: number; steps: Record<string, number> };

function seeded(seed: number): Random {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// For each seat, the most the sum says its call takes and what it does.
function measured(schema: Schema<unknown>, engine: Engine, data: Record<string, Json>, seats = Object.keys(engine.steps).map(Number)): { seat: number; bound: number; real: number }[] {
  const budget = new WorldBudget(schema, Object.keys(engine.steps).length, UNLIMITED);
  const parts = Object.entries(partitionsOf(schema, data)).map(([name, value]) => ({ value, ...budget.partition(name, value) }));
  const stateFor = (seat: number) => residentState(schema, engine, Object.fromEntries(parts.filter(({ audience }) => audience === 'everyone' || audience.includes(seat)).map(({ name, value }) => [name, value])));
  const sum = (some: typeof parts) => some.reduce((total, { cost }) => total + cost, 0);
  const shared = sum(parts.filter(({ audience }) => audience === 'everyone'));
  const spectator = viewOf(schema, stateFor(0), 'spectator');
  return seats.map((seat) => {
    const state = stateFor(seat);
    return {
      seat,
      bound: budget.total(shared, sum(parts.filter(({ audience }) => audience !== 'everyone' && audience.includes(seat)))),
      real: jsonByteLength([state, viewOf(schema, state, seat), spectator]),
    };
  });
}

const engineOf = (seats: number): Engine => ({ random: 'seed', nextId: 7, steps: Object.fromEntries(Array.from({ length: seats }, (_, index) => [index + 1, index])) });

const NAMES = ['', 'a', 'b', 'mine', 'others', '\u0001\u0002\u0003', '"\\', '\u{1F3B2}', 'é', 'long'.repeat(60)];
const some = <T>(random: Random, from: readonly T[]): T => from[Math.floor(random() * from.length)]!;
const names = (random: Random, most: number): string[] => [...new Set(Array.from({ length: Math.floor(random() * (most + 1)) }, () => some(random, NAMES)))];

// A schema of random fields, and a state to its shape.
function randomWorld(random: Random, seats: number): { json: SchemaJson; data: Record<string, Json> } {
  const pieces: Record<string, FieldJson>[] = Array.from({ length: 4 }, () => ({}));
  const field = (piece: number): FieldJson => {
    const kind = random();
    if (kind < 0.25) return { kind: 'value', see: some(random, ['everyone', 'nobody'] as const) };
    if (kind < 0.65) return { kind: 'zone', see: some(random, ['everyone', 'nobody', 'secret', 'each'] as const), of: piece };
    if (kind < 0.9) return { kind: 'perSeat', see: some(random, ['everyone', 'owner'] as const), of: field(piece) };
    return { kind: 'piece', piece };
  };
  // A piece holds only later ones, so its state ends.
  pieces.forEach((piece, index) => {
    for (const name of names(random, 5)) piece[name] = index + 1 < pieces.length ? field(index + 1) : { kind: 'value', see: some(random, ['everyone', 'nobody'] as const) };
    if (random() < 0.5) piece['seenBy'] = { kind: 'value', see: some(random, ['everyone', 'nobody'] as const) };
  });
  const seatList = Array.from({ length: seats }, (_, index) => index + 1);
  // Rules may name seats there are none of.
  const named = [...seatList, 0, -1, seats + 1];
  const pieceData = (piece: number): Record<string, Json> => ({
    ...Object.fromEntries(Object.entries(pieces[piece]!).map(([name, one]) => [name, dataOf(one)])),
    seenBy: random() < 0.2 ? named : named.filter(() => random() < 0.5),
  });
  const dataOf = (declared: FieldJson): Json => {
    switch (declared.kind) {
      case 'value':
        return some(random, [0, '', null, [], '\u0007', 'text', { '': 1 }] as Json[]);
      case 'zone':
        return Object.fromEntries(names(random, 3).map((id) => [id, pieceData(declared.of)]));
      case 'perSeat':
        return Object.fromEntries(seatList.filter(() => random() < 0.6).map((seat) => [seat, dataOf(declared.of)]));
      case 'piece':
        return pieceData(declared.piece);
    }
  };
  const fields: Record<string, FieldJson> = {};
  for (const name of names(random, 6)) {
    const declared = field(0);
    fields[name] = declared.kind === 'zone' ? { ...declared, see: some(random, ['secret', 'each'] as const) } : declared;
  }
  return { json: { fields, pieces }, data: Object.fromEntries(Object.entries(fields).map(([name, declared]) => [name, dataOf(declared)])) };
}

describe("the most a world's seat's call takes, summed over its partitions", () => {
  it("is never less than the call the engine's own views make, whatever the schema and state", () => {
    for (let seed = 1; seed <= 4000; seed += 1) {
      const random = seeded(seed);
      const seats = 1 + Math.floor(random() * 4);
      const { json, data } = randomWorld(random, seats);
      for (const { seat, bound, real } of measured(schemaFromJson(json), engineOf(seats), data)) {
        if (real > bound) throw new Error(`Seat ${seat} of the world made from ${seed} takes ${real} bytes, over the ${bound} summed: ${JSON.stringify({ json, data })}`);
      }
    }
  });

  it('counts the seats there are, once each, and no others', () => {
    const budget = new WorldBudget(schemaFromJson({ fields: { rooms: { kind: 'zone', see: 'each', of: 0 }, hands: { kind: 'perSeat', see: 'owner', of: { kind: 'value', see: 'everyone' } } }, pieces: [{}] }), 2, UNLIMITED);
    expect(budget.partition('rooms/a', { seenBy: [0, 2, 1, 2, 3, 1.5, -1] }).audience).toEqual([2, 1]);
    for (const [key, audience] of [['0', []], ['foo', []], ['2', [2]], ['3', []]] as const) expect(budget.partition(`hands/${key}`, 'x').audience).toEqual(audience);
  });

  it('looks at each kind of piece once, however many ways lead to it', () => {
    let looked = 0;
    const pieces = Array.from({ length: 200 }, (_, index): Record<string, FieldJson> => (index === 199 ? {} : { a: { kind: 'piece', piece: index + 1 }, b: { kind: 'piece', piece: index + 1 } }));
    const schema = schemaFromJson({ fields: { map: { kind: 'piece', piece: 0 } }, pieces });
    const values = vi.spyOn(Object, 'values').mockImplementation((of: object) => {
      // Far past what one look at each takes, so a walk down every path stops here.
      if ((looked += 1) > 10_000) throw new Error('Looked at the same pieces again and again.');
      return Object.entries(of).map(([, value]) => value);
    });
    try {
      new WorldBudget(schema, 1, UNLIMITED);
    } finally {
      values.mockRestore();
    }
  });

  // One-letter names, so what a view writes in place of an empty zone is as large beside it as it gets.
  const LETTERS = [...'abcdefghijklmnopqrstuvwxyz'];
  it.each<[string, FieldJson, Json]>([
    ['empty zones nobody sees into', { kind: 'zone', see: 'nobody', of: 1 }, {}],
    ['one hidden zone for each seat, seen by its owner', { kind: 'perSeat', see: 'owner', of: { kind: 'zone', see: 'nobody', of: 1 } }, { 1: {} }],
    ["owners' copies inside owners' copies", { kind: 'perSeat', see: 'owner', of: { kind: 'perSeat', see: 'owner', of: { kind: 'zone', see: 'nobody', of: 1 } } }, { 1: { 1: {} } }],
    ['single pieces seen by their seats', { kind: 'zone', see: 'each', of: 1 }, { '': { seenBy: [1] } }],
  ])('covers pieces of nothing but %s, which a view writes out at their largest', (_what, declared, value) => {
    const box = Object.fromEntries(LETTERS.map((name) => [name, value]));
    const boxes = Object.fromEntries(Array.from({ length: 300 }, (_, index) => [index, box]));
    for (const see of ['everyone', 'owner'] as const) {
      const pieces = [Object.fromEntries(LETTERS.map((name) => [name, declared])), { seenBy: { kind: 'value', see: 'everyone' } as const }];
      const [one] = measured(schemaFromJson({ fields: { map: { kind: 'perSeat', see, of: { kind: 'zone', see: 'everyone', of: 0 } } }, pieces }), engineOf(1), { map: { 1: boxes } });
      expect(one!.real).toBeLessThanOrEqual(one!.bound);
    }
  });

  it('is within a few percent of the call when nothing in what a seat sees is hidden, so no world is refused well below the limit', () => {
    const text: FieldJson = { kind: 'value', see: 'everyone' };
    const json: SchemaJson = { fields: { regions: { kind: 'perSeat', see: 'everyone', of: { kind: 'piece', piece: 0 } }, empires: { kind: 'perSeat', see: 'owner', of: text } }, pieces: [{ stars: { kind: 'zone', see: 'everyone', of: 1 } }, { name: text, owner: text }] };
    const stars = Object.fromEntries(Array.from({ length: 200 }, (_, index) => [`s${index}`, { name: `Star ${index}`, owner: index }]));
    const regions = Object.fromEntries(Array.from({ length: 160 }, (_, index) => [index + 1, { stars }]));
    const empires = Object.fromEntries(Array.from({ length: 500 }, (_, index) => [index + 1, 'e'.repeat(750)]));
    for (const { bound, real } of measured(schemaFromJson(json), engineOf(500), { regions, empires }, [1, 250, 500])) {
      expect(real).toBeGreaterThan(3 * 1024 * 1024);
      expect(bound / real).toBeLessThan(1.03);
    }
  });

  it('refuses a world whose heaviest seat sees more than the limit, naming the seat, and one everybody sees too much of, naming nobody', () => {
    const schema = schemaFromJson({ fields: { map: { kind: 'value', see: 'everyone' }, hands: { kind: 'perSeat', see: 'owner', of: { kind: 'value', see: 'everyone' } } }, pieces: [] });
    const { steps, ...engine } = engineOf(3);
    const world = new WorldBudget(schema, 3, 8 * 1024);
    const map = (bytes: number) => world.partition('map', 'm'.repeat(bytes)).cost;
    const hand = (seat: number, bytes: number) => ({ seat, cost: world.partition(`hands/${seat}`, 'h'.repeat(bytes)).cost });
    expect(world.refusal({ ...engine, steps }, map(100), hand(2, 100))).toBeNull();
    expect(world.refusal({ ...engine, steps }, map(100), undefined)).toBeNull();
    expect(world.refusal({ ...engine, steps }, map(100), hand(2, 4096))).toBe("what seat 2 sees of the world may take 9.7 KB, over the 8.0 KB the platform carries. For the game's developer: show each seat fewer or smaller partitions.");
    expect(world.refusal({ ...engine, steps }, map(4096), hand(2, 100))).toBe("what every seat sees of the world may take 13.4 KB, over the 8.0 KB the platform carries. For the game's developer: show each seat fewer or smaller partitions.");
    // One byte over reads the same as the limit once rounded, so both are told exactly.
    const room = 8 * 1024 - world.total(map(100), 0);
    expect(world.refusal({ ...engine, steps }, map(100), { seat: 2, cost: room })).toBeNull();
    expect(world.refusal({ ...engine, steps }, map(100), { seat: 2, cost: room + 1 })).toMatch(/^what seat 2 sees of the world may take 8,193 bytes, over the 8,192 bytes the platform carries\./);
    expect(world.refusal({ ...engine, steps, random: 'r'.repeat(2000) }, map(100), undefined)).toMatch(/^what the game's rules keep beside its data would take 2,0\d\d bytes, over the 1,120 the platform keeps for it\./);
  });
});
