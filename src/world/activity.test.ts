import { describe, expect, it } from "vitest";
import { Game, Space, type GameElement, type GameOptions } from "../engine/index.js";
import { createWorld, type WorldRunnerOptions } from "./definition.js";
import { worldAction, worldClockAction } from "./action.js";
import type { SeatActivity, SeatActivityStamp, StoredPartition } from "./contract.js";
import { TEST_WORLD_ELEMENT_ID_KEY } from "../engine/element/world-element-id-key.test-helper.js";
import { leaveNothing } from "./departure.test-helper.js";

class Room extends Space<Demo> {}

class Demo extends Game<Demo> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Room]);
  }
}

let seen: { activity: SeatActivity | null } = { activity: null };

const act = worldAction<Demo>("act")
  .needs(() => ["hall"])
  .execute((_args, { world }) => {
    seen = { activity: world.activity };
  });

const reap = worldClockAction<Demo>("reap")
  .needs(() => ["hall"])
  .execute((_args, { world }) => {
    seen = { activity: world.activity };
  });

const definition = {
  gameClass: Demo,
  gameType: "demo",
  world: {
    maxPlayers: 2,
    actions: [act, reap, leaveNothing],
    vacate: "leave",
    genesis: (game: Game) => ({ hall: game.create(Room, "hall") }) as Record<string, GameElement>,
    view: () => ["hall"],
  },
} as WorldRunnerOptions["definition"];

const SEATS = new Map([
  ["p1", 1],
  ["p2", 2],
]);

const DAY = 86_400_000;
const OPENED = 1_700_000_000_000;

function world() {
  return createWorld({ elementIdKey: TEST_WORLD_ELEMENT_ID_KEY, definition, seed: "activity", seats: SEATS }).runner;
}

async function dispatch(
  runner: Awaited<ReturnType<typeof world>>,
  hall: StoredPartition,
  options: {
    name: string;
    player: string | null;
    at: number;
    activity: SeatActivityStamp | null;
    timing?: { due: number; missedCount: number };
  },
) {
  const command = { name: options.name, args: {} };
  const when =
    options.timing === undefined
      ? ({ kind: "arrival", now: options.at } as const)
      : ({ kind: "scheduled", timing: options.timing } as const);
  await runner.declare(command, options.player, {}, when, { declaredActivity: [], declaredNotices: [] });
  await runner.declare(command, options.player, { hall }, when, { declaredActivity: [], declaredNotices: [] });
  return runner.apply({
    player: options.player,
    command,
    timing: options.timing ?? null,
    arrivedAt: options.at,
    allowance: { unkeyed: 0, keys: [], worldPending: 0 },
    presence: [] as readonly number[],
    activity: options.activity,
    declaredActivity: [],
    declaredNotices: [],
  });
}

describe("#383 — a seat's activity is the host's stamp, and it is durable", () => {
  async function launched() {
    const runner = world();
    const genesis = await runner.genesis();
    return { runner, hall: genesis.partitions.hall! };
  }

  it("hands a seat's own command the watermark AS OF ARRIVAL, not the command itself", async () => {
    const { runner, hall } = await launched();
    const now = OPENED + 30 * DAY;

    await dispatch(runner, hall, {
      name: "act",
      player: "p1",
      at: now,
      activity: { seat: 1, at: OPENED + 9 * DAY, since: OPENED },
    });

    expect(seen.activity).toEqual({
      seat: 1,
      at: OPENED + 9 * DAY,
      since: OPENED,
      inactiveSince: OPENED + 9 * DAY,
    });
  });

  it("hands a seat-owned scheduled event that SEAT's watermark, so a deadline can be rechecked", async () => {
    const { runner, hall } = await launched();
    const due = OPENED + 20 * DAY;

    await dispatch(runner, hall, {
      name: "reap",
      player: null,
      at: due,
      timing: { due, missedCount: 0 },
      activity: { seat: 2, at: OPENED + 19 * DAY, since: OPENED },
    });

    expect(seen.activity?.seat).toBe(2);
    expect(seen.activity?.inactiveSince).toBe(OPENED + 19 * DAY);
  });

  it("hands the world's own clock event null, because nobody is being asked about", async () => {
    const { runner, hall } = await launched();
    const due = OPENED + DAY;

    await dispatch(runner, hall, {
      name: "reap",
      player: null,
      at: due,
      timing: { due, missedCount: 0 },
      activity: null,
    });

    expect(seen.activity).toBeNull();
  });

  it("measures a never-seen seat from when RECORDING began, never from the epoch", async () => {
    const { runner, hall } = await launched();
    const recordingBegan = OPENED + 400 * DAY;
    const now = recordingBegan + 2 * DAY;

    await dispatch(runner, hall, {
      name: "act",
      player: "p1",
      at: now,
      activity: { seat: 1, at: null, since: recordingBegan },
    });

    expect(seen.activity?.at).toBeNull();
    expect(now - seen.activity!.inactiveSince).toBe(2 * DAY);
  });
});
