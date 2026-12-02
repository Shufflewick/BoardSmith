import { describe, expect, it, vi } from "vitest";
import { Game, Piece, Player, Space } from "../engine/index.js";
import type { GameElement } from "../engine/index.js";
import { PlayerFacingError } from "../engine/errors.js";
import { rulesErrorSentence } from "../engine/action/rules-error.js";
import type { ActionDefinition, ElementJSON, ExecuteResult, GameOptions } from "../engine/index.js";
import { assertWorldEngineConformance } from "./engine-conformance.test-helper.js";
import { BoardSmithWorldEngine } from "./engine.js";
import { viewOne } from "./view-one.test-helper.js";
import { seatView } from "../engine/element/seat-placeholders.js";
import { worldAction, worldClockAction } from "./action.js";
import type { WorldFacilities } from "./action.js";
import type { StoredPartition, WorldPartitionSource } from "./contract.js";
import { worldBudgets } from "./budgets.js";
import { WorldRefusal } from "./refusals.js";
import { readOnlyScope } from "./readonly.js";
import {
  Holding,
  VillageFixture,
  applyThroughWalk,
  holdingPartition,
  newVillageEngine,
} from "./village.test-helper.js";
import { TEST_WORLD_ELEMENT_ID_KEY } from "../engine/element/world-element-id-key.test-helper.js";

// Lets a test run as a deployed isolate does, where no dev detail travels (#1045).
const devThrow = vi.hoisted(() => ({ enabled: true }));
vi.mock("../utils/dev.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../utils/dev.js")>();
  return { ...actual, isDevThrowEnabled: () => devThrow.enabled };
});

const arrival = (now: number) => ({ kind: "arrival", now }) as const;


class Token extends Piece<WorldFixtureGame> {}

class Room extends Space<WorldFixtureGame> {
  visits = 0;

  // A count, not a clock: a millisecond assertion on a shared machine is noise.
  static serializations = 0;

  override toJSON(): ElementJSON {
    Room.serializations += 1;
    return super.toJSON();
  }
}

class WorldFixtureGame extends Game<WorldFixtureGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    // Registered in the class constructor: world mode has no handler re-bind pass on adoption.
    this.registerElements([Room, Token]);
  }

  room(name: string): Room {
    const found = this.first(Room, name);
    if (!found) throw new Error(`the fixture needs ${name} resident`);
    return found;
  }
}

const STAMP = {
  now: 1_700_000_000_000,
  allowance: { unkeyed: 0, keys: [], worldPending: 0 },
  presence: [],
  activity: { seat: 1, at: null, since: 1_700_000_000_000 },
  declaredActivity: [],
  declaredNotices: [],
};

const EVENT_STAMP = {
  allowance: { unkeyed: 0, keys: [], worldPending: 0 },
  presence: [],
  activity: null,
  declaredActivity: [],
  declaredNotices: [],
};

const ROOM_ONE = "room:1";
const ROOM_TWO = "room:2";

function throughStorage(json: ElementJSON): ElementJSON {
  return JSON.parse(JSON.stringify(json)) as ElementJSON;
}

function genesis(): Map<string, StoredPartition> {
  const game = newWorldGame();
  const roomOne = game.create(Room, "room-one");
  roomOne.create(Token, "token-one");
  const roomTwo = game.create(Room, "room-two");
  roomTwo.create(Token, "token-two");

  return new Map<string, StoredPartition>([
    [ROOM_ONE, { parentId: game.id, json: throughStorage(roomOne.toJSON()) }],
    [ROOM_TWO, { parentId: game.id, json: throughStorage(roomTwo.toJSON()) }],
  ]);
}

function newWorldGame(): WorldFixtureGame {
  const game = new WorldFixtureGame({ playerCount: 4, seed: "world-fixture", worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
  return game;
}

class CountingStore implements WorldPartitionSource {
  readonly reads: string[] = [];
  constructor(private readonly stored: Map<string, StoredPartition>) {}
  async read(name: string): Promise<StoredPartition | undefined> {
    this.reads.push(name);
    return this.stored.get(name);
  }
  forget(): void {}
}

const leave = worldAction<WorldFixtureGame>("leave")
  .needs(() => [])
  .execute(() => {});

const touch = worldAction<WorldFixtureGame>("touch")
  .needs(() => [ROOM_ONE])
  .execute((_args, ctx) => {
    const room = ctx.game.room("room-one");
    room.visits += 1;
    ctx.world.emit(ROOM_ONE, { by: ctx.player.seat, visits: room.visits });
  });

const touchAll = worldAction<WorldFixtureGame>("touchAll")
  .needs(() => [ROOM_ONE, ROOM_TWO])
  .execute((_args, ctx) => {
    for (const [name, element] of [
      [ROOM_ONE, "room-one"],
      [ROOM_TWO, "room-two"],
    ] as const) {
      const room = ctx.game.room(element);
      room.visits += 1;
      ctx.world.emit(name, { by: ctx.player.seat, visits: room.visits });
    }
  });

const visit = worldAction<WorldFixtureGame>("visit")
  .prompt("Look in on a room")
  .chooseElement("room", {
    needs: () => [ROOM_ONE, ROOM_TWO],
    elements: ({ game }) => [game.room("room-one"), game.room("room-two")],
  })
  .execute(({ room }, ctx) => {
    room.visits += 1;
    ctx.world.emit(ROOM_ONE, { visited: room.name });
  });

const finish = worldAction<WorldFixtureGame>("finish")
  .needs(() => [ROOM_ONE])
  .execute((_args, ctx) => {
    ctx.world.complete();
    ctx.world.emit(ROOM_ONE, { over: true });
  });

const stamp = worldAction<WorldFixtureGame>("stamp")
  .needs(() => [])
  .enterNumber("now")
  .execute((args, ctx) => {
    ctx.world.emit("world", { now: ctx.world.now, claimed: args.now });
  });

const who = worldAction<WorldFixtureGame>("who")
  .needs(() => [])
  .execute((_args, ctx) => {
    ctx.world.emit("world", { online: [...ctx.world.presence].sort((a, b) => a - b) });
  });

const tearRoom = worldAction<WorldFixtureGame>("tearRoom")
  .needs(() => [ROOM_ONE])
  .execute((_args, ctx) => {
    ctx.game.room("room-one").visits += 100;
    throw new Error("this handler fails halfway, deliberately");
  });

const tearAcross = worldAction<WorldFixtureGame>("tearAcross")
  .needs(() => [ROOM_ONE])
  .execute((_args, ctx) => {
    const room = ctx.game.room("room-one");
    const token = room.first(Token);
    if (!token) throw new Error("tearAcross needs a token in room-one");
    token.putInto(ctx.game.room("room-two"));
    throw new Error("this handler fails after moving something, deliberately");
  });

const tearRemove = worldAction<WorldFixtureGame>("tearRemove")
  .needs(() => [ROOM_ONE])
  .execute((_args, ctx) => {
    const token = ctx.game.room("room-one").first(Token);
    if (!token) throw new Error("tearRemove needs a token in room-one");
    token.remove();
    throw new Error("this handler fails after removing something, deliberately");
  });

const tearBetween = worldAction<WorldFixtureGame>("tearBetween")
  .needs(() => [ROOM_ONE, ROOM_TWO])
  .execute((_args, ctx) => {
    const token = ctx.game.room("room-one").first(Token);
    if (!token) throw new Error("tearBetween needs a token in room-one");
    token.putInto(ctx.game.room("room-two"));
    throw new Error("this handler fails after a declared-to-declared move, deliberately");
  });

const tearOwn = worldAction<WorldFixtureGame>("tearOwn")
  .needs(() => [ROOM_ONE])
  .chooseFrom("aim", {
    needs: () => [ROOM_ONE],
    choices: ["room-one"],
  })
  .execute((_args, ctx) => {
    ctx.game.room("room-one").visits += 100;
    throw new Error("this handler refuses in the game's own words, deliberately");
  });

const misroute = worldAction<WorldFixtureGame>("misroute")
  .needs(() => [ROOM_ONE])
  .execute((_args, ctx) => {
    ctx.game.room("room-one").visits += 100;
    ctx.world.emit("tavern:9", { typo: true });
  });

const refuseInWords = worldAction<WorldFixtureGame>("refuseInWords")
  .needs(() => [ROOM_ONE])
  .execute(() => {
    throw new PlayerFacingError("The hearth is full: it holds 3 logs and you offered 14.");
  });

const refuseInWordsAfterWriting = worldAction<WorldFixtureGame>("refuseInWordsAfterWriting")
  .needs(() => [ROOM_ONE])
  .execute((_args, ctx) => {
    ctx.game.room("room-one").visits += 100;
    throw new PlayerFacingError("The hearth is full: it holds 3 logs and you offered 14.");
  });

const refuseUnreadably = worldAction<WorldFixtureGame>("refuseUnreadably")
  .needs(() => [ROOM_ONE])
  .execute(() => {
    throw new Error("The hearth is full: it holds 3 logs and you offered 14.");
  });

const refuseInCrashWords = worldAction<WorldFixtureGame>("refuseInCrashWords")
  .needs(() => [ROOM_ONE])
  .execute(() => {
    throw new PlayerFacingError(rulesErrorSentence("refuseInCrashWords"));
  });

const returnCrashWords = worldAction<WorldFixtureGame>("returnCrashWords")
  .needs(() => [ROOM_ONE])
  .execute(() => ({ success: false, error: rulesErrorSentence("returnCrashWords") }));

const strand = worldAction<WorldFixtureGame>("strand")
  .needs(() => [ROOM_ONE])
  .execute((_args, ctx) => {
    const room = ctx.game.room("room-one");
    const rogue = ctx.game.create(Room, "rogue-room");
    ctx.game.definePartition(rogue.id);
    const token = room.first(Token);
    if (!token) throw new Error("strand needs a token in room-one");
    token.putInto(rogue);
  });

const reachAndWrite = worldAction<WorldFixtureGame>("reachAndWrite")
  .needs(() => [ROOM_ONE])
  .execute((_args, ctx) => {
    ctx.world.partition(ROOM_ONE);
    const other = ctx.game.room("room-two");
    other.visits += 7;
    ctx.world.emit(ROOM_ONE, { wrote: other.visits });
  });

const throwToken = worldAction<WorldFixtureGame>("throwToken")
  .needs(() => [ROOM_ONE])
  .execute((_args, ctx) => {
    const room = ctx.game.room("room-one");
    const token = room.first(Token);
    if (!token) throw new Error("throwToken needs a token in room-one");
    token.putInto(ctx.game.room("room-two"));
    ctx.world.emit(ROOM_ONE, { thrown: token.name });
  });

const tick = worldClockAction<WorldFixtureGame>("tick")
  .needs(() => [])
  .execute((_args, ctx) => {
    ctx.world.emit("world", {
      at: ctx.world.timing?.due,
      folded: ctx.world.timing?.missedCount,
    });
  });

const decay = worldClockAction<WorldFixtureGame>("decay")
  .needs(() => [ROOM_ONE])
  .execute((_args, ctx) => {
    const room = ctx.world.partition(ROOM_ONE) as Room;
    room.visits += 1 + (ctx.world.timing?.missedCount ?? 0);
    ctx.world.emit(ROOM_ONE, { at: ctx.world.timing?.due, visits: room.visits });
  });

const clockStamp = worldClockAction<WorldFixtureGame>("clockStamp")
  .needs(() => [])
  .execute((_args, ctx) => {
    ctx.world.emit("world", { now: ctx.world.now });
  });

const clockWho = worldClockAction<WorldFixtureGame>("clockWho")
  .needs(() => [])
  .execute((_args, ctx) => {
    ctx.world.emit("world", { online: [...ctx.world.presence].sort((a, b) => a - b) });
  });

const clockTear = worldClockAction<WorldFixtureGame>("clockTear")
  .needs(() => [ROOM_ONE])
  .execute((_args, ctx) => {
    (ctx.world.partition(ROOM_ONE) as Room).visits += 100;
    throw new Error("this handler fails halfway, deliberately");
  });

const clockRefuseInWords = worldClockAction<WorldFixtureGame>("clockRefuseInWords")
  .needs(() => [])
  .execute(() => {
    throw new PlayerFacingError("The hearth is full: it holds 3 logs and you offered 14.");
  });

const clockSmuggleCrash = worldClockAction<WorldFixtureGame>("clockSmuggleCrash")
  .needs(() => [])
  .execute(() => ({ success: false, error: "The hearth is cold.", rulesError: true }) as unknown as ExecuteResult);

const clockRefuseInMessage = worldClockAction<WorldFixtureGame>("clockRefuseInMessage")
  .needs(() => [])
  .execute(() => ({ success: false, message: "The hearth is cold." }));

const clockReadsStepClock = worldClockAction<WorldFixtureGame>("clockReadsStepClock")
  .needs(() => [])
  .execute((_args, ctx) => {
    ctx.game.stepOpenMs();
  });

const ACTIONS: readonly ActionDefinition[] = [
  touch,
  touchAll,
  visit,
  finish,
  stamp,
  who,
  tearRoom,
  tearAcross,
  tearRemove,
  tearBetween,
  tearOwn,
  misroute,
  strand,
  reachAndWrite,
  throwToken,
  tick,
  decay,
  clockStamp,
  clockWho,
  clockTear,
  // The refusal-naming assertion quotes this list in order, so append here rather than insert.
  refuseInWords,
  refuseInWordsAfterWriting,
  refuseUnreadably,
  refuseInCrashWords,
  returnCrashWords,
  clockRefuseInWords,
  clockSmuggleCrash,
  clockRefuseInMessage,
  clockReadsStepClock,
  leave,
];

function newEngine(store: WorldPartitionSource = new CountingStore(genesis())) {
  return new BoardSmithWorldEngine({
    game: newWorldGame(),
    seats: new Map([
      ["player-a", 1],
      ["player-b", 2],
    ]),
    store,
    actions: ACTIONS,
    vacate: "leave",
    view: () => [ROOM_ONE, ROOM_TWO],
  });
}

function genesisEngine(): BoardSmithWorldEngine {
  const game = newWorldGame();
  const roomOne = game.create(Room, "room-one");
  roomOne.create(Token, "token-one");
  const roomTwo = game.create(Room, "room-two");
  roomTwo.create(Token, "token-two");

  const engine = new BoardSmithWorldEngine({
    game,
    seats: new Map([
      ["player-a", 1],
      ["player-b", 2],
    ]),
    store: new CountingStore(new Map()),
    actions: ACTIONS,
    vacate: "leave",
    view: () => [ROOM_ONE, ROOM_TWO],
  });
  engine.registerResident(ROOM_ONE, roomOne);
  engine.registerResident(ROOM_TWO, roomTwo);
  return engine;
}

describe("WorldEngine conformance — BoardSmith world mode", () => {
  assertWorldEngineConformance(() => newEngine());
});

describe("BoardSmithWorldEngine — the properties the suite cannot see", () => {
  it("refuses a game that is still in snapshot mode", () => {
    const game = new WorldFixtureGame({ playerCount: 2, seed: "snapshot" });

    expect(() =>
      new BoardSmithWorldEngine({
        game,
        seats: new Map([["player-a", 1]]),
        store: new CountingStore(genesis()),
        actions: ACTIONS,
        view: () => [],
      }),
    ).toThrow(/needs a game in world mode/);
  });

  it("serializes the partition it reached, and not the resident partitions it did not", async () => {
    const engine = newEngine();
    await engine.applyCommand("player-a", { name: "touchAll", args: {} }, STAMP);

    Room.serializations = 0;
    await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);

    expect(Room.serializations).toBe(1);
  });

  it("serializes every partition a command DID reach, so the cost follows the command", async () => {
    const engine = newEngine();
    await engine.applyCommand("player-a", { name: "touchAll", args: {} }, STAMP);

    Room.serializations = 0;
    await engine.applyCommand("player-a", { name: "touchAll", args: {} }, STAMP);

    expect(Room.serializations).toBe(2);
  });

  it("does not let the READ path enlarge the next command's comparison", async () => {
    const engine = newEngine();
    await engine.applyCommand("player-a", { name: "touchAll", args: {} }, STAMP);
    await viewOne(engine, "player-a");
    await viewOne(engine, "player-b");

    Room.serializations = 0;
    await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);

    expect(Room.serializations).toBe(1);
  });

  it("reports an UNDECLARED attribute write reached by a query, and pays only for it", async () => {
    const engine = newEngine();
    await engine.applyCommand("player-a", { name: "touchAll", args: {} }, STAMP);

    Room.serializations = 0;
    const result = await engine.applyCommand(
      "player-a",
      { name: "reachAndWrite", args: {} },
      STAMP,
    );

    expect([...result.dirty].sort()).toEqual([ROOM_ONE, ROOM_TWO]);
    expect(Room.serializations).toBe(2);
  });

  it("rolls an undeclared attribute write back when the command is refused", async () => {
    const engine = newEngine();
    await engine.applyCommand("player-a", { name: "touchAll", args: {} }, STAMP);
    await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);
    const before = await engine.serializePartitions([ROOM_TWO]);

    await expect(
      engine.applyCommand("player-a", { name: "tearAcross", args: {} }, STAMP),
    ).rejects.toThrow(/deliberately/);

    expect(await engine.serializePartitions([ROOM_TWO])).toEqual(before);
  });

  it("a command that does not complete reports NO ending", async () => {
    const engine = newEngine();
    const result = await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);
    expect(result.ending).toBeUndefined();
  });

  it("a command that calls complete() reports the ONE ending a game may declare", async () => {
    const engine = newEngine();
    const result = await engine.applyCommand("player-a", { name: "finish", args: {} }, STAMP);
    expect(result.ending).toBe("completed");
  });

  it("an ending does not leak into the NEXT command", async () => {
    const engine = newEngine();
    await engine.applyCommand("player-a", { name: "finish", args: {} }, STAMP);
    const after = await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);
    expect(after.ending).toBeUndefined();
  });

  it("reports which partitions are resident, and when each was last NAMED", async () => {
    const engine = newEngine();
    await engine.applyCommand("player-a", { name: "touchAll", args: {} }, STAMP);
    await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);

    const residency = engine.residency();
    expect(residency.map((p) => p.name).sort()).toEqual([ROOM_ONE, ROOM_TWO]);

    const one = residency.find((p) => p.name === ROOM_ONE)!;
    const two = residency.find((p) => p.name === ROOM_TWO)!;
    expect(one.lastUsed).toBeGreaterThan(two.lastUsed);
  });

  it("evicts a partition, and the next command that names it adopts it again", async () => {
    const store = new CountingStore(genesis());
    const engine = newEngine(store);

    await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);
    expect(store.reads).toEqual([ROOM_ONE]);

    engine.evict([ROOM_ONE]);
    expect(engine.residency().map((p) => p.name)).toEqual([]);

    const result = await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);
    expect(store.reads).toEqual([ROOM_ONE, ROOM_ONE]);
    expect(result.dirty).toEqual([ROOM_ONE]);
  });

  it("evicting a partition it does not hold is a no-op, not a throw", async () => {
    const engine = newEngine();
    expect(() => engine.evict(["room:404"])).not.toThrow();
  });

  it("adopts a partition on first use and NOT again -- residency is the point", async () => {
    const store = new CountingStore(genesis());
    const engine = newEngine(store);

    await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);
    await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);
    await engine.applyCommand("player-b", { name: "touch", args: {} }, STAMP);

    expect(store.reads).toEqual([ROOM_ONE]);
  });

  it("never loads a partition no command named", async () => {
    const store = new CountingStore(genesis());
    const engine = newEngine(store);

    await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);

    expect(store.reads).toEqual([ROOM_ONE]);
    await expect(engine.serializePartitions([ROOM_TWO])).rejects.toThrow(
      /not resident/,
    );
  });

  it("reports the DESTINATION of a cross-partition move the command never named", async () => {
    const engine = newEngine();
    await engine.applyCommand("player-a", { name: "touchAll", args: {} }, STAMP);

    const thrown = await engine.applyCommand("player-a", {
      name: "throwToken",
      args: {},
    }, STAMP,);

    expect([...thrown.dirty].sort()).toEqual([ROOM_ONE, ROOM_TWO]);
  });

  it("a dirty set describes ONE command, not every command since the checkpoint", async () => {
    const engine = newEngine();
    await engine.applyCommand("player-a", { name: "touchAll", args: {} }, STAMP);
    await engine.applyCommand("player-a", { name: "throwToken", args: {} }, STAMP);

    const after = await engine.applyCommand("player-a", {
      name: "touch",
      args: {},
    }, STAMP,);

    expect(after.dirty).toEqual([ROOM_ONE]);
  });

  it("serializes a partition at a SIZE that does not grow with the action count", async () => {
    const engine = newEngine();
    await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);
    const early = (await engine.serializePartitions([ROOM_ONE]))[ROOM_ONE]!;

    for (let i = 0; i < 50; i++) {
      await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);
    }
    const late = (await engine.serializePartitions([ROOM_ONE]))[ROOM_ONE]!;

    expect(late.length).toBeLessThanOrEqual(early.length + 1);
  });

  it("runs a scheduled event through the SAME residency and dirty machinery", async () => {
    const store = new CountingStore(genesis());
    const engine = newEngine(store);

    const drained = await engine.onEvent(
      { name: "decay", args: {} },
      { due: 5_000, missedCount: 68 },
      EVENT_STAMP,
    );

    expect(drained.dirty).toEqual([ROOM_ONE]);
    expect(store.reads).toEqual([ROOM_ONE]);
    expect(JSON.parse((await engine.serializePartitions([ROOM_ONE]))[ROOM_ONE]!))
      .toMatchObject({ attributes: { visits: 69 } });
  });

  it("refuses an action the world does not answer to, naming what it does", async () => {
    const engine = newEngine();

    await expect(
      engine.applyCommand("player-a", { name: "unbolt", args: {} }, STAMP),
    ).rejects.toThrow(
      /touch, touchAll, visit, finish, stamp, who, tearRoom, tearAcross, tearRemove, tearBetween, tearOwn, misroute, strand, reachAndWrite, throwToken, tick, decay, clockStamp, clockWho, clockTear/,
    );
  });

  it("refuses a player it does not seat", async () => {
    const engine = newEngine();

    await expect(viewOne(engine, "player-z")).rejects.toThrow(
      /not in this world/,
    );
  });

  it("reports a write reached through ctx.game rather than losing it (#152, #295)", async () => {
    const engine = newEngine();
    await engine.applyCommand("player-a", { name: "touchAll", args: {} }, STAMP);

    const result = await engine.applyCommand(
      "player-a",
      { name: "reachAndWrite", args: {} },
      STAMP,
    );

    expect([...result.dirty].sort()).toEqual([ROOM_ONE, ROOM_TWO]);
    const written = await engine.serializePartitions([ROOM_TWO]);
    expect(
      (JSON.parse(written[ROOM_TWO]!) as { attributes: { visits: number } }).attributes.visits,
    ).toBe(8);
  });

  it("refuses a partition the action did not declare", async () => {
    const sneak = worldAction<WorldFixtureGame>("sneak")
      .needs(() => [ROOM_ONE])
      .execute((_args, ctx) => {
        ctx.world.partition(ROOM_TWO);
      });
    const engine = new BoardSmithWorldEngine({
      game: newWorldGame(),
      seats: new Map([["player-a", 1]]),
      store: new CountingStore(genesis()),
      actions: [...ACTIONS, sneak],
      view: () => [],
    });

    await expect(
      engine.applyCommand("player-a", { name: "sneak", args: {} }, STAMP),
    ).rejects.toThrow(/did not declare/);
  });
});

const gossip = worldAction<WorldFixtureGame>("gossip")
  .needs(() => [ROOM_ONE])
  .execute((_args, ctx) => {
    ctx.game.message("gossip travels");
    ctx.world.emit(ROOM_ONE, {});
  });

describe("#163 — a world has no message-log surface", () => {
  function gossipWorld() {
    const game = newWorldGame();
    const engine = new BoardSmithWorldEngine({
      game,
      seats: new Map([["player-a", 1]]),
      store: new CountingStore(genesis()),
      actions: [gossip],
      view: () => [ROOM_ONE],
    });
    return { game, engine };
  }

  it("a view ships state and phase -- and NO messages", async () => {
    const { engine } = gossipWorld();
    await engine.applyCommand("player-a", { name: "gossip", args: {} }, STAMP);

    const view = (await viewOne(engine, "player-a")) as Record<string, unknown>;
    expect(Object.keys(view).sort()).toEqual(["phase", "state"]);
  });

  it("the resident log is bounded by ONE command, not by the world's age", async () => {
    const { game, engine } = gossipWorld();
    for (let i = 0; i < 50; i++) {
      await engine.applyCommand("player-a", { name: "gossip", args: {} }, STAMP);
    }

    expect(game.messages.length).toBeLessThanOrEqual(1);
  });
});

function visitsIn(written: Record<string, string>): number {
  return (JSON.parse(written[ROOM_ONE]!) as { attributes: { visits: number } })
    .attributes.visits;
}

async function refusesTheDeclarationsWrite(engine: BoardSmithWorldEngine): Promise<void> {
  await expect(
    engine.applyCommand("player-a", { name: "readByName", args: {} }, STAMP),
  ).rejects.toThrow(/A read-only view of this world tried to write/);
  expect(visitsIn(await engine.serializePartitions([ROOM_ONE]))).toBe(0);
}

describe("#190 — a partition name that is also an Object.prototype key", () => {
  it("writes a partition named __proto__ as an OWN property of the checkpoint", async () => {
    // In a plain Record, written['__proto__'] = bytes hits the inherited setter and drops the partition silently.
    const source = newWorldGame();
    const room = source.create(Room, "proto-room");
    const engine = newEngine(
      new CountingStore(
        new Map<string, StoredPartition>([
          ["__proto__", { parentId: source.id, json: throughStorage(room.toJSON()) }],
        ]),
      ),
    );

    await engine.hydrate(["__proto__"]);
    const written = await engine.serializePartitions(["__proto__"]);

    expect(Object.keys(written)).toEqual(["__proto__"]);
    expect(Object.prototype.hasOwnProperty.call(written, "__proto__")).toBe(true);
    expect(written["__proto__"]).toContain("proto-room");
  });
});

async function engineWithRoomOneResident(
  action: ActionDefinition,
): Promise<BoardSmithWorldEngine> {
  const engine = new BoardSmithWorldEngine({
    game: newWorldGame(),
    seats: new Map([["player-a", 1]]),
    store: new CountingStore(genesis()),
    actions: [touch, action],
    view: () => [],
  });
  await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);
  return engine;
}

describe("#219 — a declaration reads, and cannot write", () => {
  it("REFUSES an action whose needs() writes, and leaves the world alone", async () => {
    // Kept in its own engine: a writing declaration would refuse every offer enumeration the other cases make.
    const writing = worldAction<WorldFixtureGame>("declareAndWrite")
      .needs(({ game }) => {
        const room = game.first(Room, "room-one");
        if (room) room.visits = 500;
        return [ROOM_ONE];
      })
      .execute(() => {});
    const engine = await engineWithRoomOneResident(writing);

    await expect(
      engine.applyCommand("player-a", { name: "declareAndWrite", args: {} }, STAMP),
    ).rejects.toThrow(/A read-only view of this world tried to write/);

    expect(visitsIn(await engine.serializePartitions([ROOM_ONE]))).toBe(1);
  });

  it("REFUSES a bundle's view() that writes, which no snapshot covers at all", async () => {
    const store = new CountingStore(genesis());
    const engine = new BoardSmithWorldEngine({
      game: newWorldGame(),
      seats: new Map([["player-a", 1]]),
      store,
      actions: ACTIONS,
      view: (_seat, world) => {
        const room = world.partition(ROOM_ONE) as Room | undefined;
        if (room) room.visits = 500;
        return [ROOM_ONE];
      },
    });

    // The first look has nothing resident, so it writes nothing; the second reaches a live room.
    await viewOne(engine, "player-a");
    await expect(viewOne(engine, "player-a")).rejects.toThrow(/view\(\)/);

    expect(visitsIn(await engine.serializePartitions([ROOM_ONE]))).toBe(0);
  });
});

describe("#285 — a declaration reads an element's class as that class", () => {
  it("answers constructor as the class, and a finder handed it finds by class", async () => {
    const seen: { same: boolean; name: string; found: boolean }[] = [];
    const byClass = worldAction<WorldFixtureGame>("byClass")
      .needs(({ game }) => {
        const room = game.first(Room, "room-one");
        if (room) {
          seen.push({
            same: room.constructor === Room,
            name: room.constructor.name,
            found: game.first(room.constructor as typeof Room, "room-one") !== undefined,
          });
        }
        return [ROOM_ONE];
      })
      .execute(() => {});
    const engine = await engineWithRoomOneResident(byClass);

    await engine.applyCommand("player-a", { name: "byClass", args: {} }, STAMP);

    expect(seen.length).toBeGreaterThan(0);
    expect(seen).toEqual(seen.map(() => ({ same: true, name: "Room", found: true })));
  });
});

describe("#1438 — each declaration reads through projections of its own", () => {
  it("answers one projection per element inside a declaration, and new ones for the next", async () => {
    const seen: { game: object; same: boolean }[] = [];
    const comparing = worldAction<WorldFixtureGame>("comparing")
      .needs(({ game, player, world }) => {
        seen.push({
          game,
          same: world.partition(ROOM_ONE) === game.first(Room, "room-one") && player === game.players[0],
        });
        return [ROOM_ONE];
      })
      .execute(() => {});
    const engine = await engineWithRoomOneResident(comparing);

    await engine.applyCommand("player-a", { name: "comparing", args: {} }, STAMP);
    await engine.applyCommand("player-a", { name: "comparing", args: {} }, STAMP);

    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen.map(({ same }) => same)).toEqual(seen.map(() => true));
    expect(new Set(seen.map(({ game }) => game)).size).toBe(seen.length);
  });
});

describe("#68 — a refused command leaves the world unchanged", () => {
  it("rolls back a handler that mutated and then threw", async () => {
    const engine = newEngine();

    await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);

    await expect(
      engine.applyCommand("player-a", { name: "tearRoom", args: {} }, STAMP),
    ).rejects.toThrow(/fails halfway/);

    expect(visitsIn(await engine.serializePartitions([ROOM_ONE]))).toBe(1);
    expect(await engine.serializePartitions([ROOM_ONE])).toMatchObject({
      [ROOM_ONE]: expect.stringContaining("token-one"),
    });
  });

  it("rolls back a SCHEDULED event the same way", async () => {
    const engine = newEngine();
    await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);

    await expect(
      engine.onEvent({ name: "clockTear", args: {} }, { due: 1_000, missedCount: 0 }, EVENT_STAMP),
    ).rejects.toThrow(/fails halfway/);

    expect(visitsIn(await engine.serializePartitions([ROOM_ONE]))).toBe(1);
  });

  it("recovers the token a failing handler threw into a room it never declared", async () => {
    const engine = newEngine();
    await engine.applyCommand("player-a", { name: "touchAll", args: {} }, STAMP);

    await expect(
      engine.applyCommand("player-a", { name: "tearAcross", args: {} }, STAMP),
    ).rejects.toThrow(/after moving something/);

    const written = await engine.serializePartitions([ROOM_ONE, ROOM_TWO]);
    expect(written[ROOM_ONE]).toContain("token-one");
    expect(written[ROOM_TWO]).not.toContain("token-one");

    expect(
      (JSON.parse(written[ROOM_TWO]!) as { attributes: { visits: number } }).attributes.visits,
    ).toBe(1);

    expect(engine.residency().map((r) => r.name).sort()).toEqual([ROOM_ONE, ROOM_TWO]);
  });

  it("reports a cross-partition move on a GENESIS tree dirty (#294)", async () => {
    const engine = genesisEngine();

    const result = await engine.applyCommand(
      "player-a",
      { name: "throwToken", args: {} },
      STAMP,
    );

    expect([...result.dirty].sort()).toEqual([ROOM_ONE, ROOM_TWO]);
  });

  it("rolls back an undeclared cross-partition move on a GENESIS tree (#294)", async () => {
    const engine = genesisEngine();
    await engine.applyCommand("player-a", { name: "touchAll", args: {} }, STAMP);

    await expect(
      engine.applyCommand("player-a", { name: "tearAcross", args: {} }, STAMP),
    ).rejects.toThrow(/after moving something/);

    const written = await engine.serializePartitions([ROOM_ONE, ROOM_TWO]);
    expect(written[ROOM_ONE]).toContain("token-one");
    expect(written[ROOM_TWO]).not.toContain("token-one");
    expect(
      (JSON.parse(written[ROOM_TWO]!) as { attributes: { visits: number } }).attributes.visits,
    ).toBe(1);
  });

  it("rolls back a handler that REMOVED something and then threw (#294)", async () => {
    const engine = newEngine();
    await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);

    await expect(
      engine.applyCommand("player-a", { name: "tearRemove", args: {} }, STAMP),
    ).rejects.toThrow(/after removing something/);

    const written = await engine.serializePartitions([ROOM_ONE]);
    expect(written[ROOM_ONE]).toContain("token-one");
    expect(visitsIn(written)).toBe(1);

    const after = await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);
    expect(after.dirty).toEqual([ROOM_ONE]);
  });

  it("rolls back a move between TWO DECLARED partitions (#189)", async () => {
    const engine = newEngine();
    await engine.applyCommand("player-a", { name: "touchAll", args: {} }, STAMP);

    await expect(
      engine.applyCommand("player-a", { name: "tearBetween", args: {} }, STAMP),
    ).rejects.toThrow(/after a declared-to-declared move/);

    const written = await engine.serializePartitions([ROOM_ONE, ROOM_TWO]);
    expect(written[ROOM_ONE]).toContain("token-one");
    expect(written[ROOM_TWO]).not.toContain("token-one");
    expect(engine.residency().map((r) => r.name).sort()).toEqual([ROOM_ONE, ROOM_TWO]);

    const after = await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);
    expect(after.dirty).toEqual([ROOM_ONE]);
  });

  it("rolls back a command that DECLARED ONE PARTITION TWICE (#263)", async () => {
    const engine = newEngine();
    await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);

    await expect(
      engine.applyCommand("player-a", { name: "tearOwn", args: { aim: "room-one" } }, STAMP),
    ).rejects.toThrow(/in the game's own words/);

    expect(visitsIn(await engine.serializePartitions([ROOM_ONE]))).toBe(1);
    expect(engine.residency().map((r) => r.name)).toContain(ROOM_ONE);
    const after = await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);
    expect(after.dirty).toEqual([ROOM_ONE]);
  });

  it("declares a twice-named partition ONCE to the platform (#263)", async () => {
    const engine = newEngine();
    expect(
      engine.commandNeeds("player-a", { name: "tearOwn", args: { aim: "room-one" } }, arrival(STAMP.now), { declaredActivity: [], declaredNotices: [] }).partitions,
    ).toEqual([ROOM_ONE]);
  });

  it("rolls back a handler that mutated and then emitted in an undeclared scope (#933)", async () => {
    const engine = newEngine();
    await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);

    await expect(
      engine.applyCommand("player-a", { name: "misroute", args: {} }, STAMP),
    ).rejects.toThrow(/tavern:9/);

    expect(visitsIn(await engine.serializePartitions([ROOM_ONE]))).toBe(1);
  });

  it("rolls back a handler that SUCCEEDED and then failed dirty-set resolution (#151)", async () => {
    const engine = newEngine();
    await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);

    await expect(
      engine.applyCommand("player-a", { name: "strand", args: {} }, STAMP),
    ).rejects.toThrow(/cannot name/);

    const written = await engine.serializePartitions([ROOM_ONE]);
    expect(visitsIn(written)).toBe(1);
    expect(written[ROOM_ONE]).toContain("token-one");

    const after = await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);
    expect(after.dirty).toEqual([ROOM_ONE]);
    expect(visitsIn(await engine.serializePartitions([ROOM_ONE]))).toBe(2);
  });

  it("still runs the NEXT command against a world that refused the last one", async () => {
    const engine = newEngine();
    await expect(
      engine.applyCommand("player-a", { name: "tearRoom", args: {} }, STAMP),
    ).rejects.toThrow();

    const result = await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);
    expect(result.dirty).toEqual([ROOM_ONE]);
    expect(visitsIn(await engine.serializePartitions([ROOM_ONE]))).toBe(1);
  });
});

describe("#57 — the clock a handler can trust is the platform's", () => {
  it("hands a player's command the instant the PLATFORM stamped, not the one the client sent", async () => {
    const engine = newEngine();
    const result = await engine.applyCommand(
      "player-a",
      { name: "stamp", args: { now: 1 } },
      {
        now: 1_700_000_000_000,
        allowance: { unkeyed: 0, keys: [], worldPending: 0 },
        presence: [],
        activity: STAMP.activity,
        declaredActivity: [],
        declaredNotices: [],
      },
    );
    expect(result.events[0]!.payload).toEqual({
      now: 1_700_000_000_000,
      claimed: 1,
    });
  });

  it("hands a SCHEDULED event its own due, so a late drain is not a late clock", async () => {
    const engine = newEngine();
    const result = await engine.onEvent(
      { name: "clockStamp", args: {} },
      { due: 5_000, missedCount: 0 },
      EVENT_STAMP,
    );
    expect((result.events[0]!.payload as { now: number }).now).toBe(5_000);
  });

  it("hands a player's command the platform's presence stamp, as ctx.presence (#144)", async () => {
    const engine = newEngine();
    const result = await engine.applyCommand(
      "player-a",
      { name: "who", args: {} },
      {
        now: 1_700_000_000_000,
        allowance: { unkeyed: 0, keys: [], worldPending: 0 },
        presence: [2, 1],
        activity: STAMP.activity,
        declaredActivity: [],
        declaredNotices: [],
      },
    );
    expect(result.events[0]!.payload).toEqual({ online: [1, 2] });
  });

  it("hands a SCHEDULED event the presence stamp too -- the 03:00 raid can ask who is watching", async () => {
    const engine = newEngine();
    const result = await engine.onEvent(
      { name: "clockWho", args: {} },
      { due: 5_000, missedCount: 0 },
      EVENT_STAMP,
    );
    expect(result.events[0]!.payload).toEqual({ online: [] });
  });
});

describe("#183 — a view is scoped to what the seat's declaration named", () => {
  function scopedEngine(store: WorldPartitionSource = new CountingStore(genesis())) {
    return new BoardSmithWorldEngine({
      game: newWorldGame(),
      seats: new Map([
        ["player-a", 1],
        ["player-b", 2],
      ]),
      store,
      actions: ACTIONS,
      view: (seat) => (seat === 1 ? [ROOM_ONE] : [ROOM_TWO]),
    });
  }

  it("a resident partition the declaration did not name is NOT in the view", async () => {
    const engine = scopedEngine();
    await engine.applyCommand("player-a", { name: "touchAll", args: {} }, STAMP);

    const view = JSON.stringify(await viewOne(engine, "player-a"));
    expect(view).toContain("room-one");
    expect(view).not.toContain("room-two");
  });

  it("a view's bytes do not change when unrelated residency grows", async () => {
    const engine = scopedEngine();
    await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);
    const before = JSON.stringify(await viewOne(engine, "player-a"));

    await engine.hydrate([ROOM_TWO]);
    const after = JSON.stringify(await viewOne(engine, "player-a"));

    expect(after).toEqual(before);
  });

  it("still refuses to hide a NAMED partition: the named set is all there", async () => {
    const engine = newEngine();
    await engine.applyCommand("player-a", { name: "touchAll", args: {} }, STAMP);

    const view = JSON.stringify(await viewOne(engine, "player-a"));
    expect(view).toContain("room-one");
    expect(view).toContain("room-two");
  });
});

describe("#181 — a view carries the seat it is for, not the world's roster", () => {
  const POPULATION = 500;

  async function villageView(seat: number): Promise<ElementJSON> {
    const { engine } = newVillageEngine([], worldBudgets(), POPULATION);
    const view = (await viewOne(engine, `p${seat}`)) as { state: ElementJSON };
    return view.state;
  }

  const playersIn = (state: ElementJSON): ElementJSON[] =>
    (state.children ?? []).filter((child) => child.className === "Player");

  it("a 500-seat village's view root does not grow with the village", async () => {
    const state = await villageView(1);
    expect(state.children).toHaveLength(2);
    expect(playersIn(state)).toEqual([]);
  });

  it("a view's size is the same at 500 seats as at 6", async () => {
    const { engine: small } = newVillageEngine([], worldBudgets(), 6);
    const smallView = (await viewOne(small, "p1")) as { state: ElementJSON };
    expect((await villageView(1)).children).toHaveLength(smallView.state.children?.length ?? 0);
  });

  it("a dropped player's reference still carries who they were", async () => {
    const state = await villageView(7);
    const holding = (state.children ?? []).find((child) => child.className === "Holding");
    expect(holding?.attributes.player).toMatchObject({ __playerRef: 7, seat: 7 });
  });
});

describe("#186 — a world can say something a player reads", () => {
  const say = worldAction<WorldFixtureGame>("say")
    .needs(() => [ROOM_ONE])
    .execute((_args, ctx) => {
      const room = ctx.game.room("room-one");
      room.visits += 1;
      ctx.world.emit(ROOM_ONE, { visits: room.visits }, "Somebody swept the room.");
    });

  const proclaim = worldAction<WorldFixtureGame>("proclaim")
    .needs(() => [ROOM_ONE])
    .execute((_args, ctx) => {
      ctx.world.emit(
        ROOM_ONE,
        {},
        { text: "The hearth is lit.", type: "highlight" },
      );
    });

  function sayingEngine() {
    return new BoardSmithWorldEngine({
      game: newWorldGame(),
      seats: new Map([["player-a", 1]]),
      store: new CountingStore(genesis()),
      actions: [say, proclaim, touch],
      view: () => [ROOM_ONE],
    });
  }

  it("carries the sentence out with the routed event", async () => {
    const engine = sayingEngine();
    await engine.hydrate([ROOM_ONE]);
    const result = await engine.applyCommand("player-a", { name: "say", args: {} }, STAMP);

    expect(result.events[0]).toMatchObject({
      scope: ROOM_ONE,
      payload: { visits: 1 },
      text: "Somebody swept the room.",
    });
    expect(result.events[0]?.seats).toEqual([1]);
  });

  describe("#717: a partition event reaches the seats whose view names it", () => {
    const sayDeclaringBoth = worldAction<WorldFixtureGame>("sayDeclaringBoth")
      .needs(() => [ROOM_ONE, ROOM_TWO])
      .execute((_args, ctx) => {
        ctx.world.emit(ROOM_ONE, {}, "Somebody swept the room.");
      });

    function twoSeats(view: (seat: number, world: { partition(name: string): unknown }) => readonly string[]) {
      return new BoardSmithWorldEngine({
        game: newWorldGame(),
        seats: new Map([
          ["player-a", 1],
          ["player-b", 2],
        ]),
        store: new CountingStore(genesis()),
        actions: [say, sayDeclaringBoth],
        view,
      });
    }

    const twoStep = (seat: number, world: { partition(name: string): unknown }) =>
      seat === 1 ? [ROOM_ONE] : world.partition(ROOM_TWO) ? [ROOM_TWO, ROOM_ONE] : [ROOM_TWO];

    async function refusalOf(run: Promise<unknown>): Promise<unknown> {
      try {
        await run;
      } catch (error) {
        return error;
      }
      return undefined;
    }

    it("tells a two-step view's seat when the command declared what the view reads", async () => {
      for (const resident of [[ROOM_ONE], [ROOM_ONE, ROOM_TWO]]) {
        const engine = twoSeats(twoStep);
        await engine.hydrate(resident);
        const result = await engine.applyCommand("player-a", { name: "sayDeclaringBoth", args: {} }, STAMP);
        expect(result.events[0]?.seats).toEqual([1, 2]);
      }
    });

    it("refuses, whatever else is loaded, when the view reads what the command did not declare", async () => {
      for (const resident of [[ROOM_ONE], [ROOM_ONE, ROOM_TWO]]) {
        const engine = twoSeats(twoStep);
        await engine.hydrate(resident);
        const refused = await refusalOf(engine.applyCommand("player-a", { name: "say", args: {} }, STAMP));
        expect(refused).toMatchObject({ code: "undecided-audience" });
        expect((refused as Error).message).toContain(`"${ROOM_TWO}"`);
      }
    });

    it("rolls back a handler that SUCCEEDED and then failed event routing (#151)", async () => {
      const engine = twoSeats(twoStep);
      await engine.hydrate([ROOM_ONE, ROOM_TWO]);
      const before = await engine.serializePartitions([ROOM_ONE]);

      const refused = await refusalOf(engine.applyCommand("player-a", { name: "say", args: {} }, STAMP));

      expect(refused).toMatchObject({ code: "undecided-audience" });
      expect(await engine.serializePartitions([ROOM_ONE])).toEqual(before);
    });

    it("needs nothing more loaded once a view already names the scope", async () => {
      const engine = twoSeats((_seat, world) => [ROOM_ONE, ...(world.partition(ROOM_TWO) ? [ROOM_TWO] : [])]);
      await engine.hydrate([ROOM_ONE]);
      const result = await engine.applyCommand("player-a", { name: "say", args: {} }, STAMP);
      expect(result.events[0]?.seats).toEqual([1, 2]);
    });

    it("leaves out a seat whose view throws on what was declared, which its own view then refuses", async () => {
      const engine = twoSeats((seat) => {
        if (seat === 2) throw new Error("seat 2's view is broken");
        return [ROOM_ONE];
      });
      await engine.hydrate([ROOM_ONE]);
      const result = await engine.applyCommand("player-a", { name: "say", args: {} }, STAMP);

      expect(result.events[0]?.seats).toEqual([1]);
      const { seats } = await engine.viewsFor(["player-b"]);
      expect(seats[0]).toMatchObject({ refused: true, failure: new Error("seat 2's view is broken") });
    });

    it("refuses when a view throws after reading what the command did not declare", async () => {
      const engine = twoSeats((seat, world) => {
        if (seat === 2 && !world.partition(ROOM_TWO)) throw new Error("room two is not here");
        return [ROOM_ONE];
      });
      await engine.hydrate([ROOM_ONE, ROOM_TWO]);
      const refused = await refusalOf(engine.applyCommand("player-a", { name: "say", args: {} }, STAMP));
      expect(refused).toMatchObject({ code: "undecided-audience" });
    });
  });

  it("carries the line's kind when the game names one", async () => {
    const engine = sayingEngine();
    await engine.hydrate([ROOM_ONE]);
    const result = await engine.applyCommand("player-a", { name: "proclaim", args: {} }, STAMP);

    expect(result.events[0]).toMatchObject({ text: "The hearth is lit.", type: "highlight" });
  });

  it("says nothing when the game wrote nothing -- absent, not empty", async () => {
    const engine = sayingEngine();
    await engine.hydrate([ROOM_ONE]);
    const result = await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);

    expect(result.events[0]).not.toHaveProperty("text");
    expect(result.events[0]).not.toHaveProperty("type");
  });
});

describe("#933 — an event's scope is held to the declaration, not to residency", () => {
  const shoutNextDoor = worldAction<WorldFixtureGame>("shoutNextDoor")
    .needs(() => [ROOM_ONE])
    .execute((_args, ctx) => {
      ctx.world.emit(ROOM_TWO, {});
    });
  const shoutHere = worldAction<WorldFixtureGame>("shoutHere")
    .needs(() => [ROOM_ONE])
    .execute((_args, ctx) => {
      ctx.world.emit(ROOM_ONE, { here: true });
      ctx.world.emit("world", { everybody: true });
    });
  const clockShoutNextDoor = worldClockAction<WorldFixtureGame>("clockShoutNextDoor")
    .needs(() => [ROOM_ONE])
    .execute((_args, ctx) => {
      ctx.world.emit(ROOM_TWO, {});
    });

  function shoutingEngine() {
    return new BoardSmithWorldEngine({
      game: newWorldGame(),
      seats: new Map([["player-a", 1]]),
      store: new CountingStore(genesis()),
      actions: [shoutNextDoor, shoutHere, clockShoutNextDoor],
      view: () => [ROOM_ONE, ROOM_TWO],
    });
  }

  async function refusalOf(run: Promise<unknown>): Promise<unknown> {
    try {
      await run;
    } catch (error) {
      return error;
    }
    return undefined;
  }

  it("refuses an undeclared scope the same way whether or not it is resident", async () => {
    for (const resident of [[ROOM_ONE, ROOM_TWO], [ROOM_ONE], []]) {
      const engine = shoutingEngine();
      await engine.hydrate(resident);
      const refused = await refusalOf(
        engine.applyCommand("player-a", { name: "shoutNextDoor", args: {} }, STAMP),
      );
      expect(refused).toMatchObject({ code: "undeclared-partition" });
      expect((refused as Error).message).toContain(`"${ROOM_TWO}"`);
    }
  });

  it("refuses it after an eviction left the scope cold", async () => {
    const engine = shoutingEngine();
    await engine.hydrate([ROOM_ONE, ROOM_TWO]);
    engine.evict([ROOM_TWO]);
    const refused = await refusalOf(
      engine.applyCommand("player-a", { name: "shoutNextDoor", args: {} }, STAMP),
    );
    expect(refused).toMatchObject({ code: "undeclared-partition" });
  });

  it("refuses it on the clock's road too", async () => {
    const engine = shoutingEngine();
    await engine.hydrate([ROOM_ONE, ROOM_TWO]);
    const refused = await refusalOf(
      engine.onEvent(
        { name: "clockShoutNextDoor", args: {} },
        { due: 5_000, missedCount: 0 },
        EVENT_STAMP,
      ),
    );
    expect(refused).toMatchObject({ code: "undeclared-partition" });
  });

  it("still routes an event in a declared partition and in the world scope", async () => {
    const engine = shoutingEngine();
    const result = await engine.applyCommand("player-a", { name: "shoutHere", args: {} }, STAMP);
    expect(result.events).toEqual([
      { scope: ROOM_ONE, payload: { here: true }, seats: [1] },
      { scope: "world", payload: { everybody: true }, seats: [1] },
    ]);
  });
});

describe("#191 — a refusal written for a player reaches one", () => {
  const SENTENCE = "The hearth is full: it holds 3 logs and you offered 14.";

  it("carries a PlayerFacingError's sentence out of a world dispatch, verbatim", async () => {
    const engine = newEngine();

    const refusal = await engine
      .applyCommand("player-a", { name: "refuseInWords", args: {} }, STAMP)
      .then(() => null, (error: unknown) => (error as Error).message);

    // toBe, not toContain: in dev the raw text rides along in parentheses after the generic sentence.
    expect(refusal).toBe(SENTENCE);
  });

  it("replaces a plain Error's, which may be an accident rather than a refusal", async () => {
    const engine = newEngine();

    const refusal = await engine
      .applyCommand("player-a", { name: "refuseUnreadably", args: {} }, STAMP)
      .then(() => null, (error: unknown) => (error as Error).message);

    expect(refusal).not.toBe(SENTENCE);
    expect(refusal).toContain("error in the game's rules");
  });

  it("codes a crash in the rules rules-error and leaves a refusal uncoded, so a caller can tell them apart (#847)", async () => {
    const engine = newEngine();
    const thrown = (name: string) =>
      engine.applyCommand("player-a", { name, args: {} }, STAMP).then(() => null, (error: unknown) => error);

    const crash = await thrown("refuseUnreadably");
    expect(crash).toBeInstanceOf(WorldRefusal);
    expect(crash).toMatchObject({ code: "rules-error", owner: "game" });
    expect((crash as Error).message).toContain("error in the game's rules");
    expect(await thrown("refuseInWords")).not.toBeInstanceOf(WorldRefusal);
    expect(await thrown("refuseInCrashWords")).not.toBeInstanceOf(WorldRefusal);
    expect(await thrown("returnCrashWords")).not.toBeInstanceOf(WorldRefusal);
  });

  it("codes a crash in a CLOCK action rules-error with the shared sentence, and leaves its refusal uncoded (#1045)", async () => {
    const engine = newEngine();
    const fired = (name: string) =>
      engine.onEvent({ name, args: {} }, { due: 1_000, missedCount: 0 }, EVENT_STAMP).then(() => null, (error: unknown) => error);

    devThrow.enabled = false;
    try {
      const crash = await fired("clockTear");
      expect(crash).toBeInstanceOf(WorldRefusal);
      expect(crash).toMatchObject({ code: "rules-error", owner: "game" });
      expect((crash as Error).message).toBe(rulesErrorSentence("clockTear"));

      const refusal = await fired("clockRefuseInWords");
      expect(refusal).not.toBeInstanceOf(WorldRefusal);
      expect((refusal as Error).message).toBe(SENTENCE);
    } finally {
      devThrow.enabled = true;
    }
    expect(((await fired("clockTear")) as Error).message).toBe(
      `${rulesErrorSentence("clockTear")} (this handler fails halfway, deliberately)`,
    );
  });

  it("accepts a CLOCK action's returned result as the seated road does: a smuggled rulesError is dropped and an unworded refusal is worded (#1854)", async () => {
    const engine = newEngine();
    const fired = (name: string) =>
      engine.onEvent({ name, args: {} }, { due: 1_000, missedCount: 0 }, EVENT_STAMP).then(() => null, (error: unknown) => error);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const smuggled = await fired("clockSmuggleCrash");
      expect(smuggled).not.toBeInstanceOf(WorldRefusal);
      expect((smuggled as Error).message).toBe("The hearth is cold.");
      expect(logged).toHaveBeenCalledWith(expect.stringContaining("returned rulesError from execute()"));

      devThrow.enabled = false;
      try {
        const unworded = await fired("clockRefuseInMessage");
        expect(unworded).not.toBeInstanceOf(WorldRefusal);
        expect((unworded as Error).message).toBe(
          'The "clockRefuseInMessage" action was refused by the game\'s rules, and they did not say why.',
        );
        expect(logged).toHaveBeenCalledWith(expect.stringContaining("The sentence it did carry was: The hearth is cold."));
      } finally {
        devThrow.enabled = true;
      }
    } finally {
      logged.mockRestore();
    }
  });

  it("runs a CLOCK action's execute as an execute, so it may read the step clock (#1854)", async () => {
    const engine = newEngine();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await engine.onEvent({ name: "clockReadsStepClock", args: {} }, { due: 1_000, missedCount: 0 }, EVENT_STAMP).catch(() => {});
      const threw = logged.mock.calls.map((call) => call.map(String).join(" ")).join("\n");
      expect(threw).toContain("no step declared timed: true is open now");
      expect(threw).not.toContain("read outside an action's execute");
    } finally {
      logged.mockRestore();
    }
  });

  it("leaves the world unchanged either way, because a refusal is still a refusal", async () => {
    const engine = newEngine();
    await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);

    await expect(
      engine.applyCommand("player-a", { name: "refuseInWordsAfterWriting", args: {} }, STAMP),
    ).rejects.toThrow(SENTENCE);

    expect(visitsIn(await engine.serializePartitions([ROOM_ONE]))).toBe(1);
  });
});

describe("#1015: a crash before execute is coded rules-error too", () => {
  const SENTENCE = "That room is closed until dawn.";
  const crash = () => {
    throw new Error("a rule read past the end of the board, deliberately");
  };
  const conditionCrash = worldAction<WorldFixtureGame>("conditionCrash")
    .needs(() => [ROOM_ONE])
    .condition({ "the board is readable": crash })
    .execute(() => {});
  const validateCrash = worldAction<WorldFixtureGame>("validateCrash")
    .needs(() => [ROOM_ONE])
    .chooseFrom("aim", { choices: ["room-one"], validate: crash })
    .execute(() => {});
  const choicesCrash = worldAction<WorldFixtureGame>("choicesCrash")
    .needs(() => [ROOM_ONE])
    .chooseFrom("aim", { choices: crash })
    .execute(() => {});
  const validateRefuses = worldAction<WorldFixtureGame>("validateRefuses")
    .needs(() => [ROOM_ONE])
    .chooseFrom("aim", { choices: ["room-one"], validate: () => SENTENCE })
    .execute(() => {});
  const validateRefusesInWords = worldAction<WorldFixtureGame>("validateRefusesInWords")
    .needs(() => [ROOM_ONE])
    .chooseFrom("aim", {
      choices: ["room-one"],
      validate: () => {
        throw new PlayerFacingError(SENTENCE);
      },
    })
    .execute(() => {});

  const engine = () =>
    new BoardSmithWorldEngine({
      game: newWorldGame(),
      seats: new Map([["player-a", 1]]),
      store: new CountingStore(genesis()),
      actions: [conditionCrash, validateCrash, choicesCrash, validateRefuses, validateRefusesInWords],
      view: () => [],
    });
  const thrown = (world: BoardSmithWorldEngine, name: string) =>
    world.applyCommand("player-a", { name, args: name === "conditionCrash" ? {} : { aim: "room-one" } }, STAMP).then(
      () => null,
      (error: unknown) => error,
    );

  it.each(["conditionCrash", "validateCrash", "choicesCrash"])(
    "codes a plain Error thrown from %s rules-error, with the shared sentence and not the thrown text",
    async (name) => {
      devThrow.enabled = false;
      try {
        const error = await thrown(engine(), name);
        expect(error).toBeInstanceOf(WorldRefusal);
        expect(error).toMatchObject({ code: "rules-error", owner: "game" });
        expect((error as Error).message).toBe(rulesErrorSentence(name));
      } finally {
        devThrow.enabled = true;
      }
    },
  );

  it("leaves the rules saying no uncoded, in the game's own words", async () => {
    const world = engine();
    const refused = await thrown(world, "validateRefuses");
    expect(refused).not.toBeInstanceOf(WorldRefusal);
    expect((refused as Error).message).toContain(SENTENCE);
    const inWords = await thrown(world, "validateRefusesInWords");
    expect(inWords).not.toBeInstanceOf(WorldRefusal);
    expect((inWords as Error).message).toBe(SENTENCE);
  });

  it("rolls back what an earlier pick changed when a later pick's validate crashes", async () => {
    const writeThenCrash = worldAction<WorldFixtureGame>("writeThenCrash")
      .needs(() => [ROOM_ONE])
      .chooseFrom("first", {
        choices: ["room-one"],
        validate: (_value, _args, ctx) => {
          ctx.game.room("room-one").visits += 100;
          return true;
        },
      })
      .chooseFrom("second", { choices: ["room-one"], validate: crash })
      .execute(() => {});
    const world = new BoardSmithWorldEngine({
      game: newWorldGame(),
      seats: new Map([["player-a", 1]]),
      store: new CountingStore(genesis()),
      actions: [touch, writeThenCrash],
      view: () => [],
    });
    await world.applyCommand("player-a", { name: "touch", args: {} }, STAMP);

    const error = await world
      .applyCommand("player-a", { name: "writeThenCrash", args: { first: "room-one", second: "room-one" } }, STAMP)
      .then(() => null, (thrown: unknown) => thrown);

    expect(error).toMatchObject({ code: "rules-error" });
    expect(visitsIn(await world.serializePartitions([ROOM_ONE]))).toBe(1);
  });

  it("keeps a world facility's own code for a refusal raised inside a condition", async () => {
    const peekNextDoor = worldAction<WorldFixtureGame>("peekNextDoor")
      .needs(() => [ROOM_ONE])
      .condition({ "next door is open": ({ world }) => world.partition(ROOM_TWO) !== undefined })
      .execute(() => {});
    const world = new BoardSmithWorldEngine({
      game: newWorldGame(),
      seats: new Map([["player-a", 1]]),
      store: new CountingStore(genesis()),
      actions: [peekNextDoor],
      view: () => [],
    });

    const error = await world
      .applyCommand("player-a", { name: "peekNextDoor", args: {} }, STAMP)
      .then(() => null, (thrown: unknown) => thrown);

    expect(error).toMatchObject({ code: "undeclared-partition" });
  });
});

describe("#374 — a declaration reaches a partition BY NAME, not by walking the tree", () => {
  const named = (record: (root: Room | undefined) => void) =>
    worldAction<WorldFixtureGame>("readByName")
      .needs(() => [ROOM_ONE])
      .needs(({ world }) => {
        record(world.partition(ROOM_ONE) as Room | undefined);
        return [ROOM_ONE];
      })
      .execute(() => {});

  function engineFor(action: ReturnType<typeof named>) {
    return new BoardSmithWorldEngine({
      game: newWorldGame(),
      seats: new Map([["player-a", 1]]),
      store: new CountingStore(genesis()),
      actions: [touch, action],
      view: () => [],
    });
  }

  it("hands a declaration the resident root the game holds under that name", async () => {
    let seen: Room | undefined;
    const engine = engineFor(named((root) => (seen = root)));

    await engine.applyCommand(
      "player-a",
      { name: "readByName", args: {} },
      STAMP,
    );

    expect(seen?.name).toBe("room-one");
  });

  it("hands it READ-ONLY, exactly as the view path is handed one (#219)", async () => {
    await refusesTheDeclarationsWrite(
      engineFor(
        named((root) => {
          if (root) root.visits = 500;
        }),
      ),
    );
  });

  it("answers undefined for a partition that is not resident yet", async () => {
    let seen: Room | undefined | "unset" = "unset";
    const asking = worldAction<WorldFixtureGame>("askEarly")
      .needs(({ world }) => {
        seen = world.partition(ROOM_TWO) as Room | undefined;
        return [ROOM_ONE];
      })
      .execute(() => {});
    const engine = new BoardSmithWorldEngine({
      game: newWorldGame(),
      seats: new Map([["player-a", 1]]),
      store: new CountingStore(genesis()),
      actions: [touch, asking],
      view: () => [],
    });

    await engine.applyCommand("player-a", { name: "askEarly", args: {} }, STAMP);

    expect(seen).toBeUndefined();
  });
});

describe("#375 — a declaration is stamped with the instant it is being made at", () => {
  const stamped = (record: (now: number) => void) =>
    worldAction<WorldFixtureGame>("stamped")
      .needs(({ world }) => {
        record(world.now);
        return [ROOM_ONE];
      })
      .execute(() => {});

  it("hands a command's declaration the arrival the platform stamped", async () => {
    let seen = -1;
    const engine = new BoardSmithWorldEngine({
      game: newWorldGame(),
      seats: new Map([["player-a", 1]]),
      store: new CountingStore(genesis()),
      actions: [touch, stamped((now) => (seen = now))],
      view: () => [],
    });

    await engine.applyCommand("player-a", { name: "stamped", args: {} }, STAMP);

    expect(seen).toBe(STAMP.now);
  });

  it("hands an OFFER's declaration the instant the offer is being made at", async () => {
    let seen = -1;
    const engine = new BoardSmithWorldEngine({
      game: newWorldGame(),
      seats: new Map([["player-a", 1]]),
      store: new CountingStore(genesis()),
      actions: [stamped((now) => (seen = now))],
      view: () => [],
    });
    const at = STAMP.now + 90_000;

    for (;;) {
      const needs = engine.offerPartitions("player-a", at);
      if (needs.length === 0) break;
      await engine.hydrate(needs);
    }

    expect(seen).toBe(at);
  });
});

describe("#1516 — one offer pass hands every action's declaration the same projection", () => {
  // Compared by identity here, not by `toBe`: printing a projection on failure is itself a refused read.
  const sameRoot = (seen: readonly unknown[]) => seen[0] !== undefined && seen.every((root) => root === seen[0]);

  function recordingEngine(count: number, seen: unknown[]): BoardSmithWorldEngine {
    const actions = Array.from({ length: count }, (_, index) =>
      worldAction<WorldFixtureGame>(`look${index}`)
        .needs(({ world }) => {
          seen.push(world.partition(ROOM_ONE));
          return [ROOM_ONE];
        })
        .execute(() => {}),
    );
    return new BoardSmithWorldEngine({
      game: newWorldGame(),
      seats: new Map([["player-a", 1]]),
      store: new CountingStore(genesis()),
      actions,
      view: () => [],
    });
  }

  it("answers one projection per partition across every action of one offerPartitions pass, and a new one per pass", async () => {
    const seen: unknown[] = [];
    const engine = recordingEngine(3, seen);
    await engine.hydrate([ROOM_ONE]);

    seen.length = 0;
    expect(engine.offerPartitions("player-a", STAMP.now)).toEqual([]);
    const first = seen.splice(0);
    expect(first).toHaveLength(3);
    expect(sameRoot(first)).toBe(true);

    engine.offerPartitions("player-a", STAMP.now);
    expect(seen).toHaveLength(3);
    expect(sameRoot(seen) && seen[0] !== first[0]).toBe(true);
  });

  it("answers one projection per partition across every action of one offersFor pass", async () => {
    const seen: unknown[] = [];
    const engine = recordingEngine(3, seen);
    await engine.hydrate([ROOM_ONE]);

    seen.length = 0;
    await engine.offersFor("player-a", STAMP);
    expect(seen).toHaveLength(3);
    expect(sameRoot(seen)).toBe(true);
  });

  it("lets a pass do shared read-only work once, memoized on the projected root", async () => {
    let checks = 0;
    const memo = new WeakMap<object, number>();
    const actions = Array.from({ length: 5 }, (_, index) =>
      worldAction<WorldFixtureGame>(`check${index}`)
        .needs(({ world }) => {
          const root = world.partition(ROOM_ONE);
          if (root !== undefined && !memo.has(root)) {
            checks += 1;
            memo.set(root, root.all(Token).length);
          }
          return [ROOM_ONE];
        })
        .execute(() => {}),
    );
    const engine = new BoardSmithWorldEngine({
      game: newWorldGame(),
      seats: new Map([["player-a", 1]]),
      store: new CountingStore(genesis()),
      actions,
      view: () => [],
    });
    await engine.hydrate([ROOM_ONE]);

    engine.offerPartitions("player-a", STAMP.now);

    expect(checks).toBe(1);
  });
});

describe("#1584 — world.passMemo shares read-only work across one offer pass and never serves a dispatch", () => {
  function memoEngine(count: number, counted: { computes: number }): BoardSmithWorldEngine {
    const tokens = (world: WorldFacilities) =>
      world.passMemo(ROOM_ONE, "tokens", (root) => {
        counted.computes += 1;
        return root.all(Token).length;
      });
    const actions = Array.from({ length: count }, (_, index) =>
      worldAction<WorldFixtureGame>(`spend${index}`)
        .needs(() => [ROOM_ONE])
        .condition({ "the room holds a token": ({ world }) => tokens(world) > 0 })
        .disabled(({ world }) => (tokens(world) > 5 ? "too many" : false))
        .chooseFrom("aim", { choices: ({ world }) => (tokens(world) > 0 ? ["room-one"] : []) })
        .execute(() => {}),
    );
    return new BoardSmithWorldEngine({
      game: newWorldGame(),
      seats: new Map([["player-a", 1]]),
      store: new CountingStore(genesis()),
      actions,
      view: () => [],
    });
  }

  it("computes once for every action's condition, disabled and first pick in one offersFor pass, and again for the next pass", async () => {
    const counted = { computes: 0 };
    const engine = memoEngine(4, counted);
    await engine.hydrate([ROOM_ONE]);

    expect(await engine.offersFor("player-a", STAMP)).toHaveLength(4);
    expect(counted.computes).toBe(1);

    await engine.offersFor("player-a", STAMP);
    expect(counted.computes).toBe(2);
  });

  it("recomputes inside a dispatch, so execute sees what it just wrote", async () => {
    const seen: number[] = [];
    const tokens = (world: WorldFacilities) => world.passMemo(ROOM_ONE, "tokens", (root) => root.all(Token).length);
    const grow = worldAction<WorldFixtureGame>("grow")
      .needs(() => [ROOM_ONE])
      .condition({ "the room holds a token": ({ world }) => tokens(world) > 0 })
      .execute((_, { world }) => {
        seen.push(tokens(world));
        (world.partition(ROOM_ONE) as Room).create(Token, "token-new");
        seen.push(tokens(world));
      });
    const engine = new BoardSmithWorldEngine({
      game: newWorldGame(),
      seats: new Map([["player-a", 1]]),
      store: new CountingStore(genesis()),
      actions: [grow],
      view: () => [],
    });

    await engine.applyCommand("player-a", { name: "grow", args: {} }, STAMP);

    expect(seen).toEqual([1, 2]);
  });

  it("refuses a partition the action did not declare, as partition() does", async () => {
    const peek = worldAction<WorldFixtureGame>("peek")
      .needs(() => [ROOM_ONE])
      .condition({ "next door has tokens": ({ world }) => world.passMemo(ROOM_TWO, "tokens", () => 1) > 0 })
      .execute(() => {});
    const engine = new BoardSmithWorldEngine({
      game: newWorldGame(),
      seats: new Map([["player-a", 1]]),
      store: new CountingStore(genesis()),
      actions: [peek],
      view: () => [],
    });
    await engine.hydrate([ROOM_ONE, ROOM_TWO]);

    const error = await engine.offersFor("player-a", STAMP).then(() => null, (thrown: unknown) => thrown);

    expect(error).toMatchObject({ cause: { code: "undeclared-partition" } });
  });
});

describe("#1585 — world.creditConversionAvailable lets a game hide a credit-only action", () => {
  it("is false on the offer path and in a dispatch, so a condition on it offers nothing", async () => {
    const seen: boolean[] = [];
    const purchase = worldAction<WorldFixtureGame>("purchase")
      .needs(() => [ROOM_ONE])
      .condition({ "the platform can convert credits": ({ world }) => world.creditConversionAvailable })
      .execute(() => {});
    const peek = worldAction<WorldFixtureGame>("peek")
      .needs(() => [ROOM_ONE])
      .execute((_, { world }) => {
        seen.push(world.creditConversionAvailable);
      });
    const engine = new BoardSmithWorldEngine({
      game: newWorldGame(),
      seats: new Map([["player-a", 1]]),
      store: new CountingStore(genesis()),
      actions: [purchase, peek],
      view: () => [],
    });
    await engine.hydrate([ROOM_ONE]);

    expect((await engine.offersFor("player-a", STAMP)).map((offer) => offer.name)).toEqual(["peek"]);
    await engine.applyCommand("player-a", { name: "peek", args: {} }, STAMP);
    expect(seen).toEqual([false]);
  });
});

describe("#381 — a resident-root lookup is asked of the root table, not of the tree", () => {
  class SearchCountingGame extends WorldFixtureGame {
    searches = 0;
    override getElementById(id: number): GameElement | undefined {
      this.searches += 1;
      return super.getElementById(id);
    }
  }

  function countingGame(): SearchCountingGame {
    return new SearchCountingGame({
      playerCount: 4,
      seed: "world-fixture",
      worldMode: true,
      elementIdKey: TEST_WORLD_ELEMENT_ID_KEY,
    });
  }

  function readerFor(record: (root: Room | undefined) => void) {
    return worldAction<WorldFixtureGame>("readByName")
      .needs(() => [ROOM_ONE])
      .needs(({ world }) => {
        record(world.partition(ROOM_ONE) as Room | undefined);
        return [ROOM_ONE];
      })
      .execute(() => {});
  }

  it("finds the declared root without searching the tree", async () => {
    const game = countingGame();
    const engine = new BoardSmithWorldEngine({
      game,
      seats: new Map([["player-a", 1]]),
      store: new CountingStore(genesis()),
      actions: [touch, readerFor(() => {})],
      view: () => [],
    });

    await engine.applyCommand("player-a", { name: "readByName", args: {} }, STAMP);
    const afterHydration = game.searches;
    game.searches = 0;

    await engine.applyCommand("player-a", { name: "readByName", args: {} }, STAMP);

    expect(game.searches).toBe(0);
    expect(afterHydration).toBeLessThanOrEqual(2);
  });

  it("asks the view path's lookup of the root table too", async () => {
    const game = countingGame();
    const engine = new BoardSmithWorldEngine({
      game,
      seats: new Map([["player-a", 1]]),
      store: new CountingStore(genesis()),
      actions: ACTIONS,
      view: (_seat, world) => {
        void (world.partition(ROOM_ONE) as Room | undefined)?.visits;
        return [ROOM_ONE];
      },
    });

    await viewOne(engine, "player-a");
    await viewOne(engine, "player-a");
    game.searches = 0;

    await viewOne(engine, "player-a");

    expect(game.searches).toBe(0);
  });

  it("still answers with the live root, read-only, and undefined when absent", async () => {
    let seen: Room | undefined | "unset" = "unset";
    let absent: Room | undefined | "unset" = "unset";
    const engine = new BoardSmithWorldEngine({
      game: countingGame(),
      seats: new Map([["player-a", 1]]),
      store: new CountingStore(genesis()),
      actions: [
        touch,
        worldAction<WorldFixtureGame>("readByName")
          .needs(({ world }) => {
            absent = world.partition(ROOM_TWO) as Room | undefined;
            return [ROOM_ONE];
          })
          .needs(({ world }) => {
            seen = world.partition(ROOM_ONE) as Room | undefined;
            return [ROOM_ONE];
          })
          .execute(() => {}),
      ],
      view: () => [],
    });

    await engine.applyCommand("player-a", { name: "readByName", args: {} }, STAMP);

    expect(absent).toBeUndefined();
    expect(seen).not.toBe("unset");
    expect((seen as unknown as Room | undefined)?.name).toBe("room-one");
  });

  it("refuses a declaration's write through the indexed door as well (#219)", async () => {
    await refusesTheDeclarationsWrite(
      new BoardSmithWorldEngine({
        game: countingGame(),
        seats: new Map([["player-a", 1]]),
        store: new CountingStore(genesis()),
        actions: [
          touch,
          readerFor((root) => {
            if (root) root.visits = 500;
          }),
        ],
        view: () => [],
      }),
    );
  });

  it("serves the RE-ADOPTED root after an eviction, never the evicted one", async () => {
    let seen: Room | undefined;
    const engine = new BoardSmithWorldEngine({
      game: countingGame(),
      seats: new Map([["player-a", 1]]),
      store: new CountingStore(genesis()),
      actions: [touch, readerFor((root) => (seen = root))],
      view: () => [],
    });

    await engine.applyCommand("player-a", { name: "touch", args: {} }, STAMP);
    await engine.applyCommand("player-a", { name: "readByName", args: {} }, STAMP);
    const before = seen;

    engine.evict([ROOM_ONE]);
    await engine.applyCommand("player-a", { name: "readByName", args: {} }, STAMP);

    expect(seen).toBeDefined();
    expect(seen).not.toBe(before);
    expect(seen?.name).toBe("room-one");
  });
});

describe("a seat's holder departing (ShufflewickPub #399, #813)", () => {
  const tend = worldAction<VillageFixture>("tend")
    .needs(({ player }) => [holdingPartition(player.seat)])
    .execute((_args, ctx) => {
      (ctx.world.partition(holdingPartition(ctx.player.seat)) as Holding).standing += 1;
    });

  const leave = worldAction<VillageFixture>("leave")
    .needs(({ player }) => [holdingPartition(player.seat)])
    .execute(() => {});

  const village = () => newVillageEngine([tend, leave], worldBudgets(), undefined, "leave");
  const depart = (engine: BoardSmithWorldEngine, player: string) =>
    applyThroughWalk(engine, player, { name: "leave", args: {} });

  async function reissueSeatTwo(engine: BoardSmithWorldEngine): Promise<void> {
    engine.seat("newcomer", 2);

    expect((await applyThroughWalk(engine, "newcomer", { name: "tend", args: {} })).dirty).toEqual([
      holdingPartition(2),
    ]);
  }

  function needsRefusal(engine: BoardSmithWorldEngine, player: string): unknown {
    // Thrown where the seat is resolved, before the walk, so it arrives synchronously rather than as a rejection.
    try {
      engine.commandNeeds(player, { name: "tend", args: {} }, arrival(0), { declaredActivity: [], declaredNotices: [] });
    } catch (error) {
      return error;
    }
    return undefined;
  }

  it("reports the vacancy and forgets the holder, so their next command is unknown-player", async () => {
    const { engine } = village();
    expect((await depart(engine, "p2")).vacated).toEqual({ seat: 2, player: "p2" });

    expect(needsRefusal(engine, "p2")).toMatchObject({ code: "unknown-player" });
  });

  it("does not list the seated players to an unseated caller (#797)", async () => {
    const { engine } = village();
    const refused = needsRefusal(engine, "intruder") as { code?: string; message?: string } | undefined;
    expect(refused).toMatchObject({ code: "unknown-player" });
    expect(refused?.message).toContain('"intruder" is not in this world');
    expect(refused?.message).not.toMatch(/\bp1\b|\bp2\b/);
  });

  it("frees the chair for somebody else, which a live roster could not do before", async () => {
    const { engine } = village();
    await depart(engine, "p2");

    await reissueSeatTwo(engine);
  });

  it("frees nothing for any other verb, so ordinary play never hands a chair on", async () => {
    const { engine } = village();
    expect((await applyThroughWalk(engine, "p2", { name: "tend", args: {} })).vacated).toBeUndefined();
    expect(() => engine.seat("newcomer", 2)).toThrow(/"p2" holds seat 2/);
  });

  it("lets a departed holder come back to a DIFFERENT chair", async () => {
    const { engine } = village();

    expect(() => engine.seat("p2", 3)).toThrow(/already plays seat/);

    await depart(engine, "p2");
    await depart(engine, "p3");
    expect(() => engine.seat("p2", 3)).not.toThrow();
  });

  it("refuses a chair somebody else holds, and hands it on once they leave (#796)", async () => {
    const { engine } = village();

    let refused: unknown;
    try {
      engine.seat("newcomer", 2);
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({ code: "seat-conflict", message: expect.stringMatching(/"p2" holds seat 2/) });
    expect(() => engine.seat("p2", 2)).not.toThrow();

    await depart(engine, "p2");
    await reissueSeatTwo(engine);
  });

  it("refuses a second departure by the same player, so a retry cannot free the next holder's chair", async () => {
    const { engine } = village();
    await depart(engine, "p2");
    engine.seat("newcomer", 2);

    await expect(depart(engine, "p2")).rejects.toMatchObject({ code: "unknown-player" });
    expect(() => engine.seat("someone-else", 2)).toThrow(/"newcomer" holds seat 2/);
  });

  it("leaves the ground as the hook left it: a reference to the seat is the chair's", async () => {
    const { engine, store } = village();
    const before = await store.read(holdingPartition(2));
    expect(before).toBeDefined();

    await depart(engine, "p2");

    expect(await store.read(holdingPartition(2))).toEqual(before);
    await reissueSeatTwo(engine);
  });
});

describe("ShufflewickPub #408 -- a whole audience, one serialization", () => {
  function watchedWorld(): BoardSmithWorldEngine {
    return new BoardSmithWorldEngine({
      game: newWorldGame(),
      seats: new Map([
        ["player-a", 1],
        ["player-b", 2],
        ["player-c", 3],
        ["player-d", 4],
      ]),
      store: new CountingStore(genesis()),
      actions: ACTIONS,
      view: () => [ROOM_ONE, ROOM_TWO],
    });
  }

  const WATCHERS = ["player-a", "player-b", "player-c", "player-d"];

  async function batched(
    engine: BoardSmithWorldEngine,
    players: readonly string[],
  ): Promise<unknown[]> {
    const answered = await engine.viewsFor(players);
    return answered.seats.map((seat) => (seat.refused ? null : answered.bodies[seat.at]));
  }

  it("answers each seat exactly what asking that seat alone answers", async () => {
    const apart = watchedWorld();
    const one: unknown[] = [];
    for (const player of WATCHERS) one.push(await viewOne(apart, player));

    expect(await batched(watchedWorld(), WATCHERS)).toEqual(one);
  });

  it("serializes the resident tree once for the audience, not once per watcher", async () => {
    const apart = watchedWorld();
    await viewOne(apart, "player-a");
    Room.serializations = 0;
    for (const player of WATCHERS) await viewOne(apart, player);
    const seatAtATime = Room.serializations;

    const together = watchedWorld();
    await viewOne(together, "player-a");
    Room.serializations = 0;
    await together.viewsFor(WATCHERS);
    const audienceAtOnce = Room.serializations;

    expect(seatAtATime, "one call per watcher is one pass per watcher").toBe(2 * WATCHERS.length);
    expect(
      audienceAtOnce,
      `Describing this world to ${WATCHERS.length} watchers in one call serialized it ` +
        `${audienceAtOnce / 2} times. The full-fidelity pass has no seat in it, so an ` +
        "audience of any size is one pass and the redaction on top of it is the rest.",
    ).toBe(2);
  });

  it("refuses one seat by name and still answers the rest", async () => {
    const engine = watchedWorld();

    const { seats: answered } = await engine.viewsFor([...WATCHERS, "player-z"]);

    expect(answered.map((seat) => seat.player)).toEqual([...WATCHERS, "player-z"]);
    expect(answered.slice(0, WATCHERS.length).map((seat) => seat.refused)).toEqual([
      false,
      false,
      false,
      false,
    ]);
    const stranger = answered[WATCHERS.length]!;
    expect(stranger.refused).toBe(true);
    expect(String(stranger.refused ? stranger.failure : "")).toMatch(/not in this world/);
  });

  it("makes every watcher's declaration resident before any of them is projected", async () => {
    const { engine } = newVillageEngine([]);
    const settlers = ["p1", "p2", "p3", "p4", "p5", "p6"];

    const answered = await engine.viewsFor(settlers);

    for (const [index, seat] of answered.seats.entries()) {
      expect(seat.refused, `${settlers[index]!} was answered`).toBe(false);
      const view = seat.refused ? null : (answered.bodies[seat.at] as { state: ElementJSON });
      expect(
        JSON.stringify(view),
        `${settlers[index]!} sees the holding their own declaration named`,
      ).toContain(`holding-${index + 1}`);
    }
  });
});

describe("ShufflewickPub #408 -- one body for every seat that sees the same world", () => {
  const AUDIENCE = ["p1", "p2", "p3", "p4"];

  function publicWorld(): BoardSmithWorldEngine {
    const roster = new Map<string, number>();
    for (const [index, player] of AUDIENCE.entries()) roster.set(player, index + 1);
    return new BoardSmithWorldEngine({
      game: newWorldGame(),
      seats: roster,
      store: new CountingStore(genesis()),
      actions: ACTIONS,
      view: () => [ROOM_ONE],
    });
  }

  it("gives a whole audience ONE body, byte for byte", async () => {
    const engine = publicWorld();

    const answered = await engine.viewsFor(AUDIENCE);

    expect(answered.bodies).toHaveLength(1);
    expect(answered.seats.map((seat) => (seat.refused ? -1 : seat.at))).toEqual(
      Array(AUDIENCE.length).fill(0),
    );
    const distinct = new Set(answered.bodies.map((body) => JSON.stringify(body)));
    expect(distinct.size, "the four seats hold the same bytes").toBe(1);
  });

  it("still gives each seat its own body when the world hides anything", async () => {
    const born = newWorldGame();
    const roomOne = born.create(Room, "room-one");
    roomOne.create(Token, "token-one");
    roomOne.showOnlyTo(1);
    const stored = new Map<string, StoredPartition>([
      [ROOM_ONE, { parentId: born.id, json: throughStorage(roomOne.toJSON()) }],
    ]);
    const roster = new Map<string, number>();
    for (const [index, player] of AUDIENCE.entries()) roster.set(player, index + 1);
    const engine = new BoardSmithWorldEngine({
      game: newWorldGame(),
      seats: roster,
      store: new CountingStore(stored),
      actions: ACTIONS,
      view: () => [ROOM_ONE],
    });

    const answered = await engine.viewsFor(["p1", "p2", "p3"]);

    expect(answered.bodies.length).toBeGreaterThan(1);
    const bodies = answered.seats.map((seat) => (seat.refused ? "" : JSON.stringify(answered.bodies[seat.at])));
    expect(bodies[0], "the seat the room was shown to sees it").not.toEqual(bodies[1]);
  });

  it("carries neither the viewer's seat nor the viewer's own player element", async () => {
    const engine = publicWorld();

    const answered = await engine.viewsFor(["p2"]);
    const body = answered.bodies[0] as { state: ElementJSON; phase: unknown };

    expect(Object.keys(body).sort()).toEqual(["phase", "state"]);
    expect(
      (body.state.children ?? []).filter((child) => child.className === "Player"),
      "no roster at all, not even the seat doing the looking",
    ).toEqual([]);
  });

  it("groups by what each seat DECLARED, not only by what it may see", async () => {
    const game = newWorldGame();
    const engine = new BoardSmithWorldEngine({
      game,
      seats: new Map([
        ["player-a", 1],
        ["player-b", 2],
      ]),
      store: new CountingStore(genesis()),
      actions: ACTIONS,
      view: (seat) => (seat === 1 ? [ROOM_ONE] : [ROOM_ONE, ROOM_TWO]),
    });

    const answered = await engine.viewsFor(["player-a", "player-b"]);

    expect(answered.bodies).toHaveLength(2);
    expect(answered.seats.map((seat) => (seat.refused ? -1 : seat.at))).toEqual([0, 1]);
  });

  it("projects once for the audience it shares a body with", async () => {
    const engine = publicWorld();
    await engine.viewsFor(["p1"]);

    Room.serializations = 0;
    await engine.viewsFor(["p1"]);
    const alone = Room.serializations;

    Room.serializations = 0;
    await engine.viewsFor(AUDIENCE);
    const together = Room.serializations;

    expect(
      together,
      `Describing this world to ${AUDIENCE.length} seats that share one body cost ${together} ` +
        `passes; describing it to one cost ${alone}. Seats holding the same bytes are one ` +
        "projection, so the audience does not enter the number at all.",
    ).toBe(alone);
  });
});

describe("ShufflewickPub #411/#413 -- one body for every seat that holds the same grant", () => {
  const AUDIENCE = ["p1", "p2", "p3", "p4"];

  function scopedWorld(scope: (room: Room) => void): BoardSmithWorldEngine {
    // Written into the stored bytes, because that is how a woken world learns it.
    const born = newWorldGame();
    const roomOne = born.create(Room, "room-one");
    roomOne.create(Token, "token-one");
    scope(roomOne);
    const stored = new Map<string, StoredPartition>([
      [ROOM_ONE, { parentId: born.id, json: throughStorage(roomOne.toJSON()) }],
    ]);
    const roster = new Map<string, number>();
    for (const [index, player] of AUDIENCE.entries()) roster.set(player, index + 1);
    return new BoardSmithWorldEngine({
      game: newWorldGame(),
      seats: roster,
      store: new CountingStore(stored),
      actions: ACTIONS,
      view: () => [ROOM_ONE],
    });
  }

  it("gives a room granted to the whole audience ONE body", async () => {
    const engine = scopedWorld((room) => {
      room.contentsHidden();
      room.addZoneVisibleTo(1, 2, 3, 4);
    });

    const answered = await engine.viewsFor(AUDIENCE);

    expect(answered.bodies, "one grant, one body").toHaveLength(1);
    expect(answered.seats.map((seat) => (seat.refused ? -1 : seat.at))).toEqual(
      Array(AUDIENCE.length).fill(0),
    );
    expect(JSON.stringify(answered.bodies[0]), "and the contents are really in it").toContain(
      "token-one",
    );
  });

  it("gives a room granted to part of the audience one body per GROUP", async () => {
    const engine = scopedWorld((room) => {
      room.contentsHidden();
      room.addZoneVisibleTo(1, 2);
    });

    const answered = await engine.viewsFor(AUDIENCE);

    const heldBy = (player: string): number => {
      const seat = answered.seats.find((held) => held.player === player)!;
      if (seat.refused) throw new Error(`${player} was refused`);
      return seat.at;
    };
    expect(
      answered.bodies,
      `Two seats are granted this room and two are not, and the audience held ` +
        `${answered.bodies.length} distinct bodies. A count that follows the audience means ` +
        "each watcher is being told in bytes of its own.",
    ).toHaveLength(2);
    expect(heldBy("p1"), "the two granted seats hold one body").toBe(heldBy("p2"));
    expect(heldBy("p3"), "and the two ungranted seats hold another").toBe(heldBy("p4"));
    expect(heldBy("p1"), "which is not the same body").not.toBe(heldBy("p3"));
    expect(JSON.stringify(answered.bodies[heldBy("p1")]), "granted seats hold the contents")
      .toContain("token-one");
    expect(JSON.stringify(answered.bodies[heldBy("p3")]), "ungranted seats hold none")
      .not.toContain("token-one");
  });

  it("projects once per group rather than once per seat", async () => {
    const engine = scopedWorld((room) => {
      room.contentsHidden();
      room.addZoneVisibleTo(1, 2);
    });
    await engine.viewsFor(["p1"]);

    Room.serializations = 0;
    await engine.viewsFor(["p1"]);
    const alone = Room.serializations;

    Room.serializations = 0;
    const answered = await engine.viewsFor(AUDIENCE);
    const together = Room.serializations;

    expect(together, "one pass answers the whole audience").toBe(alone);
    expect(answered.seats.every((seat) => !seat.refused)).toBe(true);
  });

  it("refuses to group at all around an owner-only room", async () => {
    const engine = scopedWorld((room) => {
      room.setZoneVisibility("owner");
    });

    const answered = await engine.viewsFor(AUDIENCE);

    expect(answered.bodies, "one body per seat, because ownership is not in the state")
      .toHaveLength(AUDIENCE.length);
  });

  const roomIn = (node: unknown): ElementJSON | undefined => {
    if (typeof node !== "object" || node === null) return undefined;
    if ((node as ElementJSON).name === "room-one") return node as ElementJSON;
    return Object.values(node).map(roomIn).find((found) => found !== undefined);
  };

  it("sends a granted token nested below a hidden one inside the room, and nothing of the one between (#961)", async () => {
    const engine = scopedWorld((room) => {
      room.contentsHidden();
      room.create(Token, "nested-crate").create(Token, "nested-gem").addVisibleTo(1);
    });

    const answered = await engine.viewsFor(["p1", "p2"]);

    const bodyOf = (player: string) => {
      const seat = answered.seats.find((held) => held.player === player)!;
      if (seat.refused) throw new Error(`${player} was refused`);
      return answered.bodies[seat.at];
    };
    expect(roomIn(bodyOf("p1"))!.children!.map((child) => child.name)).toEqual(["nested-gem"]);
    expect(JSON.stringify(bodyOf("p1"))).not.toContain("nested-crate");
    expect(roomIn(bodyOf("p2"))!.children).toBeUndefined();
  });

  it("puts a nested grant after a count-only room's placeholders, which still number its own children (#961)", async () => {
    const engine = scopedWorld((room) => {
      room.contentsCountOnly();
      room.create(Token, "nested-crate").create(Token, "nested-gem").addVisibleTo(1);
    });

    const answered = await engine.viewsFor(["p1"]);

    const seat = answered.seats[0]!;
    if (seat.refused) throw new Error("p1 was refused");
    const room = roomIn(seatView(answered.bodies[seat.at], seat.placeholders))!;
    expect(room.childCount).toBe(2);
    expect(room.children!.map((child) => child.name)).toEqual([undefined, undefined, "nested-gem"]);
    expect(room.children!.slice(0, 2).every((child) => child.id < 0)).toBe(true);
  });

  it("tells no seat who else was granted the room", async () => {
    const engine = scopedWorld((room) => {
      room.contentsHidden();
      room.addZoneVisibleTo(1, 2);
    });

    const answered = await engine.viewsFor(AUDIENCE);

    for (const body of answered.bodies) {
      const bytes = JSON.stringify(body);
      expect(bytes.includes("addPlayers")).toBe(false);
      expect(bytes.includes("exceptPlayers")).toBe(false);
    }
  });
});

describe("#1170: a command cannot move a partition root", () => {
  const nestRoom = worldAction<WorldFixtureGame>("nestRoom")
    .needs(() => [ROOM_ONE, ROOM_TWO])
    .execute((_args, ctx) => {
      ctx.game.room("room-one").reparent(ctx.game.room("room-two"));
    });
  const pocketRoom = worldAction<WorldFixtureGame>("pocketRoom")
    .needs(() => [ROOM_ONE])
    .execute((_args, ctx) => {
      ctx.game.room("room-one").reparent(ctx.player);
    });
  const emptyRoom = worldAction<WorldFixtureGame>("emptyRoom")
    .needs(() => [ROOM_ONE, ROOM_TWO])
    .execute((_args, ctx) => {
      for (const token of ctx.game.room("room-one").all(Token)) token.putInto(ctx.game.room("room-two"));
    });

  function rootMoveEngine(stored = genesis()): BoardSmithWorldEngine {
    return new BoardSmithWorldEngine({
      game: newWorldGame(),
      seats: new Map([["player-a", 1]]),
      store: new CountingStore(stored),
      actions: [nestRoom, pocketRoom, emptyRoom],
      view: () => [ROOM_ONE, ROOM_TWO],
    });
  }

  const topLevelRooms = (state: ElementJSON): string[] =>
    (state.children ?? []).filter((child) => child.className === "Room").map((child) => child.name!);

  it.each(["nestRoom", "pocketRoom"])("%s is refused as a game-owned rules error that says what to do", async (name) => {
    const stored = genesis();
    const engine = rootMoveEngine(stored);

    const refusal = await engine
      .applyCommand("player-a", { name, args: {} }, STAMP)
      .then(() => null, (error: unknown) => error);

    expect(refusal).toBeInstanceOf(WorldRefusal);
    expect(refusal).toMatchObject({ code: "rules-error", owner: "game" });
    expect((refusal as Error).message).toMatch(
      /"room-one" \(id: \d+\) is a world partition root, and a partition's root must stay directly under the game\. Move what is inside it instead/,
    );
    const view = (await viewOne(engine, "player-a")) as { state: ElementJSON };
    expect(topLevelRooms(view.state)).toEqual(["room-one", "room-two"]);
    const written = await engine.serializePartitions([ROOM_ONE, ROOM_TWO]);
    for (const name of [ROOM_ONE, ROOM_TWO]) expect(JSON.parse(written[name]!)).toEqual(stored.get(name)!.json);
  });

  it("still moves what is inside a partition root", async () => {
    const engine = rootMoveEngine();

    await engine.applyCommand("player-a", { name: "emptyRoom", args: {} }, STAMP);

    const view = (await viewOne(engine, "player-a")) as { state: ElementJSON };
    const tokensIn = (room: string) =>
      view.state.children?.find((child) => child.name === room)?.children?.map((child) => child.name) ?? [];
    expect(tokensIn("room-one")).toEqual([]);
    expect(tokensIn("room-two")).toEqual(["token-two", "token-one"]);
  });
});

describe("#1221: finding an element's partition reaches nothing", () => {
  const partitionOf = (engine: BoardSmithWorldEngine, element: GameElement): string =>
    (engine as unknown as { partitionOf(element: GameElement): string }).partitionOf(element);

  it("names a live card's partition outside a read and marks no partition reached", () => {
    const engine = genesisEngine();
    const game = (engine as unknown as { game: Game }).game;
    const token = game.first(Token, "token-one")!;
    game._ctx._reachedPartitions!.partitions.clear();

    expect(partitionOf(engine, token)).toBe(ROOM_ONE);
    expect([...game._ctx._reachedPartitions!.partitions]).toEqual([]);
  });

  it("names a projected card's partition outside a read", () => {
    const engine = genesisEngine();
    const game = (engine as unknown as { game: Game }).game;

    expect(partitionOf(engine, readOnlyScope()(game.first(Token, "token-one")!))).toBe(ROOM_ONE);
  });
});
