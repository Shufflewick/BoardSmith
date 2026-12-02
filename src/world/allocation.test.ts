import { describe, expect, it } from "vitest";
import { Game, Space, type GameElement, type GameOptions } from "../engine/index.js";
import { createWorld, worldIdAllocationOf, type WorldRunnerOptions } from "./definition.js";
import { worldAction } from "./action.js";
import { WorldRefusal, ownerOf } from "./refusals.js";
import type { StoredPartition } from "./contract.js";
import { worldElementIds } from "../engine/element/element-ids.js";
import { TEST_WORLD_ELEMENT_ID_KEY } from "../engine/element/world-element-id-key.test-helper.js";
import { leaveNothing } from "./departure.test-helper.js";

const arrival = (now: number) => ({ kind: "arrival", now }) as const;


class Room extends Space<Demo> {}

class Demo extends Game<Demo> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Room]);
  }
}

const ROOMS = ["a", "b", "c", "d", "e"] as const;

const idOf = (record: StoredPartition): number => (record.json as { id: number }).id;

const cursorOf = (id: number): number => worldElementIds(TEST_WORLD_ELEMENT_ID_KEY).cursorOf(id);

const readA = worldAction<Demo>("read-a")
  .needs(() => ["a"])
  .execute(() => {});

const readBoth = worldAction<Demo>("read-both")
  .needs(() => ["c", "dynamic"])
  .execute(() => {});

const definition = {
  gameClass: Demo,
  gameType: "demo",
  world: {
    maxPlayers: 1,
    actions: [readA, readBoth, leaveNothing],
    vacate: "leave",
    genesis: (game: Game) =>
      Object.fromEntries(ROOMS.map((name) => [name, game.create(Room, name)])) as Record<
        string,
        GameElement
      >,
    createPartition: (game: Game, name: string) =>
      name === "dynamic" ? (game.create(Room, name) as GameElement) : undefined,
    view: () => ["a"],
  },
} as WorldRunnerOptions["definition"];

function options(overrides: Partial<WorldRunnerOptions> = {}): WorldRunnerOptions {
  return {
    definition,
    seed: "ids",
    seats: new Map([["p1", 1]]),
    elementIdKey: TEST_WORLD_ELEMENT_ID_KEY,
    ...overrides,
  };
}

async function storedWorld() {
  const born = createWorld(options()).runner;
  const genesis = await born.genesis();
  return genesis;
}

const READ_A = { name: "read-a", args: {} } as const;

async function hostHoldingStamp(nextElementId: number) {
  const runner = createWorld(options({ nextElementId })).runner;
  await runner.declare(READ_A, "p1", {}, arrival(1_000), { declaredActivity: [], declaredNotices: [] });
  return runner;
}

async function staleStampProved() {
  const genesis = await storedWorld();
  const stale = await hostHoldingStamp(1_000_001);
  const refusal = await stale
    .declare(READ_A, "p1", { c: genesis.partitions.c! }, arrival(1_000), { declaredActivity: [], declaredNotices: [] })
    .catch((error: unknown) => error);
  return { genesis, stale, refusal };
}

async function hostHoldingA(genesis: Awaited<ReturnType<typeof storedWorld>>) {
  const runner = await hostHoldingStamp(genesis.nextElementId);
  await runner.declare(READ_A, "p1", { a: genesis.partitions.a! }, arrival(1_000), { declaredActivity: [], declaredNotices: [] });
  return runner;
}

describe("#377 — a world's id allocation is durable, not derived from what is resident", () => {
  it("reports the stamp a host must persist alongside genesis", async () => {
    const genesis = await storedWorld();

    const cursors = ROOMS.map((name) => cursorOf(idOf(genesis.partitions[name]!)));
    expect(cursors).toEqual([1_000_000, 1_000_001, 1_000_002, 1_000_003, 1_000_004]);
    expect(genesis.nextElementId).toBeGreaterThan(Math.max(...cursors));
  });

  it("mints a cold on-demand root OUTSIDE every stored root's identity", async () => {
    const genesis = await storedWorld();

    const cold = await hostHoldingA(genesis);

    const made = await cold.createPartition("dynamic");

    const storedIds = ROOMS.map((name) => idOf(genesis.partitions[name]!));
    expect(storedIds).not.toContain(idOf(made!.partition));
    expect(made!.nextElementId).toBeGreaterThan(genesis.nextElementId);
  });

  it("lets a later command load the created root beside the stored ones", async () => {
    const genesis = await storedWorld();
    const cold = await hostHoldingA(genesis);
    await cold.createPartition("dynamic");

    await expect(
      cold.declare({ name: "read-both", args: {} }, "p1", { c: genesis.partitions.c! }, arrival(1_000), { declaredActivity: [], declaredNotices: [] }),
    ).resolves.toBeDefined();
  });

  it("carries the stamp forward across a THIRD host, which mints again", async () => {
    const genesis = await storedWorld();
    const second = createWorld(options({ nextElementId: genesis.nextElementId })).runner;
    const first = await second.createPartition("dynamic");

    const third = createWorld(options({ nextElementId: first!.nextElementId })).runner;
    const again = await third.createPartition("dynamic");

    expect(idOf(again!.partition)).not.toBe(idOf(first!.partition));
  });

  it("answers a second ask for a resident created root from residency, minting nothing (#218)", async () => {
    const genesis = await storedWorld();
    const host = createWorld(options({ nextElementId: genesis.nextElementId })).runner;
    const first = await host.createPartition("dynamic");

    const again = await host.createPartition("dynamic");

    expect(idOf(again!.partition)).toBe(idOf(first!.partition));
    expect(again!.nextElementId).toBe(first!.nextElementId);
  });

  it("REFUSES a cold mint from a host that declared no stamp at all", async () => {
    const cold = createWorld(options()).runner;

    await expect(cold.createPartition("dynamic")).rejects.toThrow(WorldRefusal);
    await expect(cold.createPartition("dynamic")).rejects.toThrow(/nextElementId/);
  });

  it("still mints on the instance that ran genesis, which owns the counter", async () => {
    const born = createWorld(options()).runner;
    const genesis = await born.genesis();

    const made = await born.createPartition("dynamic");

    expect(cursorOf(idOf(made!.partition))).toBeGreaterThan(
      Math.max(...ROOMS.map((name) => cursorOf(idOf(genesis.partitions[name]!)))),
    );
  });

  it("REFUSES a stamp that stands below an id the world has already stored", async () => {
    const genesis = await storedWorld();
    const stale = await hostHoldingStamp(1_000_001);

    await expect(
      stale.declare(READ_A, "p1", { c: genesis.partitions.c! }, arrival(1_000), { declaredActivity: [], declaredNotices: [] }),
    ).rejects.toThrow(/nextElementId/);
  });

  it("calls a stale stamp the PLATFORM's fault, so the ladder can park on it (#224)", async () => {
    const { refusal } = await staleStampProved();

    expect(refusal).toBeInstanceOf(WorldRefusal);
    expect((refusal as WorldRefusal).code).toBe("allocation-stale");
    expect(ownerOf(refusal)).toBe("platform");
    expect((refusal as WorldRefusal).message).toMatch(/host defect/);
    expect((refusal as WorldRefusal).message).not.toMatch(/worldIdAllocationOf/);
  });

  it("STOPS the runner once a stale stamp is proved, so nothing mints over a stored id (#540)", async () => {
    const { genesis, stale, refusal: proof } = await staleStampProved();
    expect((proof as WorldRefusal).code).toBe("allocation-stale");

    await expect(stale.createPartition("dynamic")).rejects.toBe(proof);
    await expect(
      stale.declare(READ_A, "p1", { a: genesis.partitions.a! }, arrival(1_000), { declaredActivity: [], declaredNotices: [] }),
    ).rejects.toBe(proof);
    await expect(stale.viewsFor(["p1"])).rejects.toBe(proof);
    await expect(stale.serialize(["a"])).rejects.toBe(proof);
  });

  it("does not call an id clash a stale stamp because of what the room is named (#793)", async () => {
    const genesis = await storedWorld();
    const host = await hostHoldingA(genesis);
    const a = genesis.partitions.a!;
    const twin = { ...a, json: { ...(a.json as object), name: "id allocation stamp" } };

    const refusal = await host
      .declare(READ_A, "p1", { c: twin }, arrival(1_000), { declaredActivity: [], declaredNotices: [] })
      .catch((error: unknown) => error);

    expect((refusal as Error).message).toMatch(/already resident/);
    expect(refusal).not.toBeInstanceOf(WorldRefusal);
  });

  it("derives the stamp a world's stored bytes call for", async () => {
    const genesis = await storedWorld();
    const records: StoredPartition[] = ROOMS.map((name) => genesis.partitions[name]!);

    const repaired = worldIdAllocationOf(records, TEST_WORLD_ELEMENT_ID_KEY);

    expect(repaired).toBe(genesis.nextElementId);
    const cold = createWorld(options({ nextElementId: repaired })).runner;
    const made = await cold.createPartition("dynamic");
    expect(ROOMS.map((name) => idOf(genesis.partitions[name]!))).not.toContain(
      idOf(made!.partition),
    );
  });
});

describe("#224 — a checkpoint carries the stamp of the ids its command minted", () => {
  const fill = worldAction<Demo>("fill")
    .needs(() => ["a"])
    .execute((_a, ctx) => {
      const room = ctx.game.first(Room, "a")!;
      for (let i = 0; i < 5; i += 1) room.create(Room, `thing-${i}`);
    });

  const grownDefinition = {
    ...definition,
    world: { ...definition.world, actions: [readA, readBoth, fill, leaveNothing] },
  } as WorldRunnerOptions["definition"];

  const grown = (overrides: Partial<WorldRunnerOptions> = {}): WorldRunnerOptions => ({
    ...options(overrides),
    definition: grownDefinition,
  });

  async function afterGrowth() {
    const born = createWorld(grown()).runner;
    const genesis = await born.genesis();

    const host = createWorld(grown({ nextElementId: genesis.nextElementId })).runner;
    await host.declare({ name: "fill", args: {} }, "p1", {}, arrival(1_000), { declaredActivity: [], declaredNotices: [] });
    await host.declare({ name: "fill", args: {} }, "p1", { a: genesis.partitions.a! }, arrival(1_000), { declaredActivity: [], declaredNotices: [] });
    const result = await host.apply({
      player: "p1",
      command: { name: "fill", args: {} },
      timing: null,
      arrivedAt: 1_000,
      allowance: { unkeyed: 0, keys: [], worldPending: 0 },
      presence: [1],
      activity: null,
      declaredActivity: [],
      declaredNotices: [],
    });

    return { genesis, checkpoint: await host.serialize([...result.dirty]) };
  }

  it("reports a stamp above every id the command minted", async () => {
    const { genesis, checkpoint } = await afterGrowth();

    expect(checkpoint.partitions.a).toBeDefined();
    expect(checkpoint.nextElementId).toBeGreaterThan(genesis.nextElementId);
  });

  it("lets a fresh runner adopt the partition the checkpoint wrote", async () => {
    const { genesis, checkpoint } = await afterGrowth();
    const stored: StoredPartition = {
      parentId: genesis.partitions.a!.parentId,
      json: JSON.parse(checkpoint.partitions.a!),
    };

    const fresh = createWorld(grown({ nextElementId: checkpoint.nextElementId })).runner;
    await fresh.declare({ name: "read-a", args: {} }, "p1", {}, arrival(2_000), { declaredActivity: [], declaredNotices: [] });

    await expect(
      fresh.declare({ name: "read-a", args: {} }, "p1", { a: stored }, arrival(2_000), { declaredActivity: [], declaredNotices: [] }),
    ).resolves.toBeDefined();
  });

  it("mints an on-demand root outside the ids that command minted", async () => {
    const { checkpoint } = await afterGrowth();
    const storedIds = new Set<number>();
    const walk = (node: { id?: number; children?: unknown[] }) => {
      if (typeof node.id === "number") storedIds.add(node.id);
      for (const child of node.children ?? []) walk(child as { id?: number; children?: unknown[] });
    };
    walk(JSON.parse(checkpoint.partitions.a!));

    const cold = createWorld(grown({ nextElementId: checkpoint.nextElementId })).runner;
    const made = await cold.createPartition("dynamic");

    expect(storedIds.has(idOf(made!.partition))).toBe(false);
  });
});
