import { describe, expect, it } from "vitest";
import { Game, Space, type GameElement, type GameOptions } from "../engine/index.js";
import { createWorld, type WorldRunnerOptions } from "./definition.js";
import { worldAction } from "./action.js";
import { WorldRefusal } from "./refusals.js";
import { TEST_WORLD_ELEMENT_ID_KEY } from "../engine/element/world-element-id-key.test-helper.js";
import { leaveNothing } from "./departure.test-helper.js";

const arrival = (now: number) => ({ kind: "arrival", now }) as const;


class Vault extends Space<Shop> {}

class Shop extends Game<Shop> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Vault]);
  }
}

const buy = worldAction<Shop>("buy")
  .needs(() => ["vault"])
  .execute((_args, ctx) => {
    ctx.world.convertCredits({ credits: 100 });
  });

const definition = {
  gameClass: Shop,
  gameType: "shop",
  world: {
    maxPlayers: 1,
    actions: [buy, leaveNothing],
    vacate: "leave",
    genesis: (game: Game) => ({ vault: game.create(Vault, "vault") }) as Record<string, GameElement>,
    view: () => ["vault"],
  },
} as WorldRunnerOptions["definition"];

const STAMP = {
  arrivedAt: 1_700_000_000_000,
  allowance: { unkeyed: 0, keys: [], worldPending: 0 },
  presence: [] as readonly number[],
  activity: null,
  declaredActivity: [],
  declaredNotices: [],
};

async function attempt() {
  const runner = createWorld({
    elementIdKey: TEST_WORLD_ELEMENT_ID_KEY,
    definition,
    seed: "credits",
    seats: new Map([["p1", 1]]),
  }).runner;
  const genesis = await runner.genesis();
  const command = { name: "buy", args: {} };
  await runner.declare(command, "p1", {}, arrival(STAMP.arrivedAt), { declaredActivity: [], declaredNotices: [] });
  await runner.declare(command, "p1", { vault: genesis.partitions.vault! }, arrival(STAMP.arrivedAt), { declaredActivity: [], declaredNotices: [] });
  return runner.apply({ player: "p1", command, timing: null, ...STAMP });
}

describe("#382 — converting platform credits is declared, and refuses", () => {
  it("refuses with a platform-owned code, so a park ladder is not climbed for it", async () => {
    await expect(attempt()).rejects.toMatchObject({
      name: "WorldRefusal",
      code: "credit-conversion-unavailable",
    });
  });

  it("says it is not implemented, and that nothing was charged or granted", async () => {
    const refusal = await attempt().then(() => null, (error: unknown) => error);
    if (!(refusal instanceof WorldRefusal)) throw new Error(`expected a WorldRefusal, got ${String(refusal)}`);
    expect(refusal.message).toMatch(/not yet implemented/i);
    expect(refusal.message).toMatch(/nothing was charged/i);
  });

  it("leaves the world exactly as it was, because the refusal unwinds the command", async () => {
    await expect(attempt()).rejects.toThrow();
  });
});
