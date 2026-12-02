import type { DeclaredNoticeBox } from "./notices.js";
import { expect } from "vitest";
import { Game, Player, Space, type ElementJSON, type GameOptions } from "../engine/index.js";
import { worldAction } from "./action.js";
import { BoardSmithWorldEngine } from "./engine.js";
import { worldBudgets, type WorldBudgets } from "./budgets.js";
import type { ActionDefinition } from "../engine/index.js";
import type {
  DeclaredSeatActivityStamp,
  StoredPartition,
  WorldPartitionSource,
} from "./contract.js";
import { TEST_WORLD_ELEMENT_ID_KEY } from "../engine/element/world-element-id-key.test-helper.js";

const arrival = (now: number) => ({ kind: "arrival", now }) as const;


export const SETTLERS = 6;

export const holdingPartition = (seat: number): string => `holding:${seat}`;

export const COMMONS = "commons";

export const STANDING_MAX = 8;

export const neighboursOf = (seat: number, settlers: number = SETTLERS): number[] => [
  seat === 1 ? settlers : seat - 1,
  seat === settlers ? 1 : seat + 1,
];

// These fields are read by each suite's actions, so a scan of this file alone reports them unused.
export class Holding extends Space<VillageFixture> {
  seat = 0;
  standing = 0;
  // fallow-ignore-next-line unused-class-member
  woodpile = 0;
}

export class Commons extends Space<VillageFixture> {
  // fallow-ignore-next-line unused-class-member
  embers = 0;
}

export class VillageFixture extends Game<VillageFixture, Player> {
  constructor(options: GameOptions) {
    super(options);
    // Registered in the class constructor: world mode has no handler re-bind pass on adoption.
    this.registerElements([Holding, Commons]);
  }

  holdingOf(seat: number): Holding {
    const found = this.first(Holding, `holding-${seat}`);
    if (!found) throw new Error(`no holding for seat ${seat}`);
    return found;
  }
}

export const STAMP = {
  now: 1_700_000_000_000,
  allowance: { unkeyed: 0, keys: [], worldPending: 0 },
  presence: [] as readonly number[],
  activity: { seat: 1, at: null, since: 1_700_000_000_000 },
  declaredActivity: [] as readonly DeclaredSeatActivityStamp[],
  declaredNotices: [] as readonly DeclaredNoticeBox[],
};

export const OFFER = {
  now: STAMP.now,
  presence: [] as readonly number[],
  activity: STAMP.activity,
};

function throughStorage(json: ElementJSON): ElementJSON {
  return JSON.parse(JSON.stringify(json)) as ElementJSON;
}

export function villageGenesis(settlers: number = SETTLERS): Map<string, StoredPartition> {
  const game = new VillageFixture({ playerCount: settlers, seed: "village", worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
  const commons = game.create(Commons, "commons");
  const stored = new Map<string, StoredPartition>([
    [COMMONS, { parentId: game.id, json: throughStorage(commons.toJSON()) }],
  ]);
  for (let seat = 1; seat <= settlers; seat++) {
    const holding = game.create(Holding, `holding-${seat}`, {
      seat,
      standing: STANDING_MAX - 1,
      woodpile: 1,
    });
    holding.player = game.players[seat - 1];
    stored.set(holdingPartition(seat), {
      parentId: game.id,
      json: throughStorage(holding.toJSON()),
    });
  }
  return stored;
}

export class CountingStore implements WorldPartitionSource {
  readonly reads: string[] = [];
  constructor(private readonly stored: Map<string, StoredPartition>) {}
  async read(name: string): Promise<StoredPartition | undefined> {
    this.reads.push(name);
    return this.stored.get(name);
  }
  forget(): void {}
}

export function newVillageEngine(
  actions: readonly ActionDefinition[],
  budgets: WorldBudgets = worldBudgets(),
  settlers: number = SETTLERS,
  vacate?: string,
): { engine: BoardSmithWorldEngine; store: CountingStore; game: VillageFixture } {
  const game = new VillageFixture({ playerCount: settlers, seed: "village", worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
  const store = new CountingStore(villageGenesis(settlers));
  const seats = new Map<string, number>();
  for (let seat = 1; seat <= settlers; seat++) seats.set(`p${seat}`, seat);
  const engine = new BoardSmithWorldEngine({
    game,
    seats,
    store,
    actions,
    view: (seat) => [COMMONS, holdingPartition(seat)],
    budgets,
    ...(vacate === undefined ? {} : { vacate }),
  });
  return { engine, store, game };
}

export async function applyThroughWalk(
  engine: BoardSmithWorldEngine,
  player: string,
  command: { name: string; args: Record<string, unknown> },
): ReturnType<BoardSmithWorldEngine["applyCommand"]> {
  for (;;) {
    const needs = engine.commandNeeds(player, command, arrival(STAMP.now), STAMP);
    if (needs.partitions.length === 0) break;
    await engine.hydrate(needs.partitions);
  }
  return engine.applyCommand(player, command, STAMP);
}

export async function fireThroughWalk(
  engine: BoardSmithWorldEngine,
  event: { name: string; args: Record<string, unknown> },
  timing: { readonly due: number; readonly missedCount: number },
): ReturnType<BoardSmithWorldEngine["onEvent"]> {
  for (;;) {
    const needs = engine.commandNeeds(null, event, { kind: "scheduled", timing }, { declaredActivity: [], declaredNotices: [] }).partitions;
    if (needs.length === 0) break;
    await engine.hydrate(needs);
  }
  return engine.onEvent(event, timing, {
    allowance: STAMP.allowance,
    presence: [],
    activity: null,
    declaredActivity: [],
    declaredNotices: [],
  });
}

export function expectBurnSettled(
  game: VillageFixture,
  result: Awaited<ReturnType<BoardSmithWorldEngine["onEvent"]>>,
  banked: number,
): void {
  expect(game.holdingOf(1).woodpile).toBe(0);
  expect(result.events).toEqual([
    { scope: COMMONS, payload: { embers: banked }, seats: [1, 2, 3, 4, 5, 6] },
  ]);
}

export async function expectDeclarationWriteRefused(engine: BoardSmithWorldEngine): Promise<void> {
  await engine.hydrate([holdingPartition(1)]);

  expect(() =>
    engine.commandNeeds("p1", { name: "writer", args: {} }, arrival(STAMP.now), { declaredActivity: [], declaredNotices: [] }).partitions,
  ).toThrow(/A read-only view of this world tried to write/);
}

export const declarationWriter = worldAction<VillageFixture>("writer")
  .needs(({ game, player }) => {
    game.holdingOf(player.seat).woodpile = 99;
    return [];
  })
  .execute(() => {});

// Hydrated first, because an element id is minted by adoption.
export async function holdingId(
  engine: BoardSmithWorldEngine,
  game: VillageFixture,
  seat: number,
): Promise<number> {
  await engine.hydrate([holdingPartition(seat)]);
  return game.holdingOf(seat).id;
}
