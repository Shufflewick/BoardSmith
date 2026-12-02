import { describe, expect, it } from "vitest";
import { Game, Player, Space, type GameOptions, type GameElement } from "../engine/index.js";
import {
  assertSeatWithinWorld,
  createWorld,
  readWorldDefinition,
  worldColorPalette,
  worldSeatCount,
  type WorldDefinition,
} from "./definition.js";
import { worldAction, worldClockAction } from "./action.js";
import { worldBudgets } from "./budgets.js";
import {
  WORLD_SCHEDULE_ACTION_MAX_BYTES,
  WORLD_SCHEDULE_ARGS_MAX_BYTES,
  WORLD_SCHEDULE_KEY_MAX_BYTES,
  type ScheduleArm,
} from "./schedule-api.js";
import { WorldRefusal } from "./refusals.js";
import { TEST_WORLD_ELEMENT_ID_KEY } from "../engine/element/world-element-id-key.test-helper.js";
import { worldElementIds } from "../engine/element/element-ids.js";

const arrival = (now: number) => ({ kind: "arrival", now }) as const;


class Yard extends Space<TinyWorld> {
  pokes = 0;
}
class TinyWorld extends Game<TinyWorld, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Yard]);
  }
}

const sweep = worldClockAction<TinyWorld>("sweep")
  .needs(() => [])
  .execute(() => {});

const bequeath = worldAction<TinyWorld>("bequeath")
  .chooseFrom("heir", { choices: () => ["north", "south"] })
  .needs(() => [])
  .execute(() => {});

const poke = worldAction<TinyWorld>("poke")
  .needs(() => ["yard:1"])
  .execute((_args, ctx) => {
    const yard = ctx.world.partition("yard:1") as Yard;
    yard.pokes += 1;
    ctx.world.emit("yard:1", { poked: true });
  });

function bundle(overrides: { world?: FixtureWorld } = {}) {
  const world: FixtureWorld = overrides.world ?? {
    maxPlayers: 2,
    genesis: (game) => ({ "yard:1": game.create(Yard, "yard") as GameElement }),
    view: () => ["yard:1"],
    actions: [poke],
  };
  return {
    gameClass: TinyWorld,
    gameType: "tiny-world",
    world: world.vacate === undefined ? { ...world, actions: [...world.actions, leave], vacate: "leave" } : world,
  } as Parameters<typeof createWorld>[0]["definition"];
}

type FixtureWorld = Omit<WorldDefinition, "vacate"> & { readonly vacate?: string };

const leave = worldAction<TinyWorld>("leave")
  .needs(() => [])
  .execute(() => {});

describe("readWorldDefinition — what a bundle must export", () => {
  it("returns the block a real world bundle exports", () => {
    const world = readWorldDefinition(bundle());
    expect(world.actions.map((action) => action.name)).toEqual(["poke", "leave"]);
    expect(typeof world.view).toBe("function");
  });

  it("REFUSES a bundle with no world.actions, naming what to export", () => {
    expect(() => readWorldDefinition({})).toThrow(/world: \{ actions, view \}/);
  });

  it("REFUSES a world block that declares no seats", () => {
    const noSeats = bundle({
      world: { actions: [poke], view: () => [] } as unknown as WorldDefinition,
    });
    expect(() => readWorldDefinition(noSeats)).toThrow(/world\.maxPlayers/);
  });

  it("REFUSES a bundle with no world.view, because a look would show nothing", () => {
    const noView = bundle({
      world: { maxPlayers: 2, actions: [poke] } as unknown as WorldDefinition,
    });
    expect(() => readWorldDefinition(noView)).toThrow(/declares no `view`/);
  });

  it("keeps a declared stateVersion, which is what the manifest is derived from", () => {
    const versioned = bundle({
      world: { maxPlayers: 2, actions: [poke], view: () => [], stateVersion: 3 },
    });
    expect(readWorldDefinition(versioned).stateVersion).toBe(3);
  });

  it("leaves an undeclared stateVersion undeclared, and the build writes the 0", () => {
    expect(readWorldDefinition(bundle()).stateVersion).toBeUndefined();
  });

  it("keeps a declared vacate, which is the verb a host runs on a departure", () => {
    const vacating = bundle({
      world: { maxPlayers: 2, actions: [poke], view: () => [], vacate: "poke" },
    });
    expect(readWorldDefinition(vacating).vacate).toBe("poke");
  });

  it("REFUSES a world that names no departure hook, saying what to declare (ShufflewickPub #813)", () => {
    const holdsForLife = { world: { maxPlayers: 2, actions: [poke], view: () => [] } as unknown as WorldDefinition };
    expect(() => readWorldDefinition(holdsForLife)).toThrow(
      expect.objectContaining({
        code: "bundle-not-a-world",
        message: expect.stringMatching(/declares no `vacate`.*vacate: "<verb>"/s),
      }),
    );
  });

  it("REFUSES a vacate no verb answers to, rather than holding chairs in silence", () => {
    const typo = bundle({
      world: { maxPlayers: 2, actions: [poke], view: () => [], vacate: "pokr" },
    });
    expect(() => readWorldDefinition(typo)).toThrow(/not an action in `world.actions`/);
  });

  it("REFUSES a SEATLESS vacate, which could not name the ground it must return", () => {
    const clock = bundle({
      world: { maxPlayers: 2, actions: [poke, sweep], view: () => [], vacate: "sweep" },
    });
    expect(() => readWorldDefinition(clock)).toThrow(/seatless/);
  });

  it("REFUSES a vacate that asks a question, because the player has already gone", () => {
    const asks = bundle({
      world: { maxPlayers: 2, actions: [poke, bequeath], view: () => [], vacate: "bequeath" },
    });
    expect(() => readWorldDefinition(asks)).toThrow(/nobody left to answer one/);
  });

  it("reports the verb from createWorld, which is where a host reads it", () => {
    const vacating = bundle({
      world: {
        maxPlayers: 2,
        genesis: (game) => ({ "yard:1": game.create(Yard, "yard") as GameElement }),
        view: () => ["yard:1"],
        actions: [poke],
        vacate: "poke",
      },
    });
    expect(createWorld({ elementIdKey: TEST_WORLD_ELEMENT_ID_KEY, definition: vacating, seed: "s", seats: new Map() }).vacate).toBe("poke");

  });

  it("hands back a declared referral block exactly as the bundle wrote it", () => {
    const referring = bundle({
      world: {
        maxPlayers: 2,
        actions: [poke, sweep],
        view: () => [],
        referral: { founding: "poke", onGrant: "sweep" },
      },
    });
    expect(readWorldDefinition(referring).referral).toEqual({
      founding: "poke",
      onGrant: "sweep",
    });
  });

  it("hands back a declared join-time verb too (#1583)", () => {
    const joining = bundle({
      world: {
        maxPlayers: 2,
        actions: [poke, sweep],
        view: () => [],
        referral: { founding: "poke", onGrant: "sweep", onJoin: "sweep" },
      },
    });
    expect(readWorldDefinition(joining).referral).toEqual({
      founding: "poke",
      onGrant: "sweep",
      onJoin: "sweep",
    });
  });

  it("leaves an undeclared referral undeclared, so no host attributes anything", () => {
    expect(readWorldDefinition(bundle()).referral).toBeUndefined();
  });

  it("does NOT check the two names, because whose reward it is, is the HOST's", () => {
    const unchecked = bundle({
      world: {
        maxPlayers: 2,
        actions: [poke],
        view: () => [],
        referral: { founding: "nosuch", onGrant: "alsonosuch" },
      },
    });
    expect(readWorldDefinition(unchecked).referral).toEqual({
      founding: "nosuch",
      onGrant: "alsonosuch",
    });
  });

  it.each([-1, 1.5, Number.NaN])(
    "REFUSES stateVersion %p, naming what a usable one is",
    (bad) => {
      const versioned = bundle({
        world: { maxPlayers: 2, actions: [poke], view: () => [], stateVersion: bad },
      });
      expect(() => readWorldDefinition(versioned)).toThrow(/whole number from 0 up/);
    },
  );

  it("classifies both refusals as the GAME's", () => {
    try {
      readWorldDefinition({});
      expect.unreachable("a bundle with no world block was accepted");
    } catch (error) {
      expect((error as WorldRefusal).code).toBe("bundle-not-a-world");
      expect((error as WorldRefusal).owner).toBe("game");
    }
  });
});

describe("worldSeatCount — the bundle's number, bounded by the host's", () => {
  const budgets = worldBudgets();

  it("takes the number the compiled rules declare", () => {
    expect(worldSeatCount({ maxPlayers: 40 }, budgets)).toBe(40);
  });

  it("REFUSES a bundle that declares no seats at all", () => {
    expect(() => worldSeatCount({}, budgets)).toThrow(/declares no maxPlayers/);
    expect(() => worldSeatCount({ maxPlayers: 0 }, budgets)).toThrow(/declares no maxPlayers/);
    expect(() => worldSeatCount({ maxPlayers: 2.5 }, budgets)).toThrow(/declares no maxPlayers/);
  });

  it("REFUSES a bundle past the HOST's ceiling, not a hardcoded one", () => {
    expect(() => worldSeatCount({ maxPlayers: 10_000_000 }, budgets)).toThrow(/500 players/);
  });

  it("lets a host that runs small worlds say so", () => {
    const laptop = worldBudgets({ maxPlayers: 4 });
    expect(worldSeatCount({ maxPlayers: 4 }, laptop)).toBe(4);
    expect(() => worldSeatCount({ maxPlayers: 5 }, laptop)).toThrow(/holds 4 players/);
  });
});

describe("assertSeatWithinWorld — a seat this world does not have", () => {
  it("admits every seat the world declares", () => {
    for (const seat of [1, 2, 3]) {
      expect(() => assertSeatWithinWorld("ada", seat, 3)).not.toThrow();
    }
  });

  it("REFUSES seat zero, a fraction, and one past the last chair", () => {
    for (const seat of [0, -1, 2.5, 4]) {
      expect(() => assertSeatWithinWorld("ada", seat, 3)).toThrow(/seats 1 through 3/);
    }
  });

  it("is CALLER-owned: one refused request says nothing about the world", () => {
    try {
      assertSeatWithinWorld("ada", 9, 3);
      expect.unreachable("a seat past the ceiling was admitted");
    } catch (error) {
      expect((error as WorldRefusal).code).toBe("world-full");
      expect((error as WorldRefusal).owner).toBe("caller");
    }
  });
});

describe("worldColorPalette — a distinct colour per seat past the default palette", () => {
  it("leaves a small world the real palette, with the names people recognise", () => {
    expect(worldColorPalette(8)).toBeUndefined();
  });

  it("gives a large world one colour per seat, deterministically", () => {
    const first = worldColorPalette(500)!;
    expect(first).toHaveLength(500);
    expect(new Set(first).size).toBe(500);
    expect(worldColorPalette(500)).toEqual(first);
    for (const hex of first) expect(hex).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe("createWorld — one construction, every host", () => {
  it("builds a world in WORLD MODE, because snapshot mode would resolve the wrong element", () => {
    // Not switchable later: in snapshot mode an element ref is a branch path, wrong once a partition is absent.
    const { seatCount } = createWorld({
      elementIdKey: TEST_WORLD_ELEMENT_ID_KEY,
      definition: bundle(),
      seed: "s",
      seats: new Map([["p1", 1]]),
    });
    expect(seatCount).toBe(2);
  });

  it("takes its seat count from world.maxPlayers, not from a table roster", () => {
    const { seatCount } = createWorld({
      elementIdKey: TEST_WORLD_ELEMENT_ID_KEY,
      definition: {
        ...bundle({ world: { ...bundle().world!, maxPlayers: 7 } }),
        minPlayers: 2,
        maxPlayers: 4,
      } as Parameters<typeof createWorld>[0]["definition"],
      seed: "s",
      seats: new Map([["p1", 1]]),
    });
    expect(seatCount).toBe(7);
  });

  it("runs the bundle's genesis and hands back what a store must write", async () => {
    const { runner } = createWorld({
      elementIdKey: TEST_WORLD_ELEMENT_ID_KEY,
      definition: bundle(),
      seed: "s",
      seats: new Map([["p1", 1]]),
    });
    const genesis = await runner.genesis();
    expect(Object.keys(genesis.partitions)).toEqual(["yard:1"]);
    expect(genesis.partitions["yard:1"]!.parentId).toBeTypeOf("number");
    expect(genesis.nextElementId).toBeGreaterThan(
      worldElementIds(TEST_WORLD_ELEMENT_ID_KEY).cursorOf(
        (genesis.partitions["yard:1"]!.json as { id: number }).id,
      ),
    );
  });

  it("declares, applies and serializes a command end to end", async () => {
    const { runner } = createWorld({
      elementIdKey: TEST_WORLD_ELEMENT_ID_KEY,
      definition: bundle(),
      seed: "s",
      seats: new Map([["p1", 1]]),
    });
    await runner.genesis();

    const declared = await runner.declare({ name: "poke", args: {} }, "p1", {}, arrival(0), { declaredActivity: [], declaredNotices: [] });
    expect(declared).toEqual({ partitions: [], seats: [], noticeBoxes: [] });

    const result = await runner.apply({
      player: "p1",
      command: { name: "poke", args: {} },
      timing: null,
      arrivedAt: 1_000,
      allowance: { unkeyed: 0, keys: [], worldPending: 0 },
      presence: [1],
      activity: null,
      declaredActivity: [],
      declaredNotices: [],
    });
    expect(result.dirty).toEqual(["yard:1"]);
    expect(result.events).toHaveLength(1);

    const checkpoint = await runner.serialize([...result.dirty]);
    expect(JSON.parse(checkpoint.partitions["yard:1"]!)).toMatchObject({
      className: "Yard",
      attributes: { pokes: 1 },
    });
  });

  it("REFUSES a seating outside the world before it builds anything", () => {
    expect(() =>
      createWorld({ elementIdKey: TEST_WORLD_ELEMENT_ID_KEY, definition: bundle(), seed: "s", seats: new Map([["p1", 3]]) }),
    ).toThrow(/seats 1 through 2/);
  });

  it("hands the host's budgets to the engine, so ctx.schedule refuses on them", async () => {
    const spam = worldAction<TinyWorld>("spam")
      .needs(() => [])
      .execute((_args, ctx) => {
        ctx.world.schedule({ delayMs: 1, action: "sweep" });
        ctx.world.schedule({ delayMs: 2, action: "sweep" });
      });
    const definition = bundle({ world: { maxPlayers: 2, view: () => [], actions: [spam, sweep] } });
    const { runner } = createWorld({
      elementIdKey: TEST_WORLD_ELEMENT_ID_KEY,
      definition,
      seed: "s",
      seats: new Map([["p1", 1]]),
      budgets: worldBudgets({ maxUnkeyedPendingPerPlayer: 1 }),
    });
    await expect(
      runner.apply({
        player: "p1",
        command: { name: "spam", args: {} },
        timing: null,
        arrivedAt: 0,
        allowance: { unkeyed: 0, keys: [], worldPending: 0 },
        presence: [],
        activity: null,
        declaredActivity: [],
        declaredNotices: [],
      }),
    ).rejects.toThrow(/already has 1 unkeyed events pending, which is this world's limit/);
  });

  it("carries a CANCEL home beside the arms, in the order the handler wrote them", async () => {
    const rearm = worldAction<TinyWorld>("rearm")
      .needs(() => [])
      .execute((_args, ctx) => {
        ctx.world.cancel("raid");
        ctx.world.schedule({ delayMs: 60_000, key: "raid", action: "sweep" });
      });
    const { runner } = createWorld({
      elementIdKey: TEST_WORLD_ELEMENT_ID_KEY,
      definition: bundle({ world: { maxPlayers: 2, view: () => [], actions: [rearm, sweep] } }),
      seed: "s",
      seats: new Map([["p1", 1]]),
    });

    const result = await runner.apply({
      player: "p1",
      command: { name: "rearm", args: {} },
      timing: null,
      arrivedAt: 0,
      allowance: { unkeyed: 0, keys: ["raid"], worldPending: 1 },
      presence: [],
      activity: null,
      declaredActivity: [],
      declaredNotices: [],
    });

    expect(result.schedules).toEqual([
      { cancel: "raid" },
      { delayMs: 60_000, key: "raid", action: "sweep" },
    ]);
  });

  it("REFUSES a key or args too large to store, at the offending line, so the change unwinds (#602)", async () => {
    const pokeThen = (request: ScheduleArm) =>
      worldAction<TinyWorld>("pokeThenSchedule")
        .needs(() => ["yard:1"])
        .execute((_args, ctx) => {
          (ctx.world.partition("yard:1") as Yard).pokes += 1;
          ctx.world.schedule(request);
        });
    const cases = [
      {
        request: { delayMs: 1, action: "sweep", key: "k".repeat(WORLD_SCHEDULE_KEY_MAX_BYTES + 1) },
        code: "schedule-key-too-long",
      },
      {
        request: { delayMs: 1, action: "sweep", args: { s: "x".repeat(WORLD_SCHEDULE_ARGS_MAX_BYTES) } },
        code: "schedule-args-too-large",
      },
    ] as const;

    for (const { request, code } of cases) {
      const { runner } = createWorld({
        elementIdKey: TEST_WORLD_ELEMENT_ID_KEY,
        definition: bundle({
          world: {
            maxPlayers: 2,
            genesis: (game) => ({ "yard:1": game.create(Yard, "yard") as GameElement }),
            view: () => ["yard:1"],
            actions: [pokeThen(request), sweep],
          },
        }),
        seed: "s",
        seats: new Map([["p1", 1]]),
      });
      await runner.genesis();

      const refused = await runner
        .apply({
          player: "p1",
          command: { name: "pokeThenSchedule", args: {} },
          timing: null,
          arrivedAt: 0,
          allowance: { unkeyed: 0, keys: [], worldPending: 0 },
          presence: [],
          activity: null,
          declaredActivity: [],
          declaredNotices: [],
        })
        .then(
          () => null,
          (error: unknown) => error,
        );
      expect(refused).toBeInstanceOf(WorldRefusal);
      expect((refused as WorldRefusal).code).toBe(code);

      const checkpoint = await runner.serialize(["yard:1"]);
      expect(JSON.parse(checkpoint.partitions["yard:1"]!)).toMatchObject({
        attributes: { pokes: 0 },
      });
    }
  });

  it("REFUSES an unregistered or too-long action name, or a key that is empty or not well-formed Unicode, at the offending line, so the change unwinds (#603, #604, #790)", async () => {
    const longName = "s".repeat(WORLD_SCHEDULE_ACTION_MAX_BYTES + 1);
    const longSweep = worldClockAction<TinyWorld>(longName)
      .needs(() => [])
      .execute(() => {});
    const poke = (ctx: { world: { partition(name: string): unknown } }) => {
      (ctx.world.partition("yard:1") as Yard).pokes += 1;
    };
    const arming = (request: ScheduleArm) =>
      worldAction<TinyWorld>("pokeThenSchedule")
        .needs(() => ["yard:1"])
        .execute((_args, ctx) => {
          poke(ctx);
          ctx.world.schedule(request);
        });
    const cancelling = (key: string) =>
      worldAction<TinyWorld>("pokeThenSchedule")
        .needs(() => ["yard:1"])
        .execute((_args, ctx) => {
          poke(ctx);
          ctx.world.cancel(key);
        });
    const cases = [
      { action: arming({ delayMs: 1, action: "sweeep" }), code: "schedule-unknown-action" },
      {
        action: arming({ delayMs: 1, action: "pokeThenSchedule" }),
        code: "schedule-seated-action",
      },
      { action: arming({ delayMs: 1, action: longName }), code: "schedule-action-too-long" },
      {
        action: arming({ delayMs: 1, action: "sweep", key: "raid\uD83D" }),
        code: "schedule-key-malformed",
      },
      {
        action: arming({ delayMs: 1, action: "sweep", key: "\uDE00raid" }),
        code: "schedule-key-malformed",
      },
      { action: cancelling("raid\uD83D"), code: "schedule-key-malformed" },
      { action: arming({ delayMs: 1, action: "sweep", key: "" }), code: "schedule-key-empty" },
    ] as const;

    for (const { action, code } of cases) {
      const { runner } = createWorld({
        elementIdKey: TEST_WORLD_ELEMENT_ID_KEY,
        definition: bundle({
          world: {
            maxPlayers: 2,
            genesis: (game) => ({ "yard:1": game.create(Yard, "yard") as GameElement }),
            view: () => ["yard:1"],
            actions: [action, sweep, longSweep],
          },
        }),
        seed: "s",
        seats: new Map([["p1", 1]]),
      });
      await runner.genesis();

      const refused = await runner
        .apply({
          player: "p1",
          command: { name: "pokeThenSchedule", args: {} },
          timing: null,
          arrivedAt: 0,
          allowance: { unkeyed: 0, keys: [], worldPending: 0 },
          presence: [],
          activity: null,
          declaredActivity: [],
          declaredNotices: [],
        })
        .then(
          () => null,
          (error: unknown) => error,
        );
      expect(refused).toBeInstanceOf(WorldRefusal);
      expect((refused as WorldRefusal).code).toBe(code);

      const checkpoint = await runner.serialize(["yard:1"]);
      expect(JSON.parse(checkpoint.partitions["yard:1"]!)).toMatchObject({
        attributes: { pokes: 0 },
      });
    }
  });

  it("names the actions a world CAN schedule when it refuses one it cannot (#603)", async () => {
    const typo = worldAction<TinyWorld>("typo")
      .needs(() => [])
      .execute((_args, ctx) => {
        ctx.world.schedule({ delayMs: 1, action: "sweeep" });
      });
    const { runner } = createWorld({
      elementIdKey: TEST_WORLD_ELEMENT_ID_KEY,
      definition: bundle({ world: { maxPlayers: 2, view: () => [], actions: [typo, sweep] } }),
      seed: "s",
      seats: new Map([["p1", 1]]),
    });

    await expect(
      runner.apply({
        player: "p1",
        command: { name: "typo", args: {} },
        timing: null,
        arrivedAt: 0,
        allowance: { unkeyed: 0, keys: [], worldPending: 0 },
        presence: [],
        activity: null,
        declaredActivity: [],
        declaredNotices: [],
      }),
    ).rejects.toThrow(/"sweeep".*sweep/s);
  });

  it("names the clock actions a world CAN schedule when it refuses a seated one, and still schedules a clock action (#608)", async () => {
    const seated = worldAction<TinyWorld>("seated")
      .needs(() => [])
      .execute((_args, ctx) => {
        ctx.world.schedule({ delayMs: 1, action: "seated" });
      });
    const clocked = worldAction<TinyWorld>("clocked")
      .needs(() => [])
      .execute((_args, ctx) => {
        ctx.world.schedule({ delayMs: 1, action: "sweep" });
      });
    const { runner } = createWorld({
      elementIdKey: TEST_WORLD_ELEMENT_ID_KEY,
      definition: bundle({
        world: { maxPlayers: 2, view: () => [], actions: [seated, clocked, sweep] },
      }),
      seed: "s",
      seats: new Map([["p1", 1]]),
    });
    const command = (name: string) => ({
      player: "p1",
      command: { name, args: {} },
      timing: null,
      arrivedAt: 0,
      allowance: { unkeyed: 0, keys: [], worldPending: 0 },
      presence: [],
      activity: null,
      declaredActivity: [],
      declaredNotices: [],
    });

    await expect(runner.apply(command("seated"))).rejects.toThrow(
      /"seated".*acts for a player.*clock actions it can schedule are: sweep\./s,
    );
    const admitted = await runner.apply(command("clocked"));
    expect(admitted.schedules).toEqual([{ delayMs: 1, action: "sweep" }]);
  });

  it("refuses a misspelled action as unknown, not as a full queue, and a malformed request by its shape first (#603)", async () => {
    const budgets = worldBudgets({ maxUnkeyedPendingPerPlayer: 1, maxPendingEvents: 1 });
    const scheduling = (request: ScheduleArm) =>
      worldAction<TinyWorld>("arm")
        .needs(() => [])
        .execute((_args, ctx) => {
          ctx.world.schedule(request);
        });
    const cases = [
      { request: { delayMs: 1, action: "sweeep" }, code: "schedule-unknown-action" },
      { request: { delayMs: 1, action: "sweeep", key: "k" }, code: "schedule-unknown-action" },
      { request: { delayMs: 1, action: "arm" }, code: "schedule-seated-action" },
      { request: { delayMs: 1, action: "arm", key: "k" }, code: "schedule-seated-action" },
      { request: { delayMs: -1, action: "arm" }, code: "invalid-schedule-delay" },
      { request: { delayMs: -1, action: "sweeep" }, code: "invalid-schedule-delay" },
      { request: { delayMs: 1, action: "sweeep", key: "k\uD83D" }, code: "schedule-key-malformed" },
      { request: { delayMs: 1, action: "sweep" }, code: "schedule-world-cap" },
    ] as const;

    for (const { request, code } of cases) {
      const { runner } = createWorld({
        elementIdKey: TEST_WORLD_ELEMENT_ID_KEY,
        definition: bundle({
          world: { maxPlayers: 2, view: () => [], actions: [scheduling(request), sweep] },
        }),
        seed: "s",
        seats: new Map([["p1", 1]]),
        budgets,
      });
      const refused = await runner
        .apply({
          player: "p1",
          command: { name: "arm", args: {} },
          timing: null,
          arrivedAt: 0,
          allowance: { unkeyed: 1, keys: [], worldPending: 1 },
          presence: [],
          activity: null,
          declaredActivity: [],
          declaredNotices: [],
        })
        .then(
          () => null,
          (error: unknown) => error,
        );
      expect(refused).toBeInstanceOf(WorldRefusal);
      expect((refused as WorldRefusal).code).toBe(code);
    }
  });

  it("REFUSES a cancel with no key, at the offending line, so the command unwinds", async () => {
    const forget = worldAction<TinyWorld>("forget")
      .needs(() => [])
      .execute((_args, ctx) => {
        ctx.world.cancel("");
      });
    const { runner } = createWorld({
      elementIdKey: TEST_WORLD_ELEMENT_ID_KEY,
      definition: bundle({ world: { maxPlayers: 2, view: () => [], actions: [forget] } }),
      seed: "s",
      seats: new Map([["p1", 1]]),
    });

    await expect(
      runner.apply({
        player: "p1",
        command: { name: "forget", args: {} },
        timing: null,
        arrivedAt: 0,
        allowance: { unkeyed: 0, keys: [], worldPending: 0 },
        presence: [],
        activity: null,
        declaredActivity: [],
        declaredNotices: [],
      }),
    ).rejects.toThrow(/must name the key its timer was armed under/);
  });
});

describe("#795 — a partition root hangs from the game and has one name", () => {
  function worldWith(world: Partial<WorldDefinition>) {
    return createWorld({
      elementIdKey: TEST_WORLD_ELEMENT_ID_KEY,
      definition: bundle({ world: { ...bundle().world, ...world } as WorldDefinition }),
      seed: "s",
      seats: new Map([["p1", 1]]),
    }).runner;
  }

  async function refusalOf(attempt: Promise<unknown>): Promise<WorldRefusal> {
    const caught = await attempt.then(() => undefined, (error: unknown) => error);
    expect(caught).toBeInstanceOf(WorldRefusal);
    return caught as WorldRefusal;
  }

  it("refuses a genesis root nested inside another root", async () => {
    const runner = worldWith({
      genesis: (game) => {
        const hall = game.create(Yard, "hall");
        return { hall, closet: hall.create(Yard, "closet") } as Record<string, GameElement>;
      },
    });
    const refusal = await refusalOf(runner.genesis());
    expect(refusal.code).toBe("invalid-partition-root");
    expect(refusal.message).toMatch(/"closet"/);
  });

  it("refuses a top-level element genesis created and did not return (#1474)", async () => {
    const runner = worldWith({
      genesis: (game) => {
        game.create(Yard, "a");
        return { a: game.create(Yard, "a") } as Record<string, GameElement>;
      },
    });
    const refusal = await refusalOf(runner.genesis());
    expect(refusal.code).toBe("invalid-partition-root");
    expect(refusal.message).toMatch(/"a" \(id \d+\)/);
  });

  it("refuses a root createPartition builds inside an existing root", async () => {
    const runner = worldWith({
      createPartition: (game, name) =>
        game.first(Yard, "yard")!.create(Yard, name) as GameElement,
    });
    await runner.genesis();
    const refusal = await refusalOf(runner.createPartition("nook"));
    expect(refusal.code).toBe("invalid-partition-root");
    expect(refusal.message).toMatch(/"nook"/);
  });

  it("refuses a top-level element createPartition created and did not return, every time it is asked (#1477)", async () => {
    let live: Game | undefined;
    const runner = worldWith({
      createPartition: (game, name) => {
        live = game;
        if (!game.first(Yard, "extra")) game.create(Yard, "extra");
        return (game.first(Yard, name) ?? game.create(Yard, name)) as GameElement;
      },
    });
    await runner.genesis();
    for (const _ask of [1, 2]) {
      const refusal = await refusalOf(runner.createPartition("nook"));
      expect(refusal.code).toBe("invalid-partition-root");
      expect(refusal.message).toMatch(/"extra" \(id \d+\)/);
      expect(refusal.message).not.toMatch(/"nook" \(id/);
      expect(live!.first(Yard, "extra")).toBeUndefined();
      expect(live!.first(Yard, "nook")).toBeUndefined();
    }
  });

  it("refuses a top-level element createPartition created before answering nothing (#1477)", async () => {
    let live: Game | undefined;
    const runner = worldWith({
      createPartition: (game) => {
        live = game;
        game.create(Yard, "extra");
        return undefined;
      },
    });
    await runner.genesis();
    const refusal = await refusalOf(runner.createPartition("nook"));
    expect(refusal.code).toBe("invalid-partition-root");
    expect(refusal.message).toMatch(/"extra" \(id \d+\)/);
    expect(live!.first(Yard, "extra")).toBeUndefined();
  });

  it("refuses one element registered under two names", async () => {
    const runner = worldWith({
      genesis: (game) => {
        const hall = game.create(Yard, "hall");
        return { hall, alias: hall } as Record<string, GameElement>;
      },
    });
    const refusal = await refusalOf(runner.genesis());
    expect(refusal.code).toBe("invalid-partition-root");
    expect(refusal.message).toMatch(/"alias"/);
    expect(refusal.message).toMatch(/"hall"/);
  });
});
