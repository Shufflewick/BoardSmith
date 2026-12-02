import type {
  DeclaredSeatActivityStamp,
  StoredPartition,
  WorldCommandResult,
  WorldOfferStamp,
  WorldPartitionSource,
} from "./contract.js";
import { createWorld, type WorldRunnerOptions } from "./definition.js";
import type { WorldRunnerHandle } from "./runner.js";
import { TEST_WORLD_ELEMENT_ID_KEY } from "../engine/element/world-element-id-key.test-helper.js";

export function worldOptions(
  definition: WorldRunnerOptions["definition"],
  seed: string,
  nextElementId?: number,
): WorldRunnerOptions {
  return {
    definition,
    seed,
    seats: new Map([["p1", 1]]),
    elementIdKey: TEST_WORLD_ELEMENT_ID_KEY,
    ...(nextElementId === undefined ? {} : { nextElementId }),
  };
}

export async function storedWorld(
  definition: WorldRunnerOptions["definition"],
  seed: string,
): Promise<{ rows: Record<string, StoredPartition>; nextElementId: number }> {
  const genesis = await createWorld(worldOptions(definition, seed)).runner.genesis();
  return { rows: genesis.partitions, nextElementId: genesis.nextElementId };
}

export class MapStore implements WorldPartitionSource {
  constructor(private readonly stored: Map<string, StoredPartition>) {}

  async read(name: string): Promise<StoredPartition | undefined> {
    return this.stored.get(name);
  }

  forget(): void {}
}

export function offerStamp(now: number, presence: readonly number[] = [1, 2]): WorldOfferStamp {
  return { now, presence, activity: { seat: 1, at: null, since: now } };
}

export async function checkpointBytes(
  runner: { serialize(dirty: readonly string[]): Promise<{ partitions: Record<string, string> }> },
  bytes: Record<string, StoredPartition>,
  dirty: readonly string[],
): Promise<Record<string, StoredPartition>> {
  const written = await runner.serialize(dirty);
  const next = { ...bytes };
  for (const [name, json] of Object.entries(written.partitions)) {
    next[name] = { parentId: bytes[name]!.parentId, json: JSON.parse(json) as unknown };
  }
  return next;
}

export async function drainScheduled(
  runner: WorldRunnerHandle,
  bytes: Readonly<Record<string, StoredPartition>>,
  options: {
    readonly name: string;
    readonly args?: Record<string, unknown>;
    readonly due: number;
    readonly answer: (seat: number) => DeclaredSeatActivityStamp;
  },
): Promise<{ result: WorldCommandResult; asked: readonly number[] }> {
  const command = { name: options.name, args: options.args ?? {} };
  const timing = { due: options.due, missedCount: 0 };
  const declared: DeclaredSeatActivityStamp[] = [];
  const asked: number[] = [];
  let supplied: Record<string, StoredPartition> = {};
  for (;;) {
    const needs = await runner.declare(
      command,
      null,
      supplied,
      { kind: "scheduled", timing },
      { declaredActivity: declared, declaredNotices: [] },
    );
    if (needs.noticeBoxes.length > 0) {
      throw new Error(`drainScheduled answers no notice box, and "${options.name}" named one`);
    }
    if (needs.partitions.length === 0 && needs.seats.length === 0) break;
    supplied = {};
    for (const name of needs.partitions) {
      const stored = bytes[name];
      if (stored === undefined) throw new Error(`test store has no partition "${name}"`);
      supplied[name] = stored;
    }
    for (const seat of needs.seats) {
      asked.push(seat);
      declared.push(options.answer(seat));
    }
  }
  const result = await runner.apply({
    player: null,
    command,
    timing,
    arrivedAt: options.due,
    allowance: { unkeyed: 0, keys: [], worldPending: 0 },
    presence: [] as readonly number[],
    activity: null,
    declaredActivity: declared,
    declaredNotices: [],
  });
  return { result, asked };
}
