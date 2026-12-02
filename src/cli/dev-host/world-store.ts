// SQLite, not files: a checkpoint's partitions, dirty set and schedule must commit together, or a crash tears the world.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';

import type { DeclaredSeatActivityStamp, StoredPartition } from '../../world/contract.js';
import {
  EMPTY_NOTICE_BOX,
  isEmptyNoticeBox,
  type SettledNoticeBox,
  type WorldNoticeBox,
} from '../../world/notices.js';
import {
  assertPartitionWithinBudget,
  assertStorablePartitionName,
} from '../../world/partition-store.js';
import {
  activityBeforeEpochRefused,
  secondEndingRefused,
  rewrittenPartitionRows,
  storablePartitionRows,
  type WorldCheckpointExtras,
  type WorldSeatRecord,
  type WorldStore,
} from '../../world/host/index.js';
import type {
  WorldCreatedPartition,
  WorldGenesis,
  WorldMigrated,
  WorldSerialized,
} from '../../world/runner.js';
import { mintWorldElementIdKey } from '../../world/definition.js';
import type { PlannedEvent } from '../../world/schedule-api.js';
import type { WorldBudgets } from '../../world/budgets.js';
import type { WorldReceipt } from '../../world/orders.js';

export const REQUIRED_NODE_VERSION = '22.5.0';

export function worldStoreDir(projectRoot: string): string {
  return join(projectRoot, '.boardsmith-dev-world');
}

export function worldStorePath(projectRoot: string): string {
  return join(worldStoreDir(projectRoot), 'world.db');
}

// Never on shutdown, only on request. The lock file stays: a run that took a new one while this held the old would hold the world too.
export function resetWorldStore(projectRoot: string): boolean {
  const dir = worldStoreDir(projectRoot);
  if (!existsSync(dir)) return false;
  const path = worldStorePath(projectRoot);
  const kept = basename(lockPath(path));
  const hadWorld = readdirSync(dir).some((name) => name !== kept);
  const lock = takeWorldLock(path);
  try {
    for (const name of readdirSync(dir)) if (name !== kept) rmSync(join(dir, name), { recursive: true, force: true });
  } finally {
    lock.release();
  }
  return hadWorld;
}

export interface WorldLock {
  release(): void;
}

// Held on its own file for the whole run: a rules reload or worker stop closes the store, a gap a second run could take (#1040).
export function takeWorldLock(path: string, holder: { readonly port?: number } = {}): WorldLock {
  mkdirSync(dirname(path), { recursive: true });
  const db = new (loadSqlite().DatabaseSync)(lockPath(path));
  try {
    db.exec('PRAGMA locking_mode = EXCLUSIVE');
    db.exec('PRAGMA journal_mode = MEMORY');
    db.exec('BEGIN EXCLUSIVE');
    db.exec('COMMIT');
    writeFileSync(holderPath(path), JSON.stringify({ pid: process.pid, port: holder.port }));
  } catch (error) {
    db.close();
    throw (error as { errcode?: number }).errcode === SQLITE_BUSY ? heldElsewhere(path) : error;
  }
  heldLocks.add(db);
  return {
    release(): void {
      if (!heldLocks.delete(db)) return;
      db.close();
    },
  };
}

// Kept referenced: a lock connection nothing references is closed when collected, dropping its lock (#1673).
const heldLocks = new Set<SqliteDatabase>();

export function worldResetNotice(removed: boolean, dir: string): string {
  return removed
    ? `--reset: deleted the local world at ${dir}. The next command runs genesis again.`
    : `--reset: no local world at ${dir} yet, so there was nothing to delete.`;
}

export interface LocalWorldStore extends WorldStore {
  readonly path: string;

  presenceTold(): readonly { readonly seat: number; readonly closedAt: number | null }[];
  presenceOf(seat: number): { readonly closedAt: number | null } | undefined;
  tellPresent(seat: number): void;
  untellPresent(seat: number): void;
  stampPresenceClosedAt(seat: number, closedAt: number): void;
  committed(): WorldCommitted;
}

export interface WorldCommitted {
  readonly partitions: readonly { readonly name: string; readonly parentId: number; readonly json: unknown }[];
  readonly scheduled: readonly PlannedEvent[];
  readonly seats: readonly WorldSeatRecord[];
  readonly meta: Readonly<Record<string, string>>;
}

// One run per world (#881): two runs overwrite each other's partitions and fire the same events, so the file is held exclusively.
export function openWorldStore(
  path: string,
  budgets: WorldBudgets,
  holder: { readonly port?: number } = {},
): LocalWorldStore {
  mkdirSync(dirname(path), { recursive: true });
  const db = new (loadSqlite().DatabaseSync)(path);
  let closed = false;

  try {
    db.exec('PRAGMA locking_mode = EXCLUSIVE');
    // FULL, not NORMAL: NORMAL can lose the last commits if the machine dies, and surviving a closed laptop is this store's job.
    db.exec('PRAGMA journal_mode = WAL');
    writeFileSync(holderPath(path), JSON.stringify({ pid: process.pid, port: holder.port }));
    db.exec('PRAGMA synchronous = FULL');
    prepareSchema(db, path);
  } catch (error) {
    db.close();
    throw (error as { errcode?: number }).errcode === SQLITE_BUSY ? heldElsewhere(path) : error;
  }

  const stmt = {
    readPartition: db.prepare('SELECT parent_id, json FROM partitions WHERE name = ?'),
    writePartition: db.prepare(
      'INSERT INTO partitions (name, parent_id, json) VALUES (?, ?, ?) ' +
        'ON CONFLICT(name) DO UPDATE SET json = excluded.json',
    ),
    knownParent: db.prepare('SELECT parent_id FROM partitions WHERE name = ?'),
    listDirty: db.prepare('SELECT name FROM dirty ORDER BY name'),
    listPartitions: db.prepare('SELECT name FROM partitions ORDER BY name'),
    listPartitionRows: db.prepare('SELECT name, parent_id, json FROM partitions ORDER BY name'),
    readReceipt: db.prepare(
      'SELECT player, order_id, at, message FROM receipts WHERE player = ? AND order_id = ?',
    ),
    writeReceipt: db.prepare(
      'INSERT INTO receipts (player, order_id, at, message) VALUES (?, ?, ?, ?) ' +
        'ON CONFLICT(player, order_id) DO NOTHING',
    ),
    sweepReceipts: db.prepare('DELETE FROM receipts WHERE at < ?'),
    addDirty: db.prepare('INSERT INTO dirty (name) VALUES (?) ON CONFLICT(name) DO NOTHING'),
    clearDirty: db.prepare('DELETE FROM dirty WHERE name = ?'),
    listEvents: db.prepare(`${EVENT_COLUMNS} FROM scheduled ORDER BY due, seq`),
    countEvents: db.prepare('SELECT COUNT(*) AS count FROM scheduled'),
    ownerEvents: db.prepare('SELECT id, key FROM scheduled WHERE owner = ?'),
    earliestEventAfter: db.prepare(
      `${EVENT_COLUMNS} FROM scheduled WHERE due > ? ORDER BY due, seq LIMIT 1`,
    ),
    nextDue: db.prepare(
      `${EVENT_COLUMNS} FROM scheduled WHERE due <= ? ` +
        'AND id NOT IN (SELECT value FROM json_each(?)) ORDER BY due, seq LIMIT 1',
    ),
    writeEvent: db.prepare(
      'INSERT INTO scheduled (id, due, seq, key, owner, action, args, every_ms, attempts) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
        'ON CONFLICT(id) DO UPDATE SET due = excluded.due, seq = excluded.seq, key = excluded.key, ' +
        'owner = excluded.owner, action = excluded.action, args = excluded.args, ' +
        'every_ms = excluded.every_ms, attempts = excluded.attempts',
    ),
    deleteEvent: db.prepare('DELETE FROM scheduled WHERE id = ?'),
    deleteAllEvents: db.prepare('DELETE FROM scheduled'),
    listSeats: db.prepare('SELECT player, seat FROM seats ORDER BY seat'),
    readSeatOf: db.prepare('SELECT player, seated_at FROM seats WHERE seat = ?'),
    readActivity: db.prepare('SELECT at FROM seat_activity WHERE seat = ?'),
    writeActivity: db.prepare(
      'INSERT INTO seat_activity (seat, at) VALUES (?, ?) ' +
        'ON CONFLICT(seat) DO UPDATE SET at = max(at, excluded.at)',
    ),
    // seated_at is written once: moving it on reconnect would reset idleness, and the inactivity deadline could never be reached.
    writeSeat: db.prepare(
      'INSERT INTO seats (player, seat, seated_at) VALUES (?, ?, ?) ' +
        'ON CONFLICT(player) DO UPDATE SET seat = excluded.seat',
    ),
    // Deleted by both keys: a player who changed chairs since dispatch must not be retired by seat alone.
    deleteSeat: db.prepare('DELETE FROM seats WHERE player = ? AND seat = ?'),
    deleteSeatActivity: db.prepare('DELETE FROM seat_activity WHERE seat = ?'),
    listPresence: db.prepare('SELECT seat, closed_at FROM presence_told ORDER BY seat'),
    readPresence: db.prepare('SELECT closed_at FROM presence_told WHERE seat = ?'),
    writePresence: db.prepare(
      'INSERT INTO presence_told (seat, closed_at) VALUES (?, ?) ' +
        'ON CONFLICT(seat) DO UPDATE SET closed_at = excluded.closed_at',
    ),
    deletePresence: db.prepare('DELETE FROM presence_told WHERE seat = ?'),
    readNoticeBox: db.prepare('SELECT box FROM notice_boxes WHERE seat = ?'),
    writeNoticeBox: db.prepare(
      'INSERT INTO notice_boxes (seat, box) VALUES (?, ?) ' +
        'ON CONFLICT(seat) DO UPDATE SET box = excluded.box',
    ),
    deleteNoticeBox: db.prepare('DELETE FROM notice_boxes WHERE seat = ?'),
    readMeta: db.prepare('SELECT value FROM meta WHERE key = ?'),
    listMeta: db.prepare('SELECT key, value FROM meta ORDER BY key'),
    writeMeta: db.prepare(
      'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    ),
  };

  function meta(key: string): string | undefined {
    const row = stmt.readMeta.get(key) as { value: string } | undefined;
    return row?.value;
  }

  function parentOf(name: string): number | undefined {
    return (stmt.knownParent.get(name) as { parent_id: number } | undefined)?.parent_id;
  }

  function transact(body: () => void): void {
    transactOn(db, body);
  }

  return {
    path,

    async read(name: string): Promise<StoredPartition | undefined> {
      assertStorablePartitionName(name);
      const row = stmt.readPartition.get(name) as { parent_id: number; json: string } | undefined;
      if (!row) return undefined;
      return { parentId: row.parent_id, json: JSON.parse(row.json) as unknown };
    },

    // Checked before the transaction opens: a world marked launched with nothing in it is wedged forever.
    createOne(name: string, built: WorldCreatedPartition): void {
      if (stmt.knownParent.get(name) !== undefined) return;
      assertStorablePartitionName(name);
      const json = JSON.stringify(built.partition.json);
      assertPartitionWithinBudget(name, json, budgets);
      transact(() => {
        stmt.writePartition.run(name, built.partition.parentId, json);
        stmt.writeMeta.run(NEXT_ELEMENT_ID_KEY, String(built.nextElementId));
      });
    },

    async createAll(genesis: WorldGenesis, stateVersion = 0): Promise<void> {
      const rows = storablePartitionRows(genesis.partitions, budgets);
      transact(() => {
        for (const row of rows) stmt.writePartition.run(row.name, row.parentId, row.json);
        stmt.writeMeta.run(STATE_VERSION_KEY, String(stateVersion));
        stmt.writeMeta.run(NEXT_ELEMENT_ID_KEY, String(genesis.nextElementId));
        stmt.writeMeta.run(LAUNCHED_KEY, '1');
      });
    },

    async writeCheckpoint(
      checkpoint: WorldSerialized,
      extras: WorldCheckpointExtras = {},
    ): Promise<void> {
      const rows = rewrittenPartitionRows(checkpoint.partitions, parentOf, budgets);
      const endedAt = readEndedAt();
      if (extras.endedAt !== undefined && endedAt !== undefined) throw secondEndingRefused(endedAt);
      const schedule = extras.schedule ?? [];
      const settle = extras.settle ?? [];
      const highestSeq = schedule.reduce((high, event) => Math.max(high, event.seq), -1);

      transact(() => {
        writePartitions(rows);
        stmt.writeMeta.run(NEXT_ELEMENT_ID_KEY, String(checkpoint.nextElementId));
        // Settled before armed, so a recurrence that re-arms under the id it just ran is not deleted by its own settlement.
        for (const id of settle) stmt.deleteEvent.run(id);
        writeEvents(schedule);
        if (highestSeq >= 0) {
          stmt.writeMeta.run(SEQ_KEY, String(Math.max(readSeq(), highestSeq + 1)));
        }
        writeLedger(extras);
        if (extras.endedAt !== undefined) {
          stmt.deleteAllEvents.run();
          stmt.writeMeta.run(ENDED_AT_KEY, String(extras.endedAt));
        }
      });
    },

    isLaunched(): boolean {
      return meta(LAUNCHED_KEY) === '1';
    },

    dirtyPartitions(): readonly string[] {
      return (stmt.listDirty.all() as Array<{ name: string }>).map((row) => row.name);
    },

    recordDirty(names: readonly string[]): void {
      transact(() => {
        for (const name of names) {
          assertStorablePartitionName(name);
          stmt.addDirty.run(name);
        }
      });
    },

    discardDirty(names: readonly string[]): void {
      transact(() => {
        for (const name of names) stmt.clearDirty.run(name);
      });
    },

    pendingEvents(): readonly PlannedEvent[] {
      return (stmt.listEvents.all() as EventRow[]).map(plannedEvent);
    },

    pendingCount(): number {
      return (stmt.countEvents.get() as { count: number }).count;
    },

    pendingOf(owner: string) {
      const rows = stmt.ownerEvents.all(owner) as Array<{ id: string; key: string | null }>;
      let unkeyed = 0;
      const keyed = new Map<string, string>();
      for (const row of rows) {
        if (row.key === null) unkeyed += 1;
        else keyed.set(row.key, row.id);
      }
      return { unkeyed, keyed };
    },

    earliestEvent(after: number = Number.MIN_SAFE_INTEGER): PlannedEvent | undefined {
      const row = stmt.earliestEventAfter.get(after) as EventRow | undefined;
      return row === undefined ? undefined : plannedEvent(row);
    },

    nextDue(at: number, taken: ReadonlySet<string>): PlannedEvent | undefined {
      const row = stmt.nextDue.get(at, JSON.stringify([...taken])) as EventRow | undefined;
      return row === undefined ? undefined : plannedEvent(row);
    },

    nextSeq(): number {
      return readSeq();
    },

    seats(): readonly WorldSeatRecord[] {
      return stmt.listSeats.all() as WorldSeatRecord[];
    },

    seat(player: string, seat: number, seatedAt: number): void {
      stmt.writeSeat.run(player, seat, seatedAt);
    },

    presenceTold() {
      return (stmt.listPresence.all() as { seat: number; closed_at: number | null }[]).map(
        (row) => ({ seat: row.seat, closedAt: row.closed_at }),
      );
    },

    presenceOf(seat: number) {
      const row = stmt.readPresence.get(seat) as { closed_at: number | null } | undefined;
      return row === undefined ? undefined : { closedAt: row.closed_at };
    },

    tellPresent(seat: number): void {
      stmt.writePresence.run(seat, null);
    },

    untellPresent(seat: number): void {
      stmt.deletePresence.run(seat);
    },

    stampPresenceClosedAt(seat: number, closedAt: number): void {
      stmt.writePresence.run(seat, closedAt);
    },

    activitySince(openedAt: number): number {
      const stored = meta(ACTIVITY_SINCE_KEY);
      if (stored !== undefined) return Number(stored);
      transact(() => {
        stmt.writeMeta.run(ACTIVITY_SINCE_KEY, String(openedAt));
      });
      return openedAt;
    },

    activityOf(seat: number): DeclaredSeatActivityStamp {
      const row = stmt.readActivity.get(seat) as { at: number } | undefined;
      const chair = stmt.readSeatOf.get(seat) as
        | { player: string; seated_at: number | null }
        | undefined;
      return {
        seat,
        at: row === undefined ? null : row.at,
        // The later of the two floors: measuring a newcomer from the world's epoch would report them idle for the world's whole life (#423).
        since: Math.max(recordingSince(), chair?.seated_at ?? 0),
        tenancy: chair === undefined ? 'empty' : 'held',
      };
    },

    noticeBox(seat: number): WorldNoticeBox {
      const row = stmt.readNoticeBox.get(seat) as { box: string } | undefined;
      return row === undefined ? EMPTY_NOTICE_BOX : (JSON.parse(row.box) as WorldNoticeBox);
    },

    receipt(player: string, orderId: string): WorldReceipt | undefined {
      const row = stmt.readReceipt.get(player, orderId) as ReceiptRow | undefined;
      if (row === undefined) return undefined;
      return {
        orderId: row.order_id,
        player: row.player,
        at: row.at,
        ...(row.message === null ? {} : { message: row.message }),
      };
    },

    receiptFloorAt(): number {
      return readReceiptFloor();
    },

    clockSkewMs(): number {
      return readClockSkew();
    },

    endedAt(): number | undefined {
      return readEndedAt();
    },

    advanceClock(byMs: number): number {
      if (!Number.isFinite(byMs) || byMs < 0) {
        throw new Error(
          `A world's clock only ever moves forward, so it cannot be advanced by ${byMs}ms.`,
        );
      }
      const total = readClockSkew() + byMs;
      transact(() => {
        stmt.writeMeta.run(CLOCK_SKEW_KEY, String(total));
      });
      return total;
    },

    partitionNames(): readonly string[] {
      return (stmt.listPartitions.all() as Array<{ name: string }>).map((row) => row.name);
    },

    committed(): WorldCommitted {
      const rows = stmt.listPartitionRows.all() as Array<{ name: string; parent_id: number; json: string }>;
      const metaRows = stmt.listMeta.all() as Array<{ key: string; value: string }>;
      return {
        partitions: rows.map((row) => ({ name: row.name, parentId: row.parent_id, json: JSON.parse(row.json) as unknown })),
        scheduled: (stmt.listEvents.all() as EventRow[]).map(plannedEvent),
        seats: stmt.listSeats.all() as WorldSeatRecord[],
        meta: Object.fromEntries(metaRows.map((row) => [row.key, row.value])),
      };
    },

    stateVersion(): number {
      const stored = meta(STATE_VERSION_KEY);
      return stored === undefined ? 0 : Number(stored);
    },

    nextElementId(): number | undefined {
      const stored = meta(NEXT_ELEMENT_ID_KEY);
      return stored === undefined ? undefined : Number(stored);
    },

    elementIdKey(): string {
      const stored = meta(ELEMENT_ID_KEY_KEY);
      if (stored === undefined) {
        throw new Error(
          `The local world store at ${path} has no element id key, which every store this ` +
            `BoardSmith creates is given when it is created. Its world's ids cannot be read ` +
            `without it: run \`boardsmith dev --reset\` to start this world again from genesis.`,
        );
      }
      return stored;
    },

    migrate({ partitions, created, events, toStateVersion }): void {
      const rows = rewrittenPartitionRows(partitions, parentOf, budgets);
      rows.push(...storablePartitionRows(created.created, budgets));
      transact(() => {
        writePartitions(rows);
        writeEvents(events);
        stmt.writeMeta.run(NEXT_ELEMENT_ID_KEY, String(created.nextElementId));
        stmt.writeMeta.run(STATE_VERSION_KEY, String(toStateVersion));
      });
    },

    close(): void {
      if (closed) return;
      closed = true;
      db.close();
    },
  };

  // No zero default: an epoch of 0 reads every seat as 56 years idle and trips the irreversible cleanup deadline (#383).
  function recordingSince(): number {
    const stored = meta(ACTIVITY_SINCE_KEY);
    if (stored === undefined) {
      throw activityBeforeEpochRefused();
    }
    return Number(stored);
  }

  function writeNoticeBoxes(settled: readonly SettledNoticeBox[]): void {
    for (const { seat, box } of settled) {
      if (isEmptyNoticeBox(box)) stmt.deleteNoticeBox.run(seat);
      else stmt.writeNoticeBox.run(seat, JSON.stringify(box));
    }
  }

  // In the partitions' transaction, so a refused checkpoint writes no receipt and the floor moves only with its sweep (#195).
  function writeLedger(extras: WorldCheckpointExtras): void {
    if (extras.receipt !== undefined) {
      const { player, orderId, at, message } = extras.receipt;
      stmt.writeReceipt.run(player, orderId, at, message ?? null);
    }
    if (extras.receiptFloorAt !== undefined && extras.receiptFloorAt > readReceiptFloor()) {
      stmt.sweepReceipts.run(extras.receiptFloorAt);
      stmt.writeMeta.run(RECEIPT_FLOOR_KEY, String(extras.receiptFloorAt));
    }
    if (extras.activity !== undefined) {
      stmt.writeActivity.run(extras.activity.seat, extras.activity.at);
    }
    writeNoticeBoxes(extras.notices ?? []);
    // The vacate is in the checkpoint's transaction, so a refused checkpoint leaves the chair held and the estate standing (#278).
    if (extras.vacate === undefined) return;
    const released = stmt.deleteSeat.run(extras.vacate.player, extras.vacate.seat) as {
      changes: number | bigint;
    };
    // Only when a row was released: clearing the mark anyway would reset the idleness of whoever still sits there.
    if (Number(released.changes) > 0) {
      stmt.deleteSeatActivity.run(extras.vacate.seat);
      stmt.deletePresence.run(extras.vacate.seat);
      stmt.deleteNoticeBox.run(extras.vacate.seat);
    }
  }

  function writePartitions(
    rows: readonly { name: string; parentId: number; json: string }[],
  ): void {
    for (const row of rows) {
      stmt.writePartition.run(row.name, row.parentId, row.json);
      stmt.clearDirty.run(row.name);
    }
  }

  function writeEvents(events: readonly PlannedEvent[]): void {
    for (const event of events) {
      stmt.writeEvent.run(
        event.id,
        event.due,
        event.seq,
        event.key ?? null,
        event.owner,
        event.action,
        JSON.stringify(event.args),
        event.everyMs ?? null,
        event.attempts,
      );
    }
  }

  function readReceiptFloor(): number {
    const stored = meta(RECEIPT_FLOOR_KEY);
    return stored === undefined ? 0 : Number(stored);
  }

  function readClockSkew(): number {
    const stored = meta(CLOCK_SKEW_KEY);
    return stored === undefined ? 0 : Number(stored);
  }

  function readEndedAt(): number | undefined {
    const stored = meta(ENDED_AT_KEY);
    return stored === undefined ? undefined : Number(stored);
  }

  function readSeq(): number {
    const stored = meta(SEQ_KEY);
    return stored === undefined ? 0 : Number(stored);
  }
}

interface ReceiptRow {
  player: string;
  order_id: string;
  at: number;
  message: string | null;
}

const EVENT_COLUMNS = 'SELECT id, due, seq, key, owner, action, args, every_ms, attempts';

interface EventRow {
  id: string;
  due: number;
  seq: number;
  key: string | null;
  owner: string;
  action: string;
  args: string;
  every_ms: number | null;
  attempts: number;
}

function plannedEvent(row: EventRow): PlannedEvent {
  return {
    id: row.id,
    due: row.due,
    seq: row.seq,
    owner: row.owner,
    action: row.action,
    args: JSON.parse(row.args) as Record<string, unknown>,
    attempts: row.attempts,
    ...(row.key === null ? {} : { key: row.key }),
    ...(row.every_ms === null ? {} : { everyMs: row.every_ms }),
  };
}

const LAUNCHED_KEY = 'launched';
const SEQ_KEY = 'seq';
const RECEIPT_FLOOR_KEY = 'receiptFloor';
const CLOCK_SKEW_KEY = 'clockSkew';
const STATE_VERSION_KEY = 'stateVersion';
const ENDED_AT_KEY = 'endedAt';
const NEXT_ELEMENT_ID_KEY = 'nextElementId';
const ELEMENT_ID_KEY_KEY = 'elementIdKey';
const ACTIVITY_SINCE_KEY = 'activitySince';
const SCHEMA_VERSION_KEY = 'schemaVersion';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS partitions (
  name TEXT PRIMARY KEY,
  parent_id INTEGER NOT NULL,
  json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS dirty (name TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS scheduled (
  id TEXT PRIMARY KEY,
  due INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  key TEXT,
  owner TEXT NOT NULL,
  action TEXT NOT NULL,
  args TEXT NOT NULL,
  every_ms INTEGER,
  attempts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS scheduled_due ON scheduled (due, seq);
CREATE TABLE IF NOT EXISTS seats (
  player TEXT PRIMARY KEY,
  seat INTEGER NOT NULL,
  seated_at INTEGER
);
CREATE TABLE IF NOT EXISTS seat_activity (
  seat INTEGER PRIMARY KEY,
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS presence_told (
  seat INTEGER PRIMARY KEY,
  closed_at INTEGER
);
-- One row per seat that has notices waiting (ShufflewickPub #521); the box is
-- the JSON WorldNoticeBox, bounded by perSeat x noticeMaxBytes.
CREATE TABLE IF NOT EXISTS notice_boxes (
  seat INTEGER PRIMARY KEY,
  box TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS receipts (
  player TEXT NOT NULL,
  order_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  message TEXT,
  PRIMARY KEY (player, order_id)
);
CREATE INDEX IF NOT EXISTS receipts_at ON receipts (at);
`;

const SCHEMA_VERSION = '8';

const FIRST_KEYED_LAYOUT = 8;

// Reads the layout before writing any of it: creating tables first left them inside a store it then refused.
function prepareSchema(db: SqliteDatabase, path: string): void {
  const stored = storedLayout(db);
  if (stored === undefined) {
    transactOn(db, () => {
      db.exec(SCHEMA);
      db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run(
        SCHEMA_VERSION_KEY,
        SCHEMA_VERSION,
      );
      db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run(
        ELEMENT_ID_KEY_KEY,
        mintWorldElementIdKey(),
      );
    });
    return;
  }
  if (stored !== SCHEMA_VERSION) throw unreadableLayout(stored, path);
}

const SQLITE_BUSY = 5;

function lockPath(path: string): string {
  return `${path}.lock`;
}

function holderPath(path: string): string {
  return `${path}.holder`;
}

function heldElsewhere(path: string): Error {
  let held: { pid?: number; port?: number } = {};
  try {
    held = JSON.parse(readFileSync(holderPath(path), 'utf8')) as typeof held;
  } catch {
    // Any failure only leaves the run unnamed: the refusal below stands either way.
  }
  const who =
    held.pid === undefined
      ? 'another `boardsmith dev` (it did not record its pid)'
      : `another \`boardsmith dev\` (pid ${held.pid}${held.port === undefined ? '' : `, port ${held.port}`})`;
  return new Error(
    `The world at ${path} is already open in ${who}. Two runs on one world overwrite each ` +
      `other's rooms and both fire its scheduled events, so this one will not open it. Stop that ` +
      `run (Ctrl+C in its terminal${held.pid === undefined ? '' : `, or \`kill ${held.pid}\``}) and start this one again.`,
  );
}

function storedLayout(db: SqliteDatabase): string | undefined {
  const table = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'")
    .get();
  if (table === undefined) return undefined;
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(SCHEMA_VERSION_KEY) as
    | { value: string }
    | undefined;
  return row?.value;
}

function unreadableLayout(stored: string, path: string): Error {
  const ahead = Number(stored) > Number(SCHEMA_VERSION);
  const unkeyed = !ahead && Number(stored) < FIRST_KEYED_LAYOUT;
  return new Error(
    `The local world store at ${path} was written by BoardSmith's world store layout ` +
      `${stored}, and this BoardSmith reads layout ${SCHEMA_VERSION}. ` +
      (ahead
        ? `It was written by a newer BoardSmith than this one: update BoardSmith to open this ` +
          `world, rather than moving it backwards onto rules that would read it wrong.`
        : (unkeyed
            ? `That world's element ids are its bare creation counter, which let a seat count ` +
              `the elements created where it could not see them; this BoardSmith keys every ` +
              `world's ids with a secret kept in its store (#482), and an unkeyed world cannot ` +
              `be carried across. `
            : '') +
          `There is no upgrade from layout ${stored}: run \`boardsmith dev --reset\` to start ` +
          `this world again from genesis, or move the directory aside if you want to keep it.`),
  );
}

// IMMEDIATE takes the write lock at BEGIN; a deferred transaction meeting a busy database fails partway and tears the checkpoint.
function transactOn(db: SqliteDatabase, body: () => void): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    body();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

interface SqliteStatement {
  run(...params: Array<string | number | null>): unknown;
  get(...params: Array<string | number | null>): unknown;
  all(...params: Array<string | number | null>): unknown[];
}
interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}
interface SqliteModule {
  DatabaseSync: new (path: string) => SqliteDatabase;
}

// No fallback store; swaps emitWarning only for this import, since a warning listener cannot suppress Node's SQLite ExperimentalWarning.
function loadSqlite(): SqliteModule {
  assertNodeSupportsSqlite();
  const emitWarning = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]): void => {
    const name = typeof warning === 'string' ? String(rest[0] ?? '') : warning.name;
    const message = typeof warning === 'string' ? warning : warning.message;
    if (name === 'ExperimentalWarning' && message.includes('SQLite')) return;
    (emitWarning as (...args: unknown[]) => void)(warning, ...rest);
  }) as typeof process.emitWarning;
  try {
    return createRequire(import.meta.url)('node:sqlite') as SqliteModule;
  } finally {
    process.emitWarning = emitWarning;
  }
}

export function assertNodeSupportsSqlite(version: string = process.versions.node): void {
  if (atLeast(version, REQUIRED_NODE_VERSION)) return;
  throw new Error(
    `A persistent world needs Node ${REQUIRED_NODE_VERSION} or newer, and this is Node ${version}. ` +
      `BoardSmith keeps a world's partitions, schedule and roster in SQLite through Node's own ` +
      `\`node:sqlite\`, which arrived in ${REQUIRED_NODE_VERSION}; there is no fallback, because a ` +
      `world that ran without durable storage would look exactly like a working one until the ` +
      `restart it exists to survive. Install Node ${REQUIRED_NODE_VERSION} or newer -- ` +
      `\`nvm install 22\` if you use nvm -- and run \`boardsmith dev\` again.`,
  );
}

function atLeast(version: string, floor: string): boolean {
  const parts = (text: string): number[] =>
    text.split('-')[0].split('.').map((part) => Number(part) || 0);
  const actual = parts(version);
  const wanted = parts(floor);
  for (let index = 0; index < wanted.length; index += 1) {
    const left = actual[index] ?? 0;
    if (left !== wanted[index]) return left > wanted[index];
  }
  return true;
}
