import { describe, expect, it } from "vitest";
import { Game, Piece, Player, Space } from "../engine/index.js";
import type { ElementJSON, GameOptions } from "../engine/index.js";
import { BoardSmithWorldEngine } from "./engine.js";
import { viewOne } from "./view-one.test-helper.js";
import { worldAction } from "./action.js";
import { worldBudgets } from "./budgets.js";
import type { StoredPartition, WorldPartitionSource } from "./contract.js";
import { applyThroughWalk } from "./village.test-helper.js";
import { TEST_WORLD_ELEMENT_ID_KEY } from "../engine/element/world-element-id-key.test-helper.js";

class Gps extends Piece<CampGame> {}

class Character extends Space<CampGame> {
  static override seatAttributes = {
    coordinates: (character: Character) => (character.first(Gps) ? character.cell : undefined),
  };

  cell = "AB-2";
}

class CampGame extends Game<CampGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    // Registered in the class constructor: world mode has no handler re-bind pass on adoption.
    this.registerElements([Character, Gps]);
  }

  characterOf(seat: number): Character {
    const found = this.first(Character, `character-${seat}`);
    if (!found) throw new Error(`no character resident for seat ${seat}`);
    return found;
  }
}

const characterPartition = (seat: number): string => `character:${seat}`;

function throughStorage(json: ElementJSON): ElementJSON {
  return JSON.parse(JSON.stringify(json)) as ElementJSON;
}

const steal = worldAction<CampGame>("steal")
  .needs(() => [characterPartition(1), characterPartition(2)])
  .execute((_args, ctx) => {
    const gps = ctx.game.characterOf(1).first(Gps);
    if (!gps) throw new Error("the fixture needs seat 1 carrying a GPS");
    gps.putInto(ctx.game.characterOf(2));
  });

function genesis(): Map<string, StoredPartition> {
  const game = new CampGame({ playerCount: 2, seed: "camp", worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
  const stored = new Map<string, StoredPartition>();
  for (const seat of [1, 2]) {
    const character = game.create(Character, `character-${seat}`);
    character.player = game.players[seat - 1];
    if (seat === 1) character.create(Gps, "gps");
    stored.set(characterPartition(seat), {
      parentId: game.id,
      json: throughStorage(character.toJSON()),
    });
  }
  return stored;
}

class MemoryStore implements WorldPartitionSource {
  constructor(private readonly stored: Map<string, StoredPartition>) {}
  async read(name: string): Promise<StoredPartition | undefined> {
    return this.stored.get(name);
  }
  forget(): void {}
}

function newCamp(): { engine: BoardSmithWorldEngine; game: CampGame } {
  const game = new CampGame({ playerCount: 2, seed: "camp", worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
  const engine = new BoardSmithWorldEngine({
    game,
    seats: new Map([
      ["p1", 1],
      ["p2", 2],
    ]),
    store: new MemoryStore(genesis()),
    actions: [steal],
    view: () => [characterPartition(1), characterPartition(2)],
    budgets: worldBudgets(),
  });
  return { engine, game };
}

function coordinatesIn(view: unknown, seat: number): unknown {
  const { state } = view as { state: ElementJSON };
  const node = state.children?.find((child) => child.name === `character-${seat}`);
  if (!node) throw new Error(`character-${seat} is missing from the view`);
  return node.attributes.coordinates;
}

describe("seatAttributes in a persistent world (#269)", () => {
  it("stops serving the gated value once another seat takes the gate away", async () => {
    const { engine } = newCamp();

    expect(coordinatesIn(await viewOne(engine, "p1"), 1)).toBe("AB-2");

    await applyThroughWalk(engine, "p2", { name: "steal", args: {} });

    expect(coordinatesIn(await viewOne(engine, "p1"), 1)).toBeUndefined();
    expect(coordinatesIn(await viewOne(engine, "p2"), 2)).toBe("AB-2");
  });

  it("keeps the derived value out of the bytes a partition is stored as", async () => {
    const { engine, game } = newCamp();
    await engine.hydrate([characterPartition(1)]);
    await viewOne(engine, "p1");

    const stored = game.characterOf(1).toJSON();
    expect(stored.attributes.coordinates).toBeUndefined();
    expect(stored.attributes.cell).toBe("AB-2");
  });
});
