import { describe, it, expect } from 'vitest';
import {
  Game,
  GameElement,
  Space,
  Piece,
  Player,
  type ElementJSON,
  type GameOptions,
  DEFAULT_COLOR_PALETTE,
} from '../index.js';
import { encodeValue, decodeValue } from './game-element.js';
import { TEST_WORLD_ELEMENT_ID_KEY } from './world-element-id-key.test-helper.js';
import { worldElementIds } from './element-ids.js';

class WorldGame extends Game<WorldGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    // Registered so a partition one game serialized can be adopted by another: fromJSON resolves by class name.
    this.registerElements([Room, Token]);
  }
}

class Token extends Piece<WorldGame> {
  label!: string;
  link?: Token;
  tags?: string[];
}

class Room extends Space<WorldGame> {}

function roundTripJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function buildWorld(game: WorldGame) {
  const roomA = game.create(Space, 'roomA');
  const a0 = roomA.create(Token, 'a0', { label: 'a0' });
  const a1 = roomA.create(Token, 'a1', { label: 'a1' });

  const roomB = game.create(Space, 'roomB');
  const b0 = roomB.create(Token, 'b0', { label: 'b0' });
  const b1 = roomB.create(Token, 'b1', { label: 'b1' });
  const b2 = roomB.create(Token, 'b2', { label: 'b2' });

  const roomC = game.create(Space, 'roomC');
  roomC.create(Token, 'c0', { label: 'c0' });

  return { roomA, roomB, roomC, a0, a1, b0, b1, b2 };
}

function worldWithPartitions(seed: string) {
  const game = new WorldGame({ playerCount: 2, seed, worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
  const built = buildWorld(game);
  game.definePartition(built.roomA.id);
  game.definePartition(built.roomB.id);
  game.definePartition(built.roomC.id);
  game.takeTouchedPartitions();
  return { game, ...built };
}

function opened(game: WorldGame, id: number): GameElement {
  game.reachPartition(id);
  return game.partitionRoot(id) as GameElement;
}

describe('world mode: element references are id-based, not positional', () => {
  it('serializes element attribute refs as __elementId in world mode', () => {
    const game = new WorldGame({ playerCount: 2, seed: 'world-refs' , worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    const { roomB, b1, b2 } = buildWorld(game);
    b2.link = b1;

    const json = roomB.toJSON() as ElementJSON;
    const b2Json = json.children!.find((c) => c.name === 'b2')!;

    expect(b2Json.attributes.link).toEqual({ __elementId: b1.id });
  });

  it('refers to a removed element by id, and leaves the pile out of the game root', () => {
    const game = new WorldGame({ playerCount: 2, seed: 'world-pile', worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    const { roomB, b1, b2 } = buildWorld(game);
    b2.link = b1;
    b1.remove();

    const b2Json = (roomB.toJSON() as ElementJSON).children!.find((c) => c.name === 'b2')!;
    expect(b2Json.attributes.link).toEqual({ __elementId: b1.id });
    expect(game.toJSON()).not.toHaveProperty('pile');
  });

  it('negative control: snapshot mode still serializes refs as __elementRef branch paths', () => {
    const game = new WorldGame({ playerCount: 2, seed: 'snapshot-refs' });
    const { roomB, b1, b2 } = buildWorld(game);
    b2.link = b1;

    const json = roomB.toJSON() as ElementJSON;
    const b2Json = json.children!.find((c) => c.name === 'b2')!;

    expect(b2Json.attributes.link).toEqual({ __elementRef: b1.branch() });
  });

  it('an id-based ref survives a round trip through a PARTIAL, reordered tree', () => {
    const game = new WorldGame({ playerCount: 2, seed: 'world-partial' , worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    const { roomA, roomB, roomC, b1, b2 } = buildWorld(game);
    b2.link = b1;

    const aJson = roundTripJson(roomA.toJSON() as ElementJSON);
    const bJson = roundTripJson(roomB.toJSON() as ElementJSON);
    const cJson = roundTripJson(roomC.toJSON() as ElementJSON);

    game.evictSubtree(roomA.id);
    game.evictSubtree(roomB.id);
    game.evictSubtree(roomC.id);

    game.adoptSubtree(cJson);
    game.adoptSubtree(aJson);
    const adoptedB = game.adoptSubtree(bJson);

    const restoredB1 = adoptedB.all(Token).find((t) => t.name === 'b1')!;
    const restoredB2 = adoptedB.all(Token).find((t) => t.name === 'b2')! as Token;

    expect(restoredB2.link).toBe(restoredB1);
    expect(restoredB2.link!.label).toBe('b1');
  });

  it('proves the hazard: a branch-path ref resolves to a DIFFERENT element in the same partial tree', () => {
    const donor = new WorldGame({ playerCount: 2, seed: 'branch-hazard' });
    const { roomA, roomB, roomC, a1, b1, b2 } = buildWorld(donor);
    b2.link = b1;

    const aJson = roundTripJson(roomA.toJSON() as ElementJSON);
    const bJson = roundTripJson(roomB.toJSON() as ElementJSON);
    const cJson = roundTripJson(roomC.toJSON() as ElementJSON);
    const recordedBranch = (bJson.children!.find((c) => c.name === 'b2')!.attributes
      .link as { __elementRef: string }).__elementRef;
    expect(recordedBranch).toBe(b1.branch());

    const game = new WorldGame({ playerCount: 2, seed: 'branch-hazard', worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    game.adoptSubtree(cJson);
    const adoptedA = game.adoptSubtree(aJson);
    const adoptedB = game.adoptSubtree(bJson);

    const restoredB2 = adoptedB.all(Token).find((t) => t.name === 'b2')! as Token;
    const restoredA1 = adoptedA.all(Token).find((t) => t.name === 'a1')!;

    expect(restoredB2.link).toBe(restoredA1);
    expect(restoredB2.link!.name).not.toBe('b1');
    expect(a1.name).toBe('a1');
  });

  it('preserves a ref into a NON-RESIDENT partition instead of nulling it', () => {
    const game = new WorldGame({ playerCount: 2, seed: 'dangling-ref' , worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    const { roomA, roomB, roomC, a1, b2 } = buildWorld(game);
    b2.link = a1;
    const aId = a1.id;

    const bJson = roundTripJson(roomB.toJSON() as ElementJSON);
    game.evictSubtree(roomA.id);
    game.evictSubtree(roomB.id);
    game.evictSubtree(roomC.id);

    const adoptedB = game.adoptSubtree(bJson);
    const restoredB2 = adoptedB.all(Token).find((t) => t.name === 'b2')!;

    expect((restoredB2 as unknown as Record<string, unknown>).link).toEqual({
      __elementId: aId,
    });

    const reserialized = adoptedB.toJSON() as ElementJSON;
    const b2Json = reserialized.children!.find((c) => c.name === 'b2')!;
    expect(b2Json.attributes.link).toEqual({ __elementId: aId });
  });
});

describe('world mode: marker keys in user data (#760)', () => {
  it('refuses user data shaped like a kept ref, but re-encodes a ref decode kept', () => {
    const game = new WorldGame({ playerCount: 2, seed: 'marker-keys', worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    expect(() => encodeValue({ __elementId: 5 }, game._ctx, 'test', 'scores')).toThrow(/__elementId/);
    const kept = decodeValue({ __elementId: 999999 }, game);
    expect(encodeValue(kept, game._ctx, 'test', 'scores')).toEqual({ __elementId: 999999 });
  });
});

describe('Game.adoptSubtree', () => {
  it('grafts a serialized subtree directly under the game', () => {
    const game = new WorldGame({ playerCount: 2, seed: 'adopt-basic' , worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    const { roomB } = buildWorld(game);
    const bJson = roundTripJson(roomB.toJSON() as ElementJSON);
    game.evictSubtree(roomB.id);

    const adopted = game.adoptSubtree(bJson);

    expect(adopted.parent).toBe(game);
    expect(adopted.name).toBe('roomB');
    expect(adopted.all(Token).map((t) => t.name)).toEqual(['b0', 'b1', 'b2']);
    expect(game.getElementById(adopted.id)).toBe(adopted);
  });

  it('raises the id counter so a later create() cannot collide with an adopted id', () => {
    const donor = new WorldGame({ playerCount: 2, seed: 'donor' , worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    for (let i = 0; i < 40; i++) donor.create(Space, `filler-${i}`);
    const highRoom = donor.create(Space, 'high-room');
    const highToken = highRoom.create(Token, 'high-token', { label: 'high' });
    const highJson = roundTripJson(highRoom.toJSON() as ElementJSON);

    const game = new WorldGame({ playerCount: 2, seed: 'collide' , worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    // Compared as counter values: an id is the keyed cipher of one (#482).
    const cursorOf = (id: number) => worldElementIds(TEST_WORLD_ELEMENT_ID_KEY).cursorOf(id);
    expect(cursorOf(highToken.id)).toBeGreaterThan(20);

    const adopted = game.adoptSubtree(highJson);
    const adoptedIds = new Set([adopted.id, ...adopted.all(Token).map((t) => t.id)]);

    const fresh = game.create(Space, 'fresh');
    expect(adoptedIds.has(fresh.id)).toBe(false);
    expect(cursorOf(fresh.id)).toBeGreaterThan(Math.max(...[...adoptedIds].map(cursorOf)));
    expect(game.getElementById(fresh.id)).toBe(fresh);
  });

  it('refuses an adoption whose ids are already resident', () => {
    const game = new WorldGame({ playerCount: 2, seed: 'dupe-ids' , worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    const { roomB } = buildWorld(game);
    const bJson = roundTripJson(roomB.toJSON() as ElementJSON);

    expect(() => game.adoptSubtree(bJson)).toThrow(/already resident/i);
    expect(() => game.adoptSubtree(bJson)).toThrow(new RegExp(String(roomB.id)));
  });

  it('refuses to adopt outside world mode, because branch refs would be grafted', () => {
    const game = new WorldGame({ playerCount: 2, seed: 'no-world-mode' });
    const { roomB } = buildWorld(game);
    const bJson = roundTripJson(roomB.toJSON() as ElementJSON);

    expect(() => game.adoptSubtree(bJson)).toThrow(/worldMode: true/);
  });

  it('does not visit the resident tree or the pile to check for an id clash (#755)', () => {
    const game = new WorldGame({ playerCount: 2, seed: 'adopt-no-walk', worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    const { roomB } = buildWorld(game);
    const resident = game.create(Space, 'resident');
    resident.createMany(50, Token, 'r');
    resident.create(Token, 'gone').remove();
    const bJson = roundTripJson(roomB.toJSON() as ElementJSON);
    game.evictSubtree(roomB.id);

    let childReads = 0;
    for (const element of [resident, ...resident.all(GameElement), game.pile, ...game.pile.all(GameElement)]) {
      element._t = new Proxy(element._t, {
        get(target, key, receiver) {
          if (key === 'children') childReads++;
          return Reflect.get(target, key, receiver);
        },
      });
    }

    game.adoptSubtree(bJson);
    expect(childReads).toBe(0);
  });

  it('refuses an adoption carrying the id of an element in the pile', () => {
    const game = new WorldGame({ playerCount: 2, seed: 'dupe-pile', worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    const { roomB } = buildWorld(game);
    const bJson = roundTripJson(roomB.toJSON() as ElementJSON);
    game.evictSubtree(roomB.id);
    const piled = game.create(Token, 'piled', { label: 'piled' });
    piled.remove();
    bJson.children![0].id = piled.id;

    expect(() => game.adoptSubtree(bJson)).toThrow(new RegExp(`element id ${piled.id} is already resident`));
  });

  it('refuses an adoption carrying the pile\'s own id after an in-place restore', () => {
    const game = new WorldGame({ playerCount: 2, seed: 'dupe-pile-restore', worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    const { roomB } = buildWorld(game);
    const bJson = roundTripJson(roomB.toJSON() as ElementJSON);
    game.evictSubtree(roomB.id);
    game.loadSerializedState(game.toJSON());
    bJson.children![0].id = game.pile.id;

    expect(() => game.adoptSubtree(bJson)).toThrow(new RegExp(`element id ${game.pile.id} is already resident`));
  });

  it('refuses an adoption whose ids were adopted before, then still accepts it after an eviction', () => {
    const game = new WorldGame({ playerCount: 2, seed: 'dupe-readopt', worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    const { roomB } = buildWorld(game);
    const bJson = roundTripJson(roomB.toJSON() as ElementJSON);
    game.evictSubtree(roomB.id);
    const adopted = game.adoptSubtree(bJson);

    expect(() => game.adoptSubtree(bJson)).toThrow(/already resident/);
    game.evictSubtree(adopted.id);
    expect(game.adoptSubtree(bJson).name).toBe('roomB');
  });
});

describe('a partition root hangs directly from the game (#1188)', () => {
  const rootRefusal = /a partition root must be a direct child of the game/;

  it('refuses to define a root inside another element', () => {
    const game = new WorldGame({ playerCount: 2, seed: 'define-nested', worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    const hall = game.create(Space, 'hall');
    const room = hall.create(Room, 'room');

    expect(() => game.definePartition(room.id)).toThrow(rootRefusal);
    expect(() => game.definePartition(room.id)).toThrow(new RegExp(`"room" \\(id ${room.id}\\) as a partition: it sits inside "hall" \\(id ${hall.id}\\)`));
    expect(game.partitionRoot(room.id)).toBeUndefined();
  });

  it('refuses to define a root inside another partition, which would be stored twice', () => {
    const game = new WorldGame({ playerCount: 2, seed: 'define-in-partition', worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    const region = game.create(Space, 'region');
    const room = region.create(Room, 'room');
    game.definePartition(region.id);

    expect(() => game.definePartition(room.id)).toThrow(rootRefusal);
    expect(game.partitionRoot(room.id)).toBeUndefined();
  });

  it('refuses to define a removed element as a root', () => {
    const game = new WorldGame({ playerCount: 2, seed: 'define-removed', worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    const room = game.create(Room, 'room');
    room.remove();

    expect(() => game.definePartition(room.id)).toThrow(rootRefusal);
  });

});

describe('Game.evictSubtree', () => {
  it('detaches the subtree so it costs nothing to traverse', () => {
    const game = new WorldGame({ playerCount: 2, seed: 'evict' , worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    const { roomB, b1 } = buildWorld(game);
    const bId = roomB.id;

    game.evictSubtree(bId);

    expect(game.getElementById(bId)).toBeUndefined();
    expect(game.getElementById(b1.id)).toBeUndefined();
    expect(game.all(Token).map((t) => t.name)).toEqual(['a0', 'a1', 'c0']);
  });

  it('refuses to evict the game root', () => {
    const game = new WorldGame({ playerCount: 2, seed: 'evict-root' , worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    expect(() => game.evictSubtree(game.id)).toThrow(/game root/i);
  });

  it('names an id that is not resident', () => {
    const game = new WorldGame({ playerCount: 2, seed: 'evict-missing' , worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    expect(() => game.evictSubtree(4242)).toThrow(/4242/);
  });
});

describe('Game.rebaselinePartitions', () => {
  it('leaves nothing outstanding, so a later eviction keeps no mark', () => {
    const { game, roomB } = worldWithPartitions('rebaseline-evict');
    (game.partitionRoot(roomB.id) as Space<WorldGame>).name = 'roomB2';

    game.rebaselinePartitions([roomB.id]);
    game.evictSubtree(roomB.id);

    expect([...game.takeTouchedPartitions()]).toEqual([]);
  });

  it('drops the mark a cross-root move left on the roots it names', () => {
    const { game, roomA, roomB, b0 } = worldWithPartitions('rebaseline-move');
    b0.putInto(roomA);

    game.rebaselinePartitions([roomA.id, roomB.id]);

    expect([...game.takeTouchedPartitions()]).toEqual([]);
  });

  it('keeps the mark of a root it was NOT told about', () => {
    const { game, roomA, roomB, b0 } = worldWithPartitions('rebaseline-partial');
    b0.putInto(roomA);

    game.rebaselinePartitions([roomA.id]);

    expect([...game.takeTouchedPartitions()]).toEqual([roomB.id]);
  });

  it('refuses an id that is not a resident partition root', () => {
    const { game } = worldWithPartitions('rebaseline-missing');
    expect(() => game.rebaselinePartitions([4242])).toThrow(/4242/);
  });
});

describe('shuffle partition marking (#962)', () => {
  it("marks the partition of a root whose grant a shuffle of the game cleared, though the command reached no partition", () => {
    const game = new WorldGame({ playerCount: 2, seed: 'shuffle-grant', worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    const rooms = game.createMany(4, Room, 'room');
    for (const room of rooms) game.definePartition(room.id);
    rooms[1]!.addVisibleTo(2);
    game.takeTouchedPartitions();

    game.shuffle();

    expect(rooms[1]!._visibility).toBeUndefined();
    expect(game.takeTouchedPartitions().has(rooms[1]!.id)).toBe(true);
  });
});

describe('moveToInternal partition marking', () => {
  it('marks BOTH endpoints of a cross-partition move', () => {
    const { game, roomA, roomB, b0 } = worldWithPartitions('cross-move');

    b0.putInto(roomA);

    expect([...game.takeTouchedPartitions()].sort()).toEqual([roomA.id, roomB.id].sort());
  });

  it('marks one partition for a move that stays inside it', () => {
    const { game, roomB, b0 } = worldWithPartitions('inside-move');

    b0.putInto(roomB, { position: 'last' });

    expect([...game.takeTouchedPartitions()]).toEqual([roomB.id]);
  });

  it('refuses to move a partition root anywhere but directly under the game (#1170)', () => {
    const { game, roomA, roomC } = worldWithPartitions('root-move');
    const refusal = /"roomC" \(id: \d+\) is a world partition root, and a partition's root must stay directly under the game\. Move what is inside it instead/;

    expect(() => roomC.reparent(roomA)).toThrow(refusal);
    expect(() => roomC.reparent(game.players[0]!)).toThrow(refusal);
    expect(() => roomC.remove()).toThrow(refusal);

    expect(roomC.parent).toBe(game);
    expect([...game.takeTouchedPartitions()]).toEqual([]);
  });

  it("still moves a partition root's contents, and reorders a root among the game's children", () => {
    const { game, roomA, roomC } = worldWithPartitions('root-contents-move');
    const moved = roomC.all(Token);

    for (const token of moved) token.putInto(roomA);
    roomC.reparent(game, 'first');

    expect(roomA.all(Token)).toEqual(expect.arrayContaining(moved));
    expect(game.first(Space)).toBe(roomC);
  });

  it('marks nothing for a REJECTED move', () => {
    const { game, roomA, roomB, b0 } = worldWithPartitions('rejected-move');
    roomB.sealed = true;
    // Sealing is itself an attribute change; re-baseline so only the rejected moves are measured.
    game.takeTouchedPartitions();

    expect(() => b0.putInto(roomA)).toThrow(/sealed/i);
    expect(() => b0.putInto(b0)).toThrow(/into itself/i);
    expect(() => roomA.reparent(roomA.first(Token)!)).toThrow(/descendant|itself/i);

    expect([...game.takeTouchedPartitions()]).toEqual([]);
  });

  it('records nothing for an element outside every partition', () => {
    const { game, roomA } = worldWithPartitions('outside-partitions');
    const loose = game.create(Space, 'loose');
    const drifter = loose.create(Token, 'drifter', { label: 'drifter' });
    game.takeTouchedPartitions();

    drifter.putInto(roomA);

    expect([...game.takeTouchedPartitions()]).toEqual([roomA.id]);
  });

  it('taking the set re-baselines, and leaves residency alone', () => {
    const { game, roomA, b0 } = worldWithPartitions('take-touched');
    b0.putInto(roomA);
    expect(game.takeTouchedPartitions().size).toBe(2);

    expect(game.takeTouchedPartitions().size).toBe(0);
    expect(game.getElementById(b0.id)).toBe(b0);
  });

  it('adoption itself does not add to the move-touched set', () => {
    const game = new WorldGame({ playerCount: 2, seed: 'adopt-not-touched' , worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    const { roomB } = buildWorld(game);
    const bJson = roundTripJson(roomB.toJSON() as ElementJSON);
    game.evictSubtree(roomB.id);
    game.takeTouchedPartitions();

    game.adoptSubtree(bJson);

    expect([...game.takeTouchedPartitions()]).toEqual([]);
  });

  it('negative control: snapshot mode records no partitions at all', () => {
    const game = new WorldGame({ playerCount: 2, seed: 'snapshot-moves' });
    const { roomA, b0 } = buildWorld(game);

    b0.putInto(roomA);

    expect(game.takeTouchedPartitions().size).toBe(0);
  });
});

describe('attribute writes mark the partition they land in', () => {
  it('marks the partition an attribute write reached through an element.game walk', () => {
    const { game, roomA, b0, a0 } = worldWithPartitions('attr-walk');

    const reached = b0.game.getElementById(a0.id)! as Token;
    reached.label = 'rewritten';

    expect([...game.takeTouchedPartitions()]).toEqual([roomA.id]);
  });

  it('marks a DEEP mutation of an attribute value, which no write-site hook could see', () => {
    const { game, roomB } = worldWithPartitions('attr-deep');
    const b0 = () => opened(game, roomB.id).first(Token, 'b0') as Token;

    b0().tags = [];
    game.takeTouchedPartitions();
    b0().tags!.push('cursed');

    expect([...game.takeTouchedPartitions()]).toEqual([roomB.id]);
  });

  it('marks the partition an element was CREATED in', () => {
    const { game, roomC } = worldWithPartitions('attr-create');

    opened(game, roomC.id).create(Token, 'c1', { label: 'c1' });

    expect([...game.takeTouchedPartitions()]).toEqual([roomC.id]);
  });

  it('the written value SURVIVES an eviction-and-reload cycle when the dirty set drives the checkpoint', () => {
    const { game, roomA, roomB, roomC, b0, a0 } = worldWithPartitions('attr-survive');
    const rooms = new Map([
      [roomA.id, roomA],
      [roomB.id, roomB],
      [roomC.id, roomC],
    ]);
    const store = new Map<number, ElementJSON>();
    for (const [id, room] of rooms) store.set(id, roundTripJson(room.toJSON() as ElementJSON));
    game.takeTouchedPartitions();

    (b0.game.getElementById(a0.id)! as Token).label = 'smuggled';

    for (const id of game.takeTouchedPartitions()) {
      store.set(id, roundTripJson(rooms.get(id)!.toJSON() as ElementJSON));
    }

    for (const id of rooms.keys()) game.evictSubtree(id);
    const restoredA = game.adoptSubtree(store.get(roomA.id)!);

    const restoredA0 = restoredA.all(Token).find((t) => t.name === 'a0')!;
    expect(restoredA0.label).toBe('smuggled');
  });

  it('taking re-baselines: an already-checkpointed write is not re-reported', () => {
    const { game, roomA } = worldWithPartitions('attr-rebaseline');
    const a0 = () => opened(game, roomA.id).first(Token, 'a0') as Token;

    a0().label = 'once';
    expect(game.takeTouchedPartitions().size).toBe(1);
    expect(game.takeTouchedPartitions().size).toBe(0);

    a0().label = 'twice';
    expect(game.takeTouchedPartitions().size).toBe(1);
  });

  it('keeps an attribute-dirty mark through eviction, like a move-touch', () => {
    const { game, roomA } = worldWithPartitions('attr-evict-keep');

    (opened(game, roomA.id).first(Token, 'a0') as Token).label = 'dirtied';
    game.evictSubtree(roomA.id);

    // Dirtied while resident; dropping the mark on eviction would lose a checkpoint.
    expect([...game.takeTouchedPartitions()]).toEqual([roomA.id]);
  });

  it('reading attributes marks nothing', () => {
    const { game, b0, a0 } = worldWithPartitions('attr-read-only');

    void (b0.game.getElementById(a0.id)! as Token).label;
    void a0.link;

    expect(game.takeTouchedPartitions().size).toBe(0);
  });
});

describe('the dirty-set pass costs one serialization per partition, and no tree walk', () => {
  class CountedRoom extends Space<WorldGame> {
    static serializations = 0;
    override toJSON(): ElementJSON {
      CountedRoom.serializations += 1;
      return super.toJSON();
    }
  }

  class CountingGame extends WorldGame {
    lookups = 0;
    override getElementById(id: number): GameElement | undefined {
      this.lookups += 1;
      return super.getElementById(id);
    }
  }

  function countedWorld(seed: string) {
    const game = new CountingGame({ playerCount: 2, seed, worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    const rooms = ['one', 'two', 'three'].map((name) => {
      const room = game.create(CountedRoom, name);
      room.create(Token, `${name}-t`, { label: name });
      return room;
    });
    for (const room of rooms) game.definePartition(room.id);
    game.takeTouchedPartitions();
    CountedRoom.serializations = 0;
    game.lookups = 0;
    return { game, rooms };
  }

  it('serializes each partition it compares exactly ONCE per take', () => {
    const { game, rooms } = countedWorld('one-pass');

    for (const room of rooms) game.reachPartition(room.id);
    game.takeTouchedPartitions();

    expect(CountedRoom.serializations).toBe(3);
  });

  it('serializes nothing at all for a take that reached nothing (#295)', () => {
    const { game } = countedWorld('no-reach');

    game.takeTouchedPartitions();

    expect(CountedRoom.serializations).toBe(0);
  });

  it('finds every root without searching the tree', () => {
    const { game } = countedWorld('no-tree-walk');

    game.takeTouchedPartitions();

    expect(game.lookups).toBe(0);
  });

  it('hands the platform its rollback copy out of the baseline it already holds', () => {
    const { game, rooms } = countedWorld('baseline-reuse');
    const room = rooms[0]!;
    const before = JSON.stringify(room.toJSON());
    CountedRoom.serializations = 0;

    const baseline = game.partitionBaseline(room.id);

    expect(baseline).toBe(before);
    expect(CountedRoom.serializations).toBe(0);
  });

  it('moves the baseline forward with the take, so a rollback restores to the last command', () => {
    const { game, rooms } = countedWorld('baseline-moves');
    const room = rooms[0]!;
    const token = room.first(Token)!;

    token.label = 'first command';
    game.takeTouchedPartitions();
    token.label = 'second command';

    const baseline = JSON.parse(game.partitionBaseline(room.id)!) as ElementJSON;
    expect(baseline.children![0]!.attributes.label).toBe('first command');
  });

  it('answers for a root it does not hold with undefined, not with stale bytes', () => {
    const { game, rooms } = countedWorld('baseline-evicted');
    const room = rooms[0]!;

    game.evictSubtree(room.id);

    expect(game.partitionBaseline(room.id)).toBeUndefined();
  });

  it('partitionRoot returns the declared root without a search', () => {
    const { game, rooms } = countedWorld('root-lookup');

    const root = game.partitionRoot(rooms[1]!.id);

    expect(root).toBe(rooms[1]);
    expect(game.lookups).toBe(0);
    expect(game.partitionRoot(4242)).toBeUndefined();
  });
});

describe('world mode is declared at construction', () => {
  it('is on before a subclass constructor body runs', () => {
    class EarlyWorld extends Game<EarlyWorld, Player> {
      readonly builtInWorldMode: boolean;
      constructor(options: GameOptions) {
        super(options);
        this.builtInWorldMode = this.worldMode;
      }
    }

    const game = new EarlyWorld({ playerCount: 2, seed: 'early', worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    expect(game.builtInWorldMode).toBe(true);
  });

  it('is OFF by default, so every published board game feels none of it', () => {
    const game = new WorldGame({ playerCount: 2, seed: 'snapshot' });
    expect(game.worldMode).toBe(false);
  });

  it('SEATS A WORLD PAST THE PALETTE, cycling colours instead of refusing', () => {
    const game = new WorldGame({ playerCount: 40, seed: 'crowd', worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });

    expect(game.players).toHaveLength(40);
    expect(game.players[0]!.color).toBe(DEFAULT_COLOR_PALETTE[0]);
    expect(game.players[16]!.color).toBe(DEFAULT_COLOR_PALETTE[0]);
    expect(game.players[16]!.colorLabel).toBe(game.players[0]!.colorLabel);
  });

  it('still REFUSES to overrun the palette in snapshot mode', () => {
    expect(() => new WorldGame({ playerCount: 40, seed: 'table' })).toThrow(
      /the default palette covers/,
    );
  });

  it("a world's own colours are still honoured, and still cycle", () => {
    const game = new WorldGame({
      playerCount: 8,
      seed: 'teams',
      worldMode: true,
      elementIdKey: TEST_WORLD_ELEMENT_ID_KEY,
      colors: ['#111111', '#222222'],
    });

    expect(game.players.map((p) => p.color)).toEqual([
      '#111111', '#222222', '#111111', '#222222',
      '#111111', '#222222', '#111111', '#222222',
    ]);
  });
});

describe('the dirty-set comparison is scoped to what the command reached', () => {
  function countSerializations(roots: readonly GameElement[]) {
    const counts = new Map<number, number>();
    for (const root of roots) {
      counts.set(root.id, 0);
      const original = root.toJSON.bind(root);
      // Non-enumerable, or GameElement.toJSON's Object.keys walk would serialize the spy.
      Object.defineProperty(root, 'toJSON', {
        configurable: true,
        enumerable: false,
        value: () => {
          counts.set(root.id, counts.get(root.id)! + 1);
          return original();
        },
      });
    }
    return counts;
  }

  it('serializes the partition the command reached, and not the ones it did not', () => {
    const { game, roomA, roomB, roomC } = worldWithPartitions('scope-reached');
    const counts = countSerializations([roomA, roomB, roomC]);

    (opened(game, roomB.id).first(Token, 'b0') as Token).label = 'rewritten';

    expect([...game.takeTouchedPartitions()]).toEqual([roomB.id]);
    expect(counts.get(roomB.id)).toBe(1);
    expect(counts.get(roomA.id)).toBe(0);
    expect(counts.get(roomC.id)).toBe(0);
  });

  it('leaves an untouched partition its baseline, so the NEXT reach still compares against it', () => {
    const { game, roomA, roomB, a0 } = worldWithPartitions('scope-baseline-kept');

    opened(game, roomB.id);
    game.takeTouchedPartitions();

    // Skipping a partition must not re-baseline it, or a change made while unreached is lost.
    a0.label = 'changed while unreached';
    opened(game, roomA.id);

    expect([...game.takeTouchedPartitions()]).toEqual([roomA.id]);
  });

  it('follows an element reference into a partition the command never asked for', () => {
    const { game, roomA, roomB, a0, b0 } = worldWithPartitions('scope-reference');
    a0.link = b0;
    opened(game, roomA.id);
    game.takeTouchedPartitions();

    const counts = countSerializations([roomA, roomB]);
    (opened(game, roomA.id).first(Token, 'a0') as Token).link!.label = 'reached by reference';

    expect([...game.takeTouchedPartitions()].sort()).toEqual([roomB.id]);
    expect(counts.get(roomB.id)).toBe(1);
  });

  it('follows a reference the GAME ROOT holds, which no partition serialization carries', () => {
    const { game, roomC } = worldWithPartitions('scope-core-reference');
    (game as unknown as { hearth?: GameElement }).hearth = roomC;
    opened(game, roomC.id);
    game.takeTouchedPartitions();

    const counts = countSerializations([roomC]);
    ((game as unknown as { hearth: Space }).hearth.first(Token, 'c0') as Token).label = 'via core';

    expect([...game.takeTouchedPartitions()]).toEqual([roomC.id]);
    expect(counts.get(roomC.id)).toBe(1);
  });

  it('marks every door an element hands out, not only the platform door', () => {
    const { game, roomA, roomB, roomC, a0 } = worldWithPartitions('scope-doors');

    const counts = countSerializations([roomA, roomB, roomC]);
    void game.children;
    a0.label = 'through the children door';

    expect([...game.takeTouchedPartitions()]).toEqual([roomA.id]);
    expect(counts.get(roomA.id)).toBe(1);
    expect(counts.get(roomB.id)).toBe(1);
    expect(counts.get(roomC.id)).toBe(1);
  });

  it('marks nothing for a read the platform declared cannot write', () => {
    const { game, roomA, roomB, roomC } = worldWithPartitions('scope-reading-only');
    const counts = countSerializations([roomA, roomB, roomC]);

    const seen = game.readingOnly(() => game.children.map((child) => child.name));

    expect(seen).toContain('roomA');
    game.takeTouchedPartitions();
    expect(counts.get(roomA.id)).toBe(0);
    expect(counts.get(roomB.id)).toBe(0);
    expect(counts.get(roomC.id)).toBe(0);
  });

  it('puts the reach window back when the read throws', () => {
    const { game, roomA, a0 } = worldWithPartitions('scope-reading-only-throws');

    expect(() =>
      game.readingOnly(() => {
        throw new Error('a declaration may refuse');
      }),
    ).toThrow('a declaration may refuse');

    (opened(game, roomA.id).first(Token, 'a0') as Token).label = 'after the refusal';
    void a0;
    expect([...game.takeTouchedPartitions()]).toEqual([roomA.id]);
  });

  it('a move still marks both endpoints without either being reached', () => {
    const { game, roomA, roomC, a0 } = worldWithPartitions('scope-move');

    a0.putInto(roomC);

    expect([...game.takeTouchedPartitions()].sort((x, y) => x - y)).toEqual(
      [roomA.id, roomC.id].sort((x, y) => x - y),
    );
  });
});

describe('a world separates construction ids from stored ones', () => {
  it('mints everything after the reservation above every construction id', () => {
    const game = new WorldGame({ playerCount: 2, seed: 'floor', worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    const beforeFloor = game.create(Room, 'built-in-the-constructor');
    game.reserveConstructionIdSpace();
    const afterFloor = game.create(Room, 'built-by-genesis');

    // Compared as counter values: an id is the keyed cipher of one (#482).
    const cursorOf = (id: number) => worldElementIds(TEST_WORLD_ELEMENT_ID_KEY).cursorOf(id);
    expect(cursorOf(beforeFloor.id)).toBeLessThan(cursorOf(afterFloor.id));
    expect(cursorOf(afterFloor.id)).toBeGreaterThanOrEqual(1_000_000);
  });

  it('puts the same partition at the same id however many seats the world has', () => {
    const ids = [2, 40, 500].map((playerCount) => {
      const game = new WorldGame({ playerCount, seed: 'floor', worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
      game.reserveConstructionIdSpace();
      return game.create(Room, 'sector').id;
    });
    expect(new Set(ids).size).toBe(1);
  });

  it('refuses a second reservation, which would drop the counter onto minted ids', () => {
    const game = new WorldGame({ playerCount: 2, seed: 'floor', worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    game.reserveConstructionIdSpace();
    game.create(Room, 'sector');
    expect(() => game.reserveConstructionIdSpace()).toThrow(/already been reserved/);
  });

  it('refuses a snapshot-mode game, which has no partitions to separate from', () => {
    const table = new WorldGame({ playerCount: 2, seed: 'floor' });
    expect(() => table.reserveConstructionIdSpace()).toThrow(/world mode/i);
  });
});
