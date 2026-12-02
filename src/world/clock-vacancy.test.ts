import { describe, expect, it } from "vitest";
import { Game, Space, type GameElement, type GameOptions } from "../engine/index.js";
import { createWorld, type WorldRunnerOptions } from "./definition.js";
import { worldAction, worldClockAction } from "./action.js";
import { checkpointBytes, drainScheduled } from "./stored-world.test-helper.js";
import type {
  DeclaredSeatActivityStamp,
  SeatTenancy,
  StoredPartition,
  WorldCommandResult,
} from "./contract.js";
import { TEST_WORLD_ELEMENT_ID_KEY } from "../engine/element/world-element-id-key.test-helper.js";

class Ledger extends Space<Colony> {
  holdings = 0;
  passes = 0;
}

class Colony extends Game<Colony> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Ledger]);
  }
}

const OPENED = 1_700_000_000_000;
const DAY = 86_400_000;
const PER_PASS = 2;

const estate = (seat: number): string => `estate:${seat}`;

function opened(
  args: Record<string, unknown>,
  world: { partition(name: string): unknown },
): { seat: number; held: Ledger } {
  const seat = Number(args.seat);
  return { seat, held: world.partition(estate(seat)) as Ledger };
}

const leave = worldAction<Colony>("leave")
  .needs(({ player }) => [estate(player.seat)])
  .execute((_args, { world, player }) => {
    (world.partition(estate(player.seat)) as Ledger).holdings = 0;
  });

const teardown = worldClockAction<Colony>("teardown")
  .about(({ args }) => Number(args.seat))
  .needs(({ args }) => [estate(Number(args.seat))])
  .execute((args, { world }) => {
    const { seat, held } = opened(args, world);
    held.holdings = Math.max(0, held.holdings - PER_PASS);
    held.passes += 1;
    world.schedule({
      key: `teardown:${seat}`,
      delayMs: DAY,
      action: held.holdings > 0 ? "teardown" : "reap",
      args: { seat },
    });
  });

const reap = worldClockAction<Colony>("reap")
  .about(({ args }) => Number(args.seat))
  .about(({ args }) => (args.twice === undefined ? null : Number(args.twice)))
  .needs(({ args }) => [estate(Number(args.seat))])
  .execute((args, { world }) => {
    const { seat, held } = opened(args, world);
    if (held.holdings > 0) {
      throw new Error(
        `seat ${seat} still holds ${held.holdings} things, so its chair is not free yet`,
      );
    }
    world.vacate(args.instead === undefined ? seat : Number(args.instead));
    if (args.twice !== undefined) world.vacate(Number(args.twice));
  });

const snoop = worldAction<Colony>("snoop")
  .condition({
    "the world is still here": ({ world }) => {
      (world as unknown as { vacate: (seat: number) => void }).vacate(1);
      return true;
    },
  })
  .needs(() => [])
  .execute(() => {});

const sweep = worldClockAction<Colony>("sweep")
  .about(({ args }) => Number(args.seat))
  .needs(() => [])
  .execute((args, { world }) => {
    world.vacate(Number(args.seat));
  });

function colony(
  actions: readonly unknown[],
  vacancy: Record<string, unknown>,
  holdings: Record<number, number> = { 1: 1, 2: 5, 3: 1 },
) {
  return {
    gameClass: Colony,
    gameType: "colony",
    world: {
      maxPlayers: 4,
      actions: actions.includes(leave) ? actions : [...actions, leave],
      vacate: "leave",
      genesis: (game: Game) => {
        const roots: Record<string, GameElement> = {};
        for (const seat of [1, 2, 3]) {
          const held = game.create(Ledger, `estate${seat}`);
          held.holdings = holdings[seat] ?? 0;
          roots[estate(seat)] = held;
        }
        return roots;
      },
      view: () => [],
      ...vacancy,
    },
  } as WorldRunnerOptions["definition"];
}

function razed(vacancy: Record<string, unknown>): WorldRunnerOptions["definition"] {
  return colony([leave, teardown, reap, sweep], vacancy, { 1: 0, 2: 5, 3: 1 });
}

const definition = colony([leave, teardown, reap, sweep], {
  vacate: "leave",
  vacateByClock: "reap",
});

const SEATS = new Map([
  ["p1", 1],
  ["p2", 2],
  ["p3", 3],
]);

function world(built = definition, seats: ReadonlyMap<string, number> = SEATS) {
  return createWorld({ elementIdKey: TEST_WORLD_ELEMENT_ID_KEY, definition: built, seed: "clock-vacancy", seats });
}

function stamp(
  seat: number,
  tenancy: SeatTenancy = "held",
  at: number | null = OPENED,
): DeclaredSeatActivityStamp {
  return { seat, at, since: OPENED, tenancy };
}

async function launched(built = definition) {
  const genesis = await world(built).runner.genesis();
  return { ...genesis.partitions };
}

async function drain(
  bytes: Record<string, StoredPartition>,
  options: {
    name: string;
    args?: Record<string, unknown>;
    tenancyOf?: (seat: number) => DeclaredSeatActivityStamp;
    built?: WorldRunnerOptions["definition"];
    seats?: ReadonlyMap<string, number>;
  },
): Promise<{ result: WorldCommandResult; bytes: Record<string, StoredPartition> }> {
  const runner = world(options.built ?? definition, options.seats).runner;
  const { result } = await drainScheduled(runner, bytes, {
    name: options.name,
    ...(options.args === undefined ? {} : { args: options.args }),
    due: OPENED + 30 * DAY,
    answer: options.tenancyOf ?? ((seat) => stamp(seat)),
  });
  return { result, bytes: await checkpointBytes(runner, bytes, result.dirty) };
}

function stored(bytes: Record<string, StoredPartition>, seat: number, field: string): number {
  const attributes = (bytes[estate(seat)]!.json as { attributes?: Record<string, number> })
    .attributes;
  return attributes?.[field] ?? 0;
}

describe("#475 — the world's clock finalizes a vacancy it declared", () => {
  it("REFUSES a clock vacancy verb that is seated, which could only run for somebody present", () => {
    expect(() =>
      world(colony([leave, teardown, reap, sweep], { vacateByClock: "leave" })),
    ).toThrow(/seated action/);
  });

  it("REFUSES a clock vacancy verb that never declares a chair, since it could name none", () => {
    const blind = worldClockAction<Colony>("blind")
      .needs(() => [])
      .execute(() => {});
    expect(() =>
      world(colony([leave, teardown, reap, sweep, blind], { vacateByClock: "blind" })),
    ).toThrow(/about\(\)/);
  });

  it("REFUSES a name no verb answers to, rather than holding chairs in silence", () => {
    expect(() =>
      world(colony([leave, teardown, reap, sweep], { vacateByClock: "reep" })),
    ).toThrow(/is not an action/);
  });

  it("reports both roads to a host, so neither is discovered at dispatch time", () => {
    const built = world();
    expect(built.vacate).toBe("leave");
    expect(built.vacateByClock).toBe("reap");
    expect(world(colony([leave], {})).vacateByClock).toBeNull();
  });

  it("frees the chair after a teardown that took SEVERAL committed checkpoints", async () => {
    let bytes = await launched();
    for (const pass of [1, 2, 3]) {
      const step = await drain(bytes, { name: "teardown", args: { seat: 2 } });
      bytes = step.bytes;
      expect(step.result.vacated).toBeUndefined();
      expect(stored(bytes, 2, "passes")).toBe(pass);
    }
    expect(stored(bytes, 2, "holdings")).toBe(0);

    const done = await drain(bytes, { name: "reap", args: { seat: 2 } });
    expect(done.result.vacated).toEqual({ seat: 2, player: "p2" });
  });

  it("REFUSES the release while the estate still stands, and changes nothing", async () => {
    const bytes = await launched();
    await expect(drain(bytes, { name: "reap", args: { seat: 2 } })).rejects.toThrow(
      /still holds 5 things/,
    );
  });

  it("releases EXACTLY ONCE when a completion is retried against an already-empty chair", async () => {
    let bytes = await launched();
    for (const _pass of [1, 2, 3]) {
      bytes = (await drain(bytes, { name: "teardown", args: { seat: 2 } })).bytes;
    }
    const first = await drain(bytes, { name: "reap", args: { seat: 2 } });
    expect(first.result.vacated).toEqual({ seat: 2, player: "p2" });

    const again = await drain(first.bytes, {
      name: "reap",
      args: { seat: 2 },
      tenancyOf: (seat) => stamp(seat, "empty", null),
    });
    expect(again.result.vacated).toBeUndefined();
  });

  it("frees an ERASED holder's chair, which is held by somebody with no name left", async () => {
    let bytes = await launched();
    for (const _pass of [1, 2, 3]) {
      bytes = (await drain(bytes, { name: "teardown", args: { seat: 2 } })).bytes;
    }
    const done = await drain(bytes, {
      name: "reap",
      args: { seat: 2 },
      tenancyOf: (seat) => stamp(seat, "erased"),
    });
    expect(done.result.vacated).toEqual({ seat: 2, player: "p2" });
  });

  it("REFUSES a chair the walk never declared, which is the whole of forging one", async () => {
    const built = razed({ vacate: "leave", vacateByClock: "reap" });
    const bytes = await launched(built);
    await expect(
      drain(bytes, { name: "reap", args: { seat: 1, instead: 3 }, built }),
    ).rejects.toThrow(/did not declare/);
  });

  it("REFUSES a second, different chair in one dispatch, so a release is one chair's own step", async () => {
    const built = razed({ vacate: "leave", vacateByClock: "reap" });
    const bytes = await launched(built);
    await expect(
      drain(bytes, { name: "reap", args: { seat: 1, twice: 3 }, built }),
    ).rejects.toThrow(/finalized seat 1's vacancy and then seat 3's/);
  });

  it("REFUSES the vacancy call from any verb but the declared one", async () => {
    const bytes = await launched();
    await expect(drain(bytes, { name: "sweep", args: { seat: 2 } })).rejects.toThrow(
      /"reap"/,
    );
  });

  it("REFUSES a release the host vouched for and this world's roster contradicts", async () => {
    const built = razed({ vacate: "leave", vacateByClock: "reap" });
    const bytes = await launched(built);
    await expect(
      drain(bytes, {
        name: "reap",
        args: { seat: 1 },
        built,
        seats: new Map([["p2", 2]]),
      }),
    ).rejects.toThrow(/seats nobody there/);
  });

  it("REFUSES the vacancy call on the OFFER road, which nothing writes down", async () => {
    const built = colony([teardown, reap, snoop], { vacateByClock: "reap" });
    const runner = world(built).runner;
    await expect(
      runner.offersFor("p1", {
        now: OPENED,
        presence: [1],
        activity: { seat: 1, at: null, since: OPENED },
      }),
    ).rejects.toThrow(/deciding what to OFFER/);
  });

  it("REFUSES the vacancy call in a world that declares no clock road at all", async () => {
    const built = razed({ vacate: "leave" });
    const bytes = await launched(built);
    await expect(drain(bytes, { name: "reap", args: { seat: 1 }, built })).rejects.toThrow(
      /declares no `world.vacateByClock`/,
    );
  });
});
