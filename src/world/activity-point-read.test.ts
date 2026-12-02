import { describe, expect, it } from "vitest";
import { Game, Space, type GameElement, type GameOptions } from "../engine/index.js";
import type { ActionDefinition } from "../engine/index.js";
import { createWorld, type WorldRunnerOptions } from "./definition.js";
import { checkpointBytes, drainScheduled } from "./stored-world.test-helper.js";
import { worldAction, worldClockAction, type WorldNeedsRound } from "./action.js";
import type {
  DeclaredSeatActivity,
  DeclaredSeatActivityStamp,
  SeatTenancy,
  StoredPartition,
} from "./contract.js";
import { TEST_WORLD_ELEMENT_ID_KEY } from "../engine/element/world-element-id-key.test-helper.js";
import { leaveNothing } from "./departure.test-helper.js";

class Room extends Space<Demo> {
  cursor = 0;
  bestSeat = 0;
  bestAt = 0;
  destroyed = 0;
}

class Demo extends Game<Demo> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Room]);
  }
}

let seen: DeclaredSeatActivity | null = null;
let reported: { destroyed: number; bestSeat: number; bestAt: number } = {
  destroyed: 0,
  bestSeat: 0,
  bestAt: 0,
};

const DAY = 86_400_000;
const OPENED = 1_700_000_000_000;
const TWENTY_DAYS = 20 * DAY;

const audit = worldClockAction<Demo>("audit")
  .needs(() => ["hall"])
  .about(({ world }) => (world.partition("hall") as Room).cursor)
  .needs(({ world }) => [`empire:${(world.partition("hall") as Room).cursor}`])
  .execute((_args, { world }) => {
    seen = world.activityOf((world.partition("hall") as Room).cursor);
  });

const destroy = worldClockAction<Demo>("destroy")
  .needs(() => ["hall"])
  .about(({ args }) => Number(args.seat))
  .execute((args, { world }) => {
    const seat = Number(args.seat);
    const stamp = world.activityOf(seat);
    seen = stamp;
    const idle = world.now - stamp.inactiveSince;
    if (idle < TWENTY_DAYS) {
      world.schedule({
        key: `destroy:${seat}`,
        delayMs: TWENTY_DAYS - idle,
        action: "destroy",
        args: { seat },
      });
      return;
    }
    (world.partition("hall") as Room).destroyed = seat;
  });

const elect = worldClockAction<Demo>("elect")
  .needs(() => ["roll"])
  .about(({ world }) => {
    const roll = world.partition("roll") as Room;
    return roll.cursor > 3 ? null : roll.cursor;
  })
  .execute((_args, { world }) => {
    const roll = world.partition("roll") as Room;
    if (roll.cursor > 3) return;
    const stamp = world.activityOf(roll.cursor);
    seen = stamp;
    if (stamp.tenancy === "held" && stamp.inactiveSince > roll.bestAt) {
      roll.bestSeat = stamp.seat;
      roll.bestAt = stamp.inactiveSince;
    }
    roll.cursor += 1;
  });

const report = worldClockAction<Demo>("report")
  .needs(() => ["hall", "roll"])
  .execute((_args, { world }) => {
    const hall = world.partition("hall") as Room;
    const roll = world.partition("roll") as Room;
    reported = { destroyed: hall.destroyed, bestSeat: roll.bestSeat, bestAt: roll.bestAt };
  });

const peek = worldClockAction<Demo>("peek")
  .needs(() => ["hall"])
  .about(() => 1)
  .execute((_args, { world }) => {
    seen = world.activityOf(2);
  });

const definition = {
  gameClass: Demo,
  gameType: "demo",
  world: {
    maxPlayers: 4,
    actions: [audit, destroy, elect, report, peek, leaveNothing],
    vacate: "leave",
    genesis: (game: Game) => {
      const hall = game.create(Room, "hall");
      hall.cursor = 2;
      const roll = game.create(Room, "roll");
      roll.cursor = 1;
      return { hall, "empire:2": game.create(Room, "empire2"), roll } as Record<
        string,
        GameElement
      >;
    },
    view: () => ["hall"],
  },
} as WorldRunnerOptions["definition"];

const SEATS = new Map([
  ["p1", 1],
  ["p2", 2],
  ["p3", 3],
]);

function world() {
  return createWorld({ elementIdKey: TEST_WORLD_ELEMENT_ID_KEY, definition, seed: "point-read", seats: SEATS }).runner;
}

function stamp(
  seat: number,
  at: number | null,
  since = OPENED,
  tenancy: SeatTenancy = "held",
): DeclaredSeatActivityStamp {
  return { seat, at, since, tenancy };
}

function drain(
  runner: Awaited<ReturnType<typeof world>>,
  bytes: Record<string, StoredPartition>,
  options: {
    name: string;
    args?: Record<string, unknown>;
    due: number;
    activityOf?: (seat: number) => DeclaredSeatActivityStamp;
  },
) {
  return drainScheduled(runner, bytes, {
    name: options.name,
    ...(options.args === undefined ? {} : { args: options.args }),
    due: options.due,
    answer: options.activityOf ?? ((seat) => stamp(seat, null)),
  });
}

async function launched() {
  const runner = world();
  const genesis = await runner.genesis();
  return { runner, bytes: { ...genesis.partitions } };
}


describe("#423 — a world-owned phase declares the seat it asks about", () => {
  it("answers an EXISTING seat that will never return, with no player command anywhere", async () => {
    const { runner, bytes } = await launched();
    const now = OPENED + 40 * DAY;

    const { asked } = await drain(runner, bytes, {
      name: "audit",
      due: now,
      activityOf: (seat) => stamp(seat, null, OPENED),
    });

    expect(asked).toEqual([2]);
    expect(seen).toEqual({
      seat: 2,
      at: null,
      since: OPENED,
      inactiveSince: OPENED,
      tenancy: "held",
    });
    expect(now - seen!.inactiveSince).toBe(40 * DAY);
  });

  it("lets the round after the activity leg name the partition the seat owns", async () => {
    const { runner, bytes } = await launched();
    const { result } = await drain(runner, bytes, {
      name: "audit",
      due: OPENED,
      activityOf: (seat) => stamp(seat, OPENED),
    });
    expect(result.events).toEqual([]);
    expect(seen!.seat).toBe(2);
  });

  it("refuses a chair the handler did not declare", async () => {
    const { runner, bytes } = await launched();
    await expect(
      drain(runner, bytes, { name: "peek", due: OPENED }),
    ).rejects.toThrow(/did not declare/);
  });

  it("refuses a host that answers about a different chair", async () => {
    const { runner, bytes } = await launched();
    await expect(
      drain(runner, bytes, {
        name: "audit",
        due: OPENED,
        activityOf: (seat) => stamp(seat + 1, null),
      }),
    ).rejects.toThrow(/answered about seat 3/);
  });

  it("carries tenancy verbatim, so a vacated chair is not read as a silent empire", async () => {
    const { runner, bytes } = await launched();

    await drain(runner, bytes, {
      name: "audit",
      due: OPENED + 40 * DAY,
      activityOf: (seat) => stamp(seat, null, OPENED, "empty"),
    });

    expect(seen!.tenancy).toBe("empty");
  });

  it("says when a chair's holder was erased, which is not the same as empty", async () => {
    const { runner, bytes } = await launched();

    await drain(runner, bytes, {
      name: "audit",
      due: OPENED + 40 * DAY,
      activityOf: (seat) => stamp(seat, OPENED + 2 * DAY, OPENED, "erased"),
    });

    expect(seen!.tenancy).toBe("erased");
    expect(seen!.at).toBe(OPENED + 2 * DAY);
  });
});

describe("#423 — an overdue destructive deadline rechecks the real watermark", () => {
  it("re-arms instead of destroying when activity arrived before the deadline drained", async () => {
    const { runner, bytes } = await launched();
    const { result } = await drain(runner, bytes, {
      name: "destroy",
      args: { seat: 1 },
      due: OPENED + TWENTY_DAYS,
      activityOf: (seat) => stamp(seat, OPENED + 19 * DAY),
    });

    expect(seen!.at).toBe(OPENED + 19 * DAY);
    expect(result.schedules).toEqual([
      { key: "destroy:1", delayMs: 19 * DAY, action: "destroy", args: { seat: 1 } },
    ]);
    const after = await checkpointBytes(runner, bytes, result.dirty);
    await drain(world(), after, { name: "report", due: OPENED });
    expect(reported.destroyed).toBe(0);
  });

  it("destroys when the watermark still says nobody came back", async () => {
    const { runner, bytes } = await launched();

    const { result } = await drain(runner, bytes, {
      name: "destroy",
      args: { seat: 1 },
      due: OPENED + TWENTY_DAYS,
      activityOf: (seat) => stamp(seat, null, OPENED),
    });

    expect(result.schedules).toEqual([]);
    expect(result.dirty).toContain("hall");
    const after = await checkpointBytes(runner, bytes, result.dirty);
    await drain(world(), after, { name: "report", due: OPENED });
    expect(reported.destroyed).toBe(1);
  });
});

describe("#423 — a successor is elected through cold bounded continuations", () => {
  it("picks the most recently active eligible member, one member per phase", async () => {
    const watermarks = new Map([
      [1, OPENED + 3 * DAY],
      [2, OPENED + 11 * DAY],
      [3, OPENED + 7 * DAY],
    ]);
    const tenancies = new Map<number, SeatTenancy>([
      [1, "held"],
      [2, "held"],
      [3, "held"],
    ]);
    let bytes = (await launched()).bytes;
    const askedPerPhase: (readonly number[])[] = [];

    for (let phase = 0; phase < 4; phase++) {
      const cold = world();
      const { result, asked } = await drain(cold, bytes, {
        name: "elect",
        due: OPENED + 20 * DAY,
        activityOf: (seat) =>
          stamp(seat, watermarks.get(seat) ?? null, OPENED, tenancies.get(seat) ?? "empty"),
      });
      askedPerPhase.push(asked);
      bytes = await checkpointBytes(cold, bytes, result.dirty);
    }

    expect(askedPerPhase).toEqual([[1], [2], [3], []]);
    await drain(world(), bytes, { name: "report", due: OPENED });
    expect(reported.bestSeat).toBe(2);
    expect(reported.bestAt).toBe(OPENED + 11 * DAY);
  });

  it("passes over a member whose chair is empty, however quiet the chair looks", async () => {
    const watermarks = new Map([[3, OPENED + 7 * DAY]]);
    const tenancies = new Map<number, SeatTenancy>([
      [1, "empty"],
      [2, "erased"],
      [3, "held"],
    ]);
    let bytes = (await launched()).bytes;

    for (let phase = 0; phase < 3; phase++) {
      const cold = world();
      const { result } = await drain(cold, bytes, {
        name: "elect",
        due: OPENED + 20 * DAY,
        activityOf: (seat) =>
          stamp(seat, watermarks.get(seat) ?? null, OPENED, tenancies.get(seat) ?? "empty"),
      });
      bytes = await checkpointBytes(cold, bytes, result.dirty);
    }

    await drain(world(), bytes, { name: "report", due: OPENED });
    expect(reported.bestSeat).toBe(3);
  });
});

describe("#423 — the read is the world's own authority, and a seat cannot forge it", () => {
  it("refuses a seated action that declares an activity round", () => {
    const forged = worldAction<Demo>("forge")
      .needs(() => ["hall"])
      .execute(() => {}) as ActionDefinition;
    (forged.world!.needs as WorldNeedsRound[]).push({
      before: 0,
      kind: "activity",
      about: () => 1,
    });

    expect(() =>
      createWorld({
        elementIdKey: TEST_WORLD_ELEMENT_ID_KEY,
        definition: {
          ...definition,
          world: { ...definition.world, actions: [forged, leaveNothing] },
        } as WorldRunnerOptions["definition"],
        seed: "forged",
        seats: SEATS,
      }),
    ).toThrow(/the world's own clock/);
  });

  // 5 is one past this world's four seats (#799): a host would answer it as an empty chair.
  it.each([0, 1.5, 5])("refuses a round that names %p, which is not a seat", async (chair) => {
    const bad = worldClockAction<Demo>("bad")
      .needs(() => ["hall"])
      .about(() => chair)
      .execute(() => {});
    const runner = createWorld({
      elementIdKey: TEST_WORLD_ELEMENT_ID_KEY,
      definition: {
        ...definition,
        world: { ...definition.world, actions: [bad, leaveNothing] },
      } as WorldRunnerOptions["definition"],
      seed: "bad",
      seats: SEATS,
    }).runner;

    const genesis = await runner.genesis();
    await expect(
      drain(runner, { ...genesis.partitions }, { name: "bad", due: OPENED }),
    ).rejects.toThrow(/which is not a seat in this world.*from 1 to 4/);
  });
});
