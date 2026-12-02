import type {
  DeclaredSeatActivityStamp,
  StoredPartition,
  WorldPartitionStore,
} from "../contract.js";
import {
  assertPartitionWithinBudget,
  assertStorablePartitionName,
  type WorldPartitionWriter,
} from "../partition-store.js";
import type { WorldBudgets } from "../budgets.js";
import type {
  WorldCreatedPartition,
  WorldGenesis,
  WorldMigrated,
  WorldSerialized,
} from "../runner.js";
import type { PlannedEvent } from "../schedule-api.js";
import type { WorldReceipt } from "../orders.js";
import type { SettledNoticeBox, WorldNoticeBox } from "../notices.js";

export interface WorldSeatRecord {
  readonly player: string;
  readonly seat: number;
}

export interface WorldStore extends WorldPartitionStore, WorldPartitionWriter {
  // Takes the schedule too: an event's deletion commits with its effects, and timers never become durable before their cause.
  writeCheckpoint(
    checkpoint: WorldSerialized,
    extras?: WorldCheckpointExtras,
  ): Promise<void>;

  createAll(genesis: WorldGenesis, stateVersion?: number): Promise<void>;

  // Written in the same transaction as the genesis partitions, so a crash never leaves a launched world with nothing in it.
  isLaunched(): boolean;

  dirtyPartitions(): readonly string[];

  // Its own write, before the checkpoint, so a restart that finds dirt knows those durable bytes are stale.
  recordDirty(names: readonly string[]): void;

  // Only for a host that threw its resident world away or started over a crashed one's marks (#730); never to skip a checkpoint.
  discardDirty(names: readonly string[]): void;

  // Reads the whole queue decoded; only migration and the dev status panel may call it, the drain asks targeted questions (#953).
  pendingEvents(): readonly PlannedEvent[];

  pendingCount(): number;

  pendingOf(owner: string): { readonly unkeyed: number; readonly keyed: ReadonlyMap<string, string> };

  earliestEvent(after?: number): PlannedEvent | undefined;

  nextDue(at: number, taken: ReadonlySet<string>): PlannedEvent | undefined;

  // Advanced by the checkpoint, so a rolled-back checkpoint leaves no gap in the tie-breaking order.
  nextSeq(): number;

  seats(): readonly WorldSeatRecord[];

  // seatedAt is a new holder's idleness floor, or the first sweep finds a newcomer idle since the world began (ShufflewickPub #423).
  seat(player: string, seat: number, seatedAt: number): void;

  // Fixed on the first call and never moved, or every restart would reset everybody's idleness.
  activitySince(openedAt: number): number;

  activityOf(seat: number): DeclaredSeatActivityStamp;

  noticeBox(seat: number): WorldNoticeBox;

  stateVersion(): number;

  elementIdKey(): string;

  nextElementId(): number | undefined;

  partitionNames(): readonly string[];

  // One transaction: a half-landed migration cannot be retried, because the second attempt reads bytes the first already moved.
  migrate(migrated: {
    partitions: Record<string, string>;
    created: WorldMigrated;
    events: readonly PlannedEvent[];
    toStateVersion: number;
  }): void;

  // Its own write, not part of a checkpoint, so a refused command still leaves the root built on first use (#218).
  createOne(name: string, built: WorldCreatedPartition): void;

  // Keyed by player too, so one seat can never replay another's order by guessing its id.
  receipt(player: string, orderId: string): WorldReceipt | undefined;

  receiptFloorAt(): number;

  // Durable, or a restarted host stamps commands earlier than state already on disk and the world refuses them (#216).
  clockSkewMs(): number;

  advanceClock(byMs: number): number;

  endedAt(): number | undefined;

  close(): void;
}

// Settles and arms with the checkpoint, or a crash replays a handler onto durable state or a rollback leaves timers behind.
export interface WorldCheckpointExtras {
  readonly settle?: readonly string[];
  readonly schedule?: readonly PlannedEvent[];
  // Lands with the effects, or a crash leaves durable effects without a receipt and the retry pays twice.
  readonly receipt?: WorldReceipt;
  readonly receiptFloorAt?: number;
  // Moved only with an accepted command's effects, or refusable garbage on a timer would keep a seat alive forever.
  readonly activity?: { readonly seat: number; readonly at: number };
  // Freed in the same write as its teardown; the watermark and notice box go with the holder, not to the next one.
  readonly vacate?: { readonly seat: number; readonly player: string };
  readonly notices?: readonly SettledNoticeBox[];
  // Also empties the whole schedule, including what this checkpoint arms, since an ended world runs nothing again.
  readonly endedAt?: number;
}

export function secondEndingRefused(endedAt: number): Error {
  return new Error(
    `This world has already ended (at ${new Date(endedAt).toISOString()}), and a world has ` +
      "exactly one ending, so a second one cannot be recorded. Something ran on the world " +
      "after it ended; an ended world must refuse commands and run no scheduled events.",
  );
}

export function activityBeforeEpochRefused(): Error {
  return new Error(
    'This world was asked for a seat\'s activity before it recorded when it started ' +
      'watching, so the only idleness it could report would be "since 1970" -- which is ' +
      'how every seat in an upgraded world gets reaped at once. Call activitySince() when ' +
      'the world is opened, before any command runs.',
  );
}

interface StorableRow {
  readonly name: string;
  readonly parentId: number;
  readonly json: string;
}

// Checked before the transaction opens: a genesis with one bad name must write nothing, or the world is wedged forever.
export function storablePartitionRows(
  records: Readonly<Record<string, StoredPartition>>,
  budgets: WorldBudgets,
): StorableRow[] {
  return Object.entries(records).map(([name, record]) => {
    assertStorablePartitionName(name);
    const json = JSON.stringify(record.json);
    assertPartitionWithinBudget(name, json, budgets);
    return { name, parentId: record.parentId, json };
  });
}

export function rewrittenPartitionRows(
  written: Readonly<Record<string, string>>,
  parentOf: (name: string) => number | undefined,
  budgets: WorldBudgets,
): StorableRow[] {
  return Object.entries(written).map(([name, json]) => {
    assertStorablePartitionName(name);
    assertPartitionWithinBudget(name, json, budgets);
    const parentId = parentOf(name);
    if (parentId === undefined) throw unknownPartition(name);
    return { name, parentId, json };
  });
}

function unknownPartition(name: string): Error {
  const error = new Error(
    `The write named partition ${JSON.stringify(name)}, which this store has neither read ` +
      `nor created, so it does not know where the subtree hangs. Something reached the world tree ` +
      `without going through the partition store, and writing it under a guessed parent would ` +
      `graft it into the wrong place on the next wake.`,
  );
  error.name = 'checkpoint-unknown-partition';
  return error;
}
