import { describe, it, expect } from 'vitest';
import { Game, GameElement, Space, Piece, Player, type ElementJSON, type GameOptions } from '../index.js';
import { TEST_WORLD_ELEMENT_ID_KEY } from './world-element-id-key.test-helper.js';
import { opaqueElementIds } from './element-ids.js';

class IndexGame extends Game<IndexGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Card, Zone, Table, Room]);
  }
}
class Card extends Piece<IndexGame> {}
class Zone extends Space<IndexGame> {}
class Table extends Zone {
  constructor(ctx: ConstructorParameters<typeof Zone>[0]) {
    super(ctx);
    this.create(Card, 'leg');
    this.create(Zone, 'drawer').create(Card, 'key');
  }
}
class Room extends Zone {
  constructor(ctx: ConstructorParameters<typeof Zone>[0]) {
    super(ctx);
    this.create(Table, 'table');
  }
}

function walk(from: GameElement, id: number): GameElement | undefined {
  if (from._t.id === id) return from;
  for (const child of from._t.children) {
    const found = walk(child, id);
    if (found) return found;
  }
  return undefined;
}

function subtree(root: GameElement): GameElement[] {
  return [root, ...root._t.children.flatMap(subtree)];
}

function unindexed(game: IndexGame): string[] {
  return [...subtree(game), ...subtree(game.pile)]
    .filter((element) => game._ctx._elementsById.get(element._t.id) !== element)
    .map((element) => `${element.name ?? element.constructor.name}#${element._t.id}`);
}

function restoredFresh(game: IndexGame): IndexGame {
  const fresh = new IndexGame({ ...game.getConstructorOptions(), playerCount: 2 } as GameOptions);
  fresh.loadSerializedState(game.toJSON());
  // The runner puts the id counter back from the snapshot, after the tree.
  fresh._ctx.sequence = game._ctx.sequence;
  return fresh;
}

function table() {
  const game = new IndexGame({ playerCount: 2, seed: 'id-index' });
  const deck = game.create(Zone, 'deck');
  const hand = game.create(Zone, 'hand');
  deck.createMany(52, Card, 'card');
  return { game, deck, hand };
}

describe('atId looks an element up instead of walking the tree', () => {
  it('finds an element created after the game started', () => {
    const { game, hand } = table();
    const card = hand.create(Card, 'late');
    expect(game.atId(card.id)).toBe(card);
  });

  it('finds a moved element from the game and from its new parent, and not from its old one', () => {
    const { game, deck, hand } = table();
    const card = deck._t.children[3] as Card;
    card.putInto(hand);

    expect(game.atId(card.id)).toBe(card);
    expect(hand.atId(card.id)).toBe(card);
    expect(deck.atId(card.id)).toBeUndefined();
  });

  it('does not find a removed element in the tree, and getElementById finds it in the pile', () => {
    const { game, deck } = table();
    const card = deck._t.children[0] as Card;
    card.remove();

    expect(game.atId(card.id)).toBeUndefined();
    expect(game.pile.atId(card.id)).toBe(card);
    expect(game.getElementById(card.id)).toBe(card);
  });
});

describe('atId after an in-place restore (the undo path)', () => {
  it('answers with the rebuilt element, not the one the restore discarded', () => {
    const { game, deck } = table();
    const before = deck._t.children[5] as Card;
    game.loadSerializedState(game.toJSON());

    const rebuilt = game.atId(before.id);
    expect(rebuilt).toBe(walk(game, before.id));
    expect(rebuilt).not.toBe(before);
    expect(rebuilt?.name).toBe(before.name);
  });

  it('does not find an element created after the state it went back to', () => {
    const { game, hand } = table();
    const state = game.toJSON();
    const later = hand.create(Card, 'later');
    game.loadSerializedState(state);

    expect(game.atId(later.id)).toBeUndefined();
    expect(game.getElementById(later.id)).toBeUndefined();
  });

  it('finds a card removed after the state it went back to in the tree, and not in the pile', () => {
    const { game, deck } = table();
    const state = game.toJSON();
    const card = deck._t.children[0] as Card;
    card.remove();
    game.loadSerializedState(state);

    expect(game.atId(card.id)).toBe(walk(game, card.id));
    expect(game.atId(card.id)).not.toBe(card);
    expect(game.pile.atId(card.id)).toBeUndefined();
  });
});

describe('the id index holds every element in the game tree and the pile', () => {
  it('after elements are created and moved', () => {
    const { game, deck, hand } = table();
    for (const card of deck._t.children.slice(0, 10)) (card as Card).putInto(hand);
    hand.create(Card, 'late');
    (deck._t.children[0] as Card).remove();
    expect(unindexed(game)).toEqual([]);
  });

  it('after an in-place restore of a state with cards in the pile', () => {
    const { game, deck } = table();
    for (const card of deck._t.children.slice(0, 3)) (card as Card).remove();
    game.loadSerializedState(game.toJSON());
    expect(unindexed(game)).toEqual([]);
  });

  it('after an in-place restore', () => {
    const { game, deck, hand } = table();
    const state = game.toJSON();
    deck.createMany(5, Card, 'late');
    (deck._t.children[0] as Card).putInto(hand);
    game.loadSerializedState(state);
    expect(unindexed(game)).toEqual([]);
  });

  it('after a restore into a fresh game, where the ids construction mints can be ids already restored', () => {
    const { game, deck, hand } = table();
    for (let i = 0; i < 20; i++) hand.create(Card, `late${i}`).putInto(deck, { position: 'first' });
    expect(unindexed(restoredFresh(game))).toEqual([]);
  });

  it('after a create whose constructor creates children, nested (#1107)', () => {
    const { game, hand } = table();
    hand.create(Room, 'room');
    expect(unindexed(game)).toEqual([]);
  });

  it('after a world adopts a partition', () => {
    const game = new IndexGame({ playerCount: 2, seed: 'id-index-adopt', worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    const room = game.create(Zone, 'room');
    room.createMany(10, Card, 'token');
    game.definePartition(room.id);
    const json = JSON.parse(JSON.stringify(room.toJSON())) as ElementJSON;
    game.evictSubtree(room.id);
    game.adoptSubtree(json);
    expect(unindexed(game)).toEqual([]);
  });
});

describe('a world refuses a partition in which two elements share an id (#1579)', () => {
  it('names the id and adopts nothing', () => {
    const game = new IndexGame({ playerCount: 2, seed: 'id-index-repeat', worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    const room = game.create(Zone, 'room');
    room.createMany(2, Card, 'token');
    game.definePartition(room.id);
    const json = JSON.parse(JSON.stringify(room.toJSON())) as ElementJSON;
    game.evictSubtree(room.id);
    json.children![1].id = json.children![0].id;

    expect(() => game.adoptSubtree(json)).toThrow(new RegExp(`id ${json.children![0].id}`));
    expect(game.atId(json.id)).toBeUndefined();
  });
});

class BrokenCard extends Card {
  constructor(ctx: ConstructorParameters<typeof Card>[0]) {
    super(ctx);
    throw new Error('broken card');
  }
}

class BrokenZone extends Zone {
  constructor(ctx: ConstructorParameters<typeof Zone>[0]) {
    super(ctx);
    this.create(Card, 'orphan');
    throw new Error('broken zone');
  }
}

describe.each([
  ['its attributes fail to apply (#963)', (parent: GameElement) => parent.create(Card, 'bad', { id: 5 } as never), /reserved/i],
  ['its subclass constructor throws (#1093)', (parent: GameElement) => parent.create(BrokenCard, 'bad'), /broken card/],
  ['its constructor creates a child and then throws (#1107)', (parent: GameElement) => parent.create(BrokenZone, 'bad'), /broken zone/],
] as const)('a create refused because %s leaves nothing in the id index', (_why, refuse, message) => {
  function refusedCreate(game: IndexGame, parent: GameElement): number[] {
    const before = game._ctx.sequence;
    expect(() => refuse(parent)).toThrow(message);
    return Array.from({ length: game._ctx.sequence - before }, (_, i) => game._ctx.ids.mint(before + i));
  }

  it('does not hold the half-built element, or anything created under it', () => {
    const { game, hand } = table();
    const ids = refusedCreate(game, hand);
    expect(ids.filter((id) => game._ctx._elementsById.has(id))).toEqual([]);
  });

  it('lets a world adopt a partition holding that id', () => {
    const game = new IndexGame({ playerCount: 2, seed: 'id-index-refused', worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    const room = game.create(Zone, 'room');
    const token = room.create(Card, 'token');
    const id = refusedCreate(game, room).at(-1)!;
    game.definePartition(room.id);
    const json = JSON.parse(JSON.stringify(room.toJSON())) as ElementJSON;
    game.evictSubtree(room.id);
    json.children = json.children!.map((child) => (child.id === token.id ? { ...child, id } : child));

    const adopted = game.adoptSubtree(json);
    expect(game.atId(id)?._t.parent).toBe(adopted);
  });
});

describe('atId in world mode', () => {
  function world() {
    const game = new IndexGame({ playerCount: 2, seed: 'id-index-world', worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    const room = game.create(Zone, 'room');
    const token = room.create(Card, 'token');
    game.definePartition(room.id);
    game.takeTouchedPartitions();
    return { game, room, token };
  }

  it('does not find an evicted partition, and does not keep it in memory', () => {
    const { game, room, token } = world();
    game.evictSubtree(room.id);

    expect(game.atId(room.id)).toBeUndefined();
    expect(game.atId(token.id)).toBeUndefined();
    const held = [...game._ctx._elementsById.values()];
    expect(held).not.toContain(room);
    expect(held).not.toContain(token);
  });

  it('finds an adopted partition, and marks it reached as a walk did', () => {
    const { game, room, token } = world();
    const json = JSON.parse(JSON.stringify(room.toJSON())) as ElementJSON;
    game.evictSubtree(room.id);
    const adopted = game.adoptSubtree(json);
    game.takeTouchedPartitions();

    const found = game.atId(token.id);
    expect(found).toBe(walk(game, token.id));
    expect(found).not.toBe(token);
    expect(found?._t.parent).toBe(adopted);
  });
});

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('atId never answers differently from a walk', () => {
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    it(`over a random run of creates, moves, removals, shuffles and restores (seed ${seed})`, () => {
      const random = mulberry32(seed);
      const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)];
      let game = new IndexGame({ playerCount: 2, seed: `id-index-${seed}` });
      const zones = [game.create(Zone, 'a'), game.create(Zone, 'b')];
      zones[0].createMany(6, Card, 'card');
      const seen = new Set<number>();
      const states: ReturnType<IndexGame['toJSON']>[] = [];

      for (let step = 0; step < 200; step++) {
        const spaces = [...game.all(Zone)];
        const cards = [...game.all(Card)];
        const operations = [
          () => pick(spaces).create(Card, `c${step}`),
          () => pick(spaces).create(Card, `c${step}`),
          () => pick(spaces).create(Zone, `z${step}`),
          () => cards.length > 0 && pick(cards).putInto(pick(spaces)),
          () => cards.length > 0 && pick(cards).putInto(pick(spaces)),
          () => cards.length > 0 && pick(cards).remove(),
          () => pick(spaces).shuffle(),
          () => states.push(game.toJSON()),
          () => states.length > 0 && game.loadSerializedState(pick(states)),
          () => (game = restoredFresh(game)),
        ];
        pick(operations)();

        expect(unindexed(game)).toEqual([]);
        for (const element of [...subtree(game), ...subtree(game.pile)]) seen.add(element._t.id);
        const askers = [game, ...subtree(game.pile), ...game.all(GameElement)];
        for (const id of [...seen, -1]) {
          expect(game.atId(id)).toBe(walk(game, id));
          expect(game.pile.atId(id)).toBe(walk(game.pile, id));
          const asker = pick(askers);
          expect(asker.atId(id)).toBe(walk(asker, id));
        }
      }
    });
  }
});

describe('a game holding a tree minted under another key (#1943)', () => {
  it('never gives a new element an id the tree already holds', () => {
    const minted = new IndexGame({ playerCount: 2, seed: 'bs1943-minted' });
    const zone = minted.create(Zone, 'zone');
    zone.create(Card, 'kept');
    const copy = new IndexGame({ playerCount: 2, seed: 'bs1943-copy' });
    const nextId = opaqueElementIds(copy.getConstructorOptions().elementIdKey as string).mint(minted._ctx.sequence);
    const tree = minted.toJSON();
    tree.children!.find((child) => child.name === 'zone')!.children![0]!.id = nextId;

    copy.loadSerializedState(tree, { adoptIds: true });
    copy._ctx.sequence = minted._ctx.sequence;
    const created = copy.create(Card, 'new');

    expect(created.id).not.toBe(nextId);
    expect(copy.getElementById(nextId)?.name).toBe('kept');
  });
});
