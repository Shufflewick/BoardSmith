import { describe, expect, it } from "vitest";
import { Game, Space, type GameElement, type GameOptions } from "../engine/index.js";
import { createWorld } from "./definition.js";
import { settleDeclaration } from "./declaration.js";
import type { StoredPartition } from "./contract.js";
import type { WorldResidency } from "./engine.js";
import type { WorldRunnerHandle, WorldViewRefusal } from "./runner.js";
import { storedWorld, worldOptions } from "./stored-world.test-helper.js";
import { leaveNothing } from "./departure.test-helper.js";

class Room extends Space<Hall> {}

class Hall extends Game<Hall> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Room]);
  }
}

let withIndex: Record<number, readonly string[]> = {};
const GROWS = ["lobby", "index", "room"];
let viewCalls = 0;

const definition = {
  gameClass: Hall,
  gameType: "hall",
  world: {
    maxPlayers: 2,
    actions: [leaveNothing],
    vacate: "leave",
    genesis: (game: Game) =>
      ({
        lobby: game.create(Room, "lobby"),
        index: game.create(Room, "index"),
        room: game.create(Room, "room"),
      }) as Record<string, GameElement>,
    view: (seat: number, world: WorldResidency) => {
      viewCalls += 1;
      return world.partition("index") === undefined ? ["lobby", "index"] : withIndex[seat]!;
    },
  },
} as Parameters<typeof worldOptions>[0];

async function coldWorld(): Promise<{ runner: WorldRunnerHandle; rows: Record<string, StoredPartition> }> {
  const { rows, nextElementId } = await storedWorld(definition, "view-never-shrinks");
  const runner = createWorld({
    ...worldOptions(definition, "view-never-shrinks", nextElementId),
    seats: new Map([
      ["p1", 1],
      ["p2", 2],
    ]),
  }).runner;
  return { runner, rows };
}

async function look(
  runner: WorldRunnerHandle,
  rows: Record<string, StoredPartition>,
  players: readonly string[],
): Promise<{ declined: Readonly<Record<string, WorldViewRefusal>>; projected: readonly string[] }> {
  let declined: Readonly<Record<string, WorldViewRefusal>> = {};
  await settleDeclaration(
    async (supplied) => {
      const declared = await runner.declareViews(players, supplied);
      declined = declared.refused;
      return declared.needs;
    },
    async (name) => rows[name]!,
    "the fixture's `world.view`",
  );
  const { of } = await runner.viewsFor(players.filter((player) => declined[player] === undefined));
  return { declined, projected: Object.keys(of) };
}

describe("#936: a view names more as more is loaded, never fewer", () => {
  it("refuses a view that drops a name once more is loaded, naming the partition", async () => {
    withIndex = { 1: ["room"], 2: GROWS };
    const { runner, rows } = await coldWorld();

    const { declined, projected } = await look(runner, rows, ["p1", "p2"]);

    expect(projected).toEqual(["p2"]);
    expect(declined.p1?.code).toBe("view-dropped-partition");
    expect(declined.p1?.message).toContain('named "lobby" and "index"');
    expect(declined.p1?.message).toContain("dropped them");
    expect(declined.p1?.message).toMatch(/keep naming/i);
  });

  it("says \"it\" when a view drops one partition", async () => {
    withIndex = { 1: ["index", "room"], 2: GROWS };
    const { runner, rows } = await coldWorld();

    const { declined } = await look(runner, rows, ["p1"]);

    expect(declined.p1?.message).toContain('named "lobby" in one round of a look and dropped it');
    expect(declined.p1?.message).toContain('Keep naming "lobby"');
  });

  it("settles a view that only grows, and refuses nobody", async () => {
    withIndex = { 1: GROWS, 2: GROWS };
    const { runner, rows } = await coldWorld();

    const { declined, projected } = await look(runner, rows, ["p1", "p2"]);

    expect(declined).toEqual({});
    expect(projected).toEqual(["p1", "p2"]);
  });

  it("runs no extra view once settled: one declaration round and one projection per seat", async () => {
    withIndex = { 1: GROWS, 2: GROWS };
    const { runner, rows } = await coldWorld();
    await look(runner, rows, ["p1", "p2"]);

    viewCalls = 0;
    await look(runner, rows, ["p1", "p2"]);
    expect(viewCalls).toBe(4);
  });

  it("runs no extra view while loading either: one per seat per round, plus the projection", async () => {
    withIndex = { 1: GROWS, 2: GROWS };
    const { runner, rows } = await coldWorld();

    viewCalls = 0;
    await look(runner, rows, ["p1", "p2"]);
    // Rounds: lobby+index, then room, then nothing new; then the projection.
    expect(viewCalls).toBe(8);
  });

  it("asks afresh on the next look, so a view that moved between looks is not refused", async () => {
    withIndex = { 1: GROWS, 2: GROWS };
    const { runner, rows } = await coldWorld();
    await look(runner, rows, ["p1"]);

    withIndex = { 1: ["room"], 2: GROWS };
    const { declined, projected } = await look(runner, rows, ["p1"]);
    expect(declined).toEqual({});
    expect(projected).toEqual(["p1"]);
  });

  it("forgets a look cut short, so the next look is not judged against it", async () => {
    withIndex = { 1: GROWS, 2: GROWS };
    const { runner, rows } = await coldWorld();
    await expect(
      settleDeclaration(
        async (supplied) => (await runner.declareViews(["p1"], supplied)).needs,
        async (name) => {
          if (name === "room") throw new Error("the store is unreachable");
          return rows[name]!;
        },
        "the fixture's `world.view`",
      ),
    ).rejects.toThrow("unreachable");

    withIndex = { 1: ["index"], 2: GROWS };
    const { declined, projected } = await look(runner, rows, ["p1"]);
    expect(declined).toEqual({});
    expect(projected).toEqual(["p1"]);
  });
});
