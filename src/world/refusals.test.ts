import { describe, expect, it } from "vitest";
import {
  WORLD_REFUSALS,
  WorldRefusal,
  ownerOf,
  worldRefusal,
  worldStateUnreadable,
  worldStorageUnavailable,
  type WorldRefusalCode,
} from "./refusals.js";
import { createInlinedPartitionStore, createWorldRunner } from "./runner.js";
import { Game, Player, Space } from "../engine/index.js";
import type { ActionDefinition, GameOptions } from "../engine/index.js";
import { BoardSmithWorldEngine } from "./engine.js";
import { worldAction, worldClockAction } from "./action.js";
import { planSchedules } from "./schedule-api.js";
import { worldBudgets } from "./budgets.js";
import { TEST_WORLD_ELEMENT_ID_KEY } from "../engine/element/world-element-id-key.test-helper.js";

const arrival = (now: number) => ({ kind: "arrival", now }) as const;


const BUDGETS = worldBudgets();
const WORLD_MAX_UNKEYED_PENDING_PER_PLAYER = BUDGETS.maxUnkeyedPendingPerPlayer;

const CODES = Object.keys(WORLD_REFUSALS) as WorldRefusalCode[];

class Room extends Space<RefusalWorld> {}
class RefusalWorld extends Game<RefusalWorld, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Room]);
  }
}

function engineWith(actions: readonly ActionDefinition[]): BoardSmithWorldEngine {
  return new BoardSmithWorldEngine({
    game: new RefusalWorld({ playerCount: 2, seed: "refusals", worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY }),
    seats: new Map([["p1", 1]]),
    store: createInlinedPartitionStore(),
    actions,
    view: () => [],
  });
}

describe("#37 item 5 — the world refusal taxonomy", () => {
  it("gives every refusal an owner and a stated reason", () => {
    for (const code of CODES) {
      const entry = WORLD_REFUSALS[code];
      expect(["caller", "game", "platform", "infrastructure"]).toContain(entry.owner);
      expect(entry.why.length, `${code} has no stated reason`).toBeGreaterThan(20);
    }
  });

  it("carries the owner on the error, so a catcher never parses prose", () => {
    const refusal = worldRefusal("partition-not-resident", "nope");
    expect(refusal).toBeInstanceOf(Error);
    expect(refusal.code).toBe("partition-not-resident");
    expect(refusal.owner).toBe("platform");
  });

  it("treats an UNCLASSIFIED throw as the game's, which is the safe default", () => {
    expect(ownerOf(new Error("something else"))).toBe("game");
    expect(ownerOf("not even an error")).toBe("game");
    expect(ownerOf(worldRefusal("partition-not-resident", "x"))).toBe("platform");
  });

  it("classifies a bad action name as the CALLER's, so one client cannot park a world", () => {
    expect(WORLD_REFUSALS["unknown-command"].owner).toBe("caller");
    expect(WORLD_REFUSALS["unknown-player"].owner).toBe("caller");
    expect(WORLD_REFUSALS["world-full"].owner).toBe("caller");
    expect(WORLD_REFUSALS["seat-conflict"].owner).toBe("caller");
  });

  it("states the producer `world-full` can still have, not the retired one", () => {
    const why = WORLD_REFUSALS["world-full"].why;
    expect(why, "the retired cause must not be named as this refusal's producer").not.toMatch(
      /membership cap/i,
    );
    expect(why, "the producer that is left is a stored player count").toMatch(
      /stored player count/i,
    );
    expect(why, "and the sentence a player reads is raised there").toContain(
      "assertSeatWithinWorld",
    );
  });

  it("classifies a bundle's own mistakes as the GAME's, so they dead-letter", () => {
    for (const code of [
      "undeclared-partition",
      "schedule-cap",
      "invalid-schedule-delay",
      "invalid-partition-name",
      "partition-too-large",
      "partition-missing",
      "invalid-world-action",
      "not-in-a-world",
    ] as const) {
      expect(WORLD_REFUSALS[code].owner, code).toBe("game");
    }
  });

  it("classifies store disagreements as the PLATFORM's, so they can park", () => {
    for (const code of [
      "partition-not-resident",
      "partition-vanished",
      "checkpoint-unknown-partition",
    ] as const) {
      expect(WORLD_REFUSALS[code].owner, code).toBe("platform");
    }
  });

  it("the world raises a CLASSIFIED refusal for an unknown action", async () => {
    const runner = createWorldRunner(engineWith([]), createInlinedPartitionStore());

    try {
      await runner.declare({ name: "nope", args: {} }, "p1", {}, arrival(0), { declaredActivity: [], declaredNotices: [] });
      expect.unreachable("declare accepted an action this world does not have");
    } catch (error) {
      expect(error).toBeInstanceOf(WorldRefusal);
      expect((error as WorldRefusal).code).toBe("unknown-command");
      expect(ownerOf(error)).toBe("caller");
    }
  });

  it("refuses a player who reaches for the CLOCK'S OWN action (#120)", async () => {
    const settle = worldClockAction<RefusalWorld>("settle")
      .needs(() => [])
      .execute(() => {});
    const runner = createWorldRunner(
      engineWith([settle]),
      createInlinedPartitionStore(),
    );

    expect(
      await runner.declare(
        { name: "settle", args: {} },
        null,
        {},
        { kind: "scheduled", timing: { due: 0, missedCount: 0 } },
        { declaredActivity: [], declaredNotices: [] },
      ),
    ).toEqual({
      partitions: [],
      seats: [],
      noticeBoxes: [],
    });

    try {
      await runner.declare({ name: "settle", args: {} }, "p1", {}, arrival(0), { declaredActivity: [], declaredNotices: [] });
      expect.unreachable("declare accepted the clock's own action from a player");
    } catch (error) {
      expect(error).toBeInstanceOf(WorldRefusal);
      expect((error as WorldRefusal).code).toBe("clock-only-command");
      expect(ownerOf(error)).toBe("caller");
    }
  });

  it("refuses a bundle whose action cannot be bounded, when the world is BUILT (#169)", () => {
    const searching = worldAction<RefusalWorld>("searching")
      .needs(() => [])
      .chooseElement("anything", {} as never)
      .execute(() => {});

    try {
      engineWith([searching]);
      expect.unreachable("the engine built a world around an unbounded enumeration");
    } catch (error) {
      expect(error).toBeInstanceOf(WorldRefusal);
      expect((error as WorldRefusal).code).toBe("invalid-world-action");
      expect(ownerOf(error)).toBe("game");
    }
  });

  it("names the world an action needs, rather than reporting a TypeError (#169)", () => {
    const table = new RefusalWorld({ playerCount: 2, seed: "table" });
    // Uses .disabled(): a table's executor catches execute throws, but the availability check runs outside it.
    const tend = worldAction<RefusalWorld>("tend")
      .needs(() => [])
      .disabled(({ player }) => (player.seat === 99 ? "never" : false))
      .execute(() => {});
    table.registerAction(tend);

    try {
      table.performAction("tend", table.players[0]!, {});
      expect.unreachable("a world action ran on a table");
    } catch (error) {
      expect(error).toBeInstanceOf(WorldRefusal);
      expect((error as WorldRefusal).code).toBe("not-in-a-world");
      expect(ownerOf(error)).toBe("game");
    }
  });

  it("the schedule cap comes back classified, with #35's wording intact", () => {
    const result = planSchedules([{ delayMs: 1, action: "tick" }], {
      owner: "p1",
      arrivedAt: 0,
      nextSeq: 99,
      mintId: () => "new",
      budgets: BUDGETS,
      allowance: {
        unkeyed: WORLD_MAX_UNKEYED_PENDING_PER_PLAYER,
        keys: [],
        worldPending: WORLD_MAX_UNKEYED_PENDING_PER_PLAYER,
      },
      replaces: () => undefined,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal.code).toBe("schedule-cap");
    expect(result.refusal.owner).toBe("game");
    expect(result.refusal.message).toContain("give the schedule a KEY");
  });
});

describe("the owners a host's ladder reads", () => {
  it("classifies an unreachable bundle store as INFRASTRUCTURE, not the game's", () => {
    expect(WORLD_REFUSALS["bundle-store-unavailable"].owner).toBe("infrastructure");
    expect(ownerOf(worldRefusal("bundle-store-unavailable", "R2 is unreachable"))).toBe(
      "infrastructure",
    );
  });

  it("keeps the two PRE-HANDLER refusals that ARE deterministic on their own owners", () => {
    expect(WORLD_REFUSALS["bundle-not-a-world"].owner).toBe("game");
    expect(WORLD_REFUSALS["child-generations-exhausted"].owner).toBe("platform");
  });

});

describe("#257: a world whose stored state this worker cannot read", () => {
  it("is PLATFORM-owned, so the ladder parks rather than retries", () => {
    expect(WORLD_REFUSALS["world-state-unreadable"].owner).toBe("platform");
    expect(ownerOf(worldRefusal("world-state-unreadable", "x"))).toBe("platform");
  });

  it("settles park-and-drain in the table, rather than leaving it to each host", () => {
    const why = WORLD_REFUSALS["world-state-unreadable"].why;
    expect(why, "the table has to say whether such a world may still drain").toMatch(/drain/i);
    expect(why, "and whether the ladder may still park it").toMatch(/park/i);
  });

  it("names the key and both versions, and carries no stored contents", () => {
    const refusal = worldStateUnreadable({
      key: "conversation-ledger",
      storedVersion: 1,
      readableVersion: 3,
    });

    expect(refusal).toBeInstanceOf(WorldRefusal);
    expect(refusal.code).toBe("world-state-unreadable");
    expect(refusal.owner).toBe("platform");
    expect(refusal.message).toContain("conversation-ledger");
    expect(refusal.message).toContain("1");
    expect(refusal.message).toContain("3");
    expect(refusal.message).toMatch(/deploy/i);
    expect(refusal.message).toMatch(/clear/i);
    expect(refusal.message).toMatch(/retry|again/i);
  });

  it("says so plainly when the stored state carries no version stamp at all", () => {
    const refusal = worldStateUnreadable({
      key: "conversation-ledger",
      storedVersion: null,
      readableVersion: 1,
    });

    expect(refusal.message).toMatch(/no version/i);
    expect(refusal.message).not.toContain("null");
  });
});

describe("#580: a host whose own durable storage did not answer", () => {
  it("is INFRASTRUCTURE-owned, so it is never charged to the game", () => {
    expect(WORLD_REFUSALS["world-storage-unavailable"].owner).toBe("infrastructure");
    expect(ownerOf(worldStorageUnavailable({ operation: "write" }))).toBe("infrastructure");
  });

  it("tells a host to roll the work back rather than hold it, because the bundle may have applied", () => {
    const why = WORLD_REFUSALS["world-storage-unavailable"].why;
    expect(why).toMatch(/roll(ed|s)? back|rollback/i);
    expect(why).toContain("bundle-store-unavailable");
  });

  it("raises a fixed sentence that names the operation and carries nothing else", () => {
    const refusal = worldStorageUnavailable({ operation: "read" });

    expect(refusal).toBeInstanceOf(WorldRefusal);
    expect(refusal.code).toBe("world-storage-unavailable");
    expect(refusal.message).toMatch(/\bread\b/);
    expect(refusal.message).toMatch(/again/i);
    const sentences = (["read", "write", "delete", "list"] as const).map(
      (operation) => worldStorageUnavailable({ operation }).message.replace(
          new RegExp(`\\b${operation}\\b`, "g"),
          "<op>",
        ),
    );
    expect(new Set(sentences).size).toBe(1);
    expect(refusal.message).not.toMatch(/undefined|null|\[object/);
  });
});
