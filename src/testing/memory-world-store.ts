// Nothing here yields between writes, so a checkpoint's halves land together without transactions; durability is tested against SQLite.
import {
  assertPartitionWithinBudget,
  assertStorablePartitionName,
  worldBudgets,
  EMPTY_NOTICE_BOX,
  isEmptyNoticeBox,
  type DeclaredSeatActivityStamp,
  type PlannedEvent,
  type StoredPartition,
  type WorldBudgets,
  type WorldCreatedPartition,
  type WorldGenesis,
  type WorldReceipt,
  type SettledNoticeBox,
  type WorldNoticeBox,
  type WorldSerialized,
} from '../world/index.js';
import {
  activityBeforeEpochRefused,
  secondEndingRefused,
  rewrittenPartitionRows,
  storablePartitionRows,
  type WorldCheckpointExtras,
  type WorldSeatRecord,
  type WorldStore,
} from '../world/host/index.js';

// Held as a string so a test cannot hand the engine the same object twice and skip adoption.
interface PartitionRow {
  readonly parentId: number;
  json: string;
}

// The id key is required: a store minting its own would be the engine silently minting a world key (#482).
export function createMemoryWorldStore(
  elementIdKey: string,
  budgets: WorldBudgets = worldBudgets(),
): WorldStore {
  const partitions = new Map<string, PartitionRow>();
  const dirty = new Set<string>();
  const events = new Map<string, PlannedEvent>();
  const roster = new Map<string, { seat: number; seatedAt: number }>();
  const activity = new Map<number, number>();
  const noticeBoxes = new Map<number, WorldNoticeBox>();
  const receipts = new Map<string, WorldReceipt>();
  let launched = false;
  let seq = 0;
  let stateVersion = 0;
  let allocation: number | undefined;
  let recordingSince: number | undefined;
  let receiptFloor = 0;
  let skewMs = 0;
  let endedAt: number | undefined;

  const receiptKey = (player: string, orderId: string): string => `${player}\u0000${orderId}`;
  const parentOf = (name: string): number | undefined => partitions.get(name)?.parentId;

  function writePartitions(rows: readonly { name: string; json: string }[]): void {
    for (const row of rows) {
      partitions.get(row.name)!.json = row.json;
      dirty.delete(row.name);
    }
  }

  // Sorted by (due, seq) so a world never depends on how a store returns ties.
  function queued(): PlannedEvent[] {
    return [...events.values()].sort((a, b) => a.due - b.due || a.seq - b.seq);
  }

  function writeEvents(planned: readonly PlannedEvent[]): void {
    for (const event of planned) events.set(event.id, event);
  }

  // Written with the effects, or a crash between them leaves a receipt-less order a retry pays for twice (#195, #383).
  function writeLedger(extras: WorldCheckpointExtras): void {
    if (extras.receipt !== undefined) {
      receipts.set(receiptKey(extras.receipt.player, extras.receipt.orderId), extras.receipt);
    }
    if (extras.receiptFloorAt !== undefined && extras.receiptFloorAt > receiptFloor) {
      receiptFloor = extras.receiptFloorAt;
      for (const [key, receipt] of receipts) {
        if (receipt.at < receiptFloor) receipts.delete(key);
      }
    }
    if (extras.activity !== undefined) {
      // A high-water mark, as the SQLite store's max(at, excluded.at) keeps it.
      const { seat, at } = extras.activity;
      activity.set(seat, Math.max(at, activity.get(seat) ?? at));
    }
    writeNoticeBoxes(extras.notices ?? []);
    releaseChair(extras.vacate);
  }

  function writeNoticeBoxes(settled: readonly SettledNoticeBox[]): void {
    for (const { seat, box } of settled) {
      if (isEmptyNoticeBox(box)) noticeBoxes.delete(seat);
      else noticeBoxes.set(seat, box);
    }
  }

  function releaseChair(
    vacancy: { readonly seat: number; readonly player: string } | undefined,
  ): void {
    if (vacancy === undefined) return;
    if (roster.get(vacancy.player)?.seat !== vacancy.seat) return;
    roster.delete(vacancy.player);
    activity.delete(vacancy.seat);
    noticeBoxes.delete(vacancy.seat);
  }

  return {
    async read(name: string): Promise<StoredPartition | undefined> {
      assertStorablePartitionName(name);
      const row = partitions.get(name);
      if (row === undefined) return undefined;
      return { parentId: row.parentId, json: JSON.parse(row.json) as unknown };
    },

    createOne(name: string, built: WorldCreatedPartition): void {
      // Two declarations can reach for the same absent root; the second must find the first, not replace it.
      if (partitions.has(name)) return;
      assertStorablePartitionName(name);
      const json = JSON.stringify(built.partition.json);
      assertPartitionWithinBudget(name, json, budgets);
      partitions.set(name, { parentId: built.partition.parentId, json });
      allocation = built.nextElementId;
    },

    async createAll(genesis: WorldGenesis, version = 0): Promise<void> {
      // Every name and size is checked first: a world marked launched with nothing in it is wedged forever.
      const rows = storablePartitionRows(genesis.partitions, budgets);
      for (const row of rows) partitions.set(row.name, { parentId: row.parentId, json: row.json });
      stateVersion = version;
      allocation = genesis.nextElementId;
      launched = true;
    },

    async writeCheckpoint(
      checkpoint: WorldSerialized,
      extras: WorldCheckpointExtras = {},
    ): Promise<void> {
      if (extras.endedAt !== undefined && endedAt !== undefined) throw secondEndingRefused(endedAt);
      const rows = rewrittenPartitionRows(checkpoint.partitions, parentOf, budgets);
      writePartitions(rows);
      allocation = checkpoint.nextElementId;
      // Settled before armed, so a recurrence re-armed under the id it just ran is not deleted by its own settlement.
      for (const id of extras.settle ?? []) events.delete(id);
      writeEvents(extras.schedule ?? []);
      const highestSeq = (extras.schedule ?? []).reduce(
        (high, event) => Math.max(high, event.seq),
        -1,
      );
      if (highestSeq >= 0) seq = Math.max(seq, highestSeq + 1);
      writeLedger(extras);
      // The ending empties the queue in the same write (#395).
      if (extras.endedAt !== undefined) {
        events.clear();
        endedAt = extras.endedAt;
      }
    },

    isLaunched: () => launched,

    dirtyPartitions: () => [...dirty],

    recordDirty(names: readonly string[]): void {
      for (const name of names) {
        assertStorablePartitionName(name);
        dirty.add(name);
      }
    },

    discardDirty(names: readonly string[]): void {
      for (const name of names) dirty.delete(name);
    },

    pendingEvents: queued,

    pendingCount: () => events.size,

    pendingOf(owner: string) {
      let unkeyed = 0;
      const keyed = new Map<string, string>();
      for (const event of events.values()) {
        if (event.owner !== owner) continue;
        if (event.key === undefined) unkeyed += 1;
        else keyed.set(event.key, event.id);
      }
      return { unkeyed, keyed };
    },

    earliestEvent: (after = Number.MIN_SAFE_INTEGER) => queued().find((event) => event.due > after),

    nextDue: (at, taken) => queued().find((event) => event.due <= at && !taken.has(event.id)),

    nextSeq: () => seq,

    seats: (): readonly WorldSeatRecord[] =>
      [...roster.entries()].map(([player, row]) => ({ player, seat: row.seat })),

    seat(player: string, seat: number, seatedAt: number): void {
      roster.set(player, { seat, seatedAt });
    },

    activitySince(openedAt: number): number {
      recordingSince ??= openedAt;
      return recordingSince;
    },

    activityOf(seat: number): DeclaredSeatActivityStamp {
      if (recordingSince === undefined) throw activityBeforeEpochRefused();
      const chair = [...roster.values()].find((row) => row.seat === seat);
      const at = activity.get(seat);
      return {
        seat,
        // Null means not seen acting since recording began, a different answer from `since`.
        at: at === undefined ? null : at,
        // The later floor, or a newcomer reads idle for the whole life of the world (#423).
        since: Math.max(recordingSince, chair?.seatedAt ?? 0),
        tenancy: chair === undefined ? 'empty' : 'held',
      };
    },

    noticeBox: (seat: number): WorldNoticeBox => noticeBoxes.get(seat) ?? EMPTY_NOTICE_BOX,

    receipt: (player: string, orderId: string): WorldReceipt | undefined =>
      receipts.get(receiptKey(player, orderId)),

    receiptFloorAt: () => receiptFloor,

    clockSkewMs: () => skewMs,

    endedAt: () => endedAt,

    advanceClock(byMs: number): number {
      if (!Number.isFinite(byMs) || byMs < 0) {
        throw new Error(
          `A world's clock only ever moves forward, so it cannot be advanced by ${byMs}ms.`,
        );
      }
      skewMs += byMs;
      return skewMs;
    },

    partitionNames: () => [...partitions.keys()],

    stateVersion: () => stateVersion,

    elementIdKey: () => elementIdKey,

    nextElementId: () => allocation,

    migrate({ partitions: written, created, events: planned, toStateVersion }): void {
      const rows = rewrittenPartitionRows(written, parentOf, budgets);
      // Checked before anything lands, since a migration refused halfway is what this method must prevent.
      const minted = storablePartitionRows(created.created, budgets);
      writePartitions(rows);
      for (const row of minted) partitions.set(row.name, { parentId: row.parentId, json: row.json });
      writeEvents(planned);
      allocation = created.nextElementId;
      // Last: the version claims everything above is written.
      stateVersion = toStateVersion;
    },

    close(): void {
      // Nothing to release. Declared because a store is closed on the way out
      // and a host must not have to know which kind it holds.
    },
  };
}
