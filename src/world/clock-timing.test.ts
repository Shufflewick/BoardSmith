import { describe, expect, it } from "vitest";
import { Game, Space, type GameElement, type GameOptions } from "../engine/index.js";
import { createWorld, type WorldRunnerOptions } from "./definition.js";
import { worldAction, worldClockAction } from "./action.js";
import { walkDeclaration } from "./declaration.js";
import { checkpointBytes } from "./stored-world.test-helper.js";
import type { StoredPartition } from "./contract.js";
import { TEST_WORLD_ELEMENT_ID_KEY } from "../engine/element/world-element-id-key.test-helper.js";
import { leaveNothing } from "./departure.test-helper.js";

class Yard extends Space<Depot> {
  cursor = 0;
  items = 0;
}

class Depot extends Game<Depot> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Yard]);
  }
}

const CRATES = 12;
const crate = (index: number): string => `crate:${index}`;

let declaredTiming: { due: number; missedCount: number } | null = null;
let declaredNow = 0;
let ranTiming: { due: number; missedCount: number } | null = null;

function occurrences(timing: { missedCount: number } | null): number {
  return 1 + (timing?.missedCount ?? 0);
}

const spawn = worldClockAction<Depot>("spawn")
  .needs(() => ["yard"])
  .needs(({ world }) => {
    declaredTiming = world.timing;
    declaredNow = world.now;
    const yard = world.partition("yard") as Yard;
    return Array.from({ length: occurrences(world.timing) }, (_, step) =>
      crate(yard.cursor + step),
    );
  })
  .execute((_args, { world }) => {
    ranTiming = world.timing;
    const yard = world.partition("yard") as Yard;
    const due = occurrences(world.timing);
    for (let step = 0; step < due; step++) {
      (world.partition(crate(yard.cursor + step)) as Yard).items += 1;
    }
    yard.cursor += due;
  });

const stock = worldAction<Depot>("stock")
  .needs(({ world }) => {
    declaredTiming = world.timing;
    declaredNow = world.now;
    return ["yard"];
  })
  .execute((_args, { world }) => {
    ranTiming = world.timing;
    (world.partition("yard") as Yard).items += 1;
  });

const definition = {
  gameClass: Depot,
  gameType: "depot",
  world: {
    maxPlayers: 2,
    actions: [spawn, stock, leaveNothing],
    vacate: "leave",
    genesis: (game: Game) => {
      const roots: Record<string, GameElement> = { yard: game.create(Yard, "yard") };
      for (let index = 0; index < CRATES; index++) {
        roots[crate(index)] = game.create(Yard, `crate${index}`);
      }
      return roots;
    },
    view: () => ["yard"],
  },
} as WorldRunnerOptions["definition"];

const OPENED = 1_700_000_000_000;
const MINUTE = 60_000;

function world() {
  return createWorld({ elementIdKey: TEST_WORLD_ELEMENT_ID_KEY, definition, seed: "clock-timing", seats: new Map([["p1", 1]]) }).runner;
}

async function launched(): Promise<Record<string, StoredPartition>> {
  const genesis = await world().genesis();
  return { ...genesis.partitions };
}

async function drain(
  bytes: Record<string, StoredPartition>,
  options: {
    name: string;
    player?: string | null;
    timing: { due: number; missedCount: number } | null;
    arrivedAt?: number;
  },
) {
  const runner = world();
  const command = { name: options.name, args: {} };
  const player = options.player ?? null;
  const when =
    options.timing === null
      ? ({ kind: "arrival", now: options.arrivedAt ?? OPENED } as const)
      : ({ kind: "scheduled", timing: options.timing } as const);
  const named: string[] = [];
  await walkDeclaration(
    (supplied, declared) => runner.declare(command, player, supplied, when, declared),
    (name) => {
      const stored = bytes[name];
      if (stored === undefined) throw new Error(`test store has no partition "${name}"`);
      named.push(name);
      return Promise.resolve(stored);
    },
    (seat) => Promise.reject(new Error(`no action here declares a chair, and one named ${seat}`)),
    (seat) => Promise.reject(new Error(`no action here declares a notice box, and one named ${seat}`)),
  );
  const result = await runner.apply({
    player,
    command,
    timing: options.timing,
    arrivedAt: options.timing === null ? (options.arrivedAt ?? OPENED) : options.timing.due,
    allowance: { unkeyed: 0, keys: [], worldPending: 0 },
    presence: [] as readonly number[],
    activity: null,
    declaredActivity: [],
    declaredNotices: [],
  });
  return { runner, result, named };
}


function storedField(
  bytes: Record<string, StoredPartition>,
  name: string,
  field: "items" | "cursor",
): number {
  const attributes = (bytes[name]!.json as { attributes?: Record<string, number> }).attributes;
  if (attributes === undefined) throw new Error(`partition "${name}" stored no attributes`);
  return attributes[field]!;
}

function itemsIn(bytes: Record<string, StoredPartition>, name: string): number {
  return storedField(bytes, name, "items");
}

describe("#271 — a clock declaration reads the occurrence it is running", () => {
  it("names one partition per folded occurrence, not a guessed ceiling", async () => {
    const bytes = await launched();

    const { runner, result, named } = await drain(bytes, {
      name: "spawn",
      timing: { due: OPENED + 4 * MINUTE, missedCount: 3 },
    });

    expect(declaredTiming).toEqual({ due: OPENED + 4 * MINUTE, missedCount: 3 });
    expect(named).toEqual(["yard", crate(0), crate(1), crate(2), crate(3)]);
    const after = await checkpointBytes(runner, bytes, result.dirty);
    expect([0, 1, 2, 3].map((index) => itemsIn(after, crate(index)))).toEqual([1, 1, 1, 1]);
    expect(itemsIn(after, "yard")).toBe(0);
    expect(storedField(after, "yard", "cursor")).toBe(4);
  });

  it("gives the declaration the same occurrence the handler runs under", async () => {
    const bytes = await launched();

    await drain(bytes, {
      name: "spawn",
      timing: { due: OPENED + 9 * MINUTE, missedCount: 8 },
    });

    expect(ranTiming).toEqual(declaredTiming);
    expect(declaredNow).toBe(OPENED + 9 * MINUTE);
  });

  it("resumes where the last catch-up stopped, over two drains", async () => {
    const bytes = await launched();

    const first = await drain(bytes, {
      name: "spawn",
      timing: { due: OPENED + 2 * MINUTE, missedCount: 1 },
    });
    const after = await checkpointBytes(first.runner, bytes, first.result.dirty);

    const second = await drain(after, {
      name: "spawn",
      timing: { due: OPENED + 4 * MINUTE, missedCount: 1 },
    });
    expect(second.named).toEqual(["yard", crate(2), crate(3)]);
    const end = await checkpointBytes(second.runner, after, second.result.dirty);
    expect([0, 1, 2, 3].map((index) => itemsIn(end, crate(index)))).toEqual([1, 1, 1, 1]);
  });

  it("reports an un-folded occurrence as a fold of nothing", async () => {
    const bytes = await launched();

    const { named } = await drain(bytes, {
      name: "spawn",
      timing: { due: OPENED + MINUTE, missedCount: 0 },
    });

    expect(declaredTiming).toEqual({ due: OPENED + MINUTE, missedCount: 0 });
    expect(named).toEqual(["yard", crate(0)]);
  });

  it("tells a seat's declaration there is no occurrence at all", async () => {
    const bytes = await launched();

    await drain(bytes, {
      name: "stock",
      player: "p1",
      timing: null,
      arrivedAt: OPENED + 7 * MINUTE,
    });

    expect(declaredTiming).toBeNull();
    expect(ranTiming).toBeNull();
    expect(declaredNow).toBe(OPENED + 7 * MINUTE);
  });

  it("refuses a clock dispatch whose declaration was driven as an arrival", async () => {
    const bytes = await launched();
    const runner = world();

    await expect(
      runner.declare(
        { name: "spawn", args: {} },
        null,
        {},
        { kind: "arrival", now: OPENED },
        { declaredActivity: [], declaredNotices: [] },
      ),
    ).rejects.toThrow(/scheduled/i);
    expect(bytes.yard).toBeDefined();
  });
});
