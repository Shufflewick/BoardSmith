import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdirSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

import { worldBudgets } from '../../world/budgets.js';
import { readDistDir } from '../lib/zip.js';
import { generateGitignore } from '../lib/project-scaffold.js';
import { assertWorldProjectForReset } from '../commands/dev.js';
import type { PlannedEvent } from '../../world/schedule-api.js';
import type { WorldGenesis, WorldSerialized } from '../../world/runner.js';
import {
  assertNodeSupportsSqlite,
  openWorldStore,
  resetWorldStore,
  worldStoreDir,
  worldStorePath,
  worldResetNotice,
  REQUIRED_NODE_VERSION,
  type LocalWorldStore,
} from './world-store.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { createMemoryWorldStore } from '../../testing/memory-world-store.js';
import { activityBeforeEpochRefused, type WorldStore } from '../../world/host/store.js';

const cp = (
  partitions: Record<string, string>,
  nextElementId = 1_000_100,
): WorldSerialized => ({ partitions, nextElementId });

const BUDGETS = worldBudgets();

const SEATED_AT = 1_700_000_000_000;

function event(over: Partial<PlannedEvent> = {}): PlannedEvent {
  return {
    id: 'e1',
    due: 1_000,
    seq: 0,
    owner: 'player-a',
    action: 'tick',
    args: {},
    attempts: 0,
    ...over,
  };
}

// Older layouts are made through SQLite directly, since the store only writes its current one.
function rawExec(path: string, ...statements: readonly string[]): void {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
    DatabaseSync: new (file: string) => {
      exec(sql: string): void;
      prepare(sql: string): { all(): unknown[] };
      close(): void;
    };
  };
  const db = new DatabaseSync(path);
  try {
    for (const statement of statements) db.exec(statement);
  } finally {
    db.close();
  }
}

function rawRows(path: string, sql: string): Record<string, unknown>[] {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
    DatabaseSync: new (file: string) => {
      prepare(sql: string): { all(): unknown[] };
      close(): void;
    };
  };
  const db = new DatabaseSync(path);
  try {
    return db.prepare(sql).all() as Record<string, unknown>[];
  } finally {
    db.close();
  }
}

function layoutOf(path: string): string | undefined {
  const [row] = rawRows(path, "SELECT value FROM meta WHERE key = 'schemaVersion'");
  return row?.value as string | undefined;
}

function rewindToLayout7(path: string): void {
  rawExec(
    path,
    "DELETE FROM meta WHERE key = 'elementIdKey'",
    "UPDATE meta SET value = '7' WHERE key = 'schemaVersion'",
  );
}

function keyOf(path: string): string | undefined {
  const [row] = rawRows(path, "SELECT value FROM meta WHERE key = 'elementIdKey'");
  return row?.value as string | undefined;
}

describe('the local world store', () => {
  let root: string;
  let store: LocalWorldStore;

  beforeEach(() => {
    root = tempTree('bs-world-store-');
    store = openWorldStore(worldStorePath(root), BUDGETS);
  });

  afterEach(() => {
    store.close();
  });

  describe('where it lives', () => {
    it('is a directory beside boardsmith.json, so one ignore rule covers every file SQLite owns', () => {
      expect(worldStoreDir(root)).toBe(join(root, '.boardsmith-dev-world'));
      expect(worldStorePath(root)).toBe(join(root, '.boardsmith-dev-world', 'world.db'));
    });

    it('is not under .boardsmith/, where the commands build and delete their rules bundles', () => {
      expect(worldStoreDir(root).includes(`${join(root, '.boardsmith')}/`)).toBe(false);
    });

    it('is created on open, so the first run of a world that has never been played is not an error', () => {
      expect(existsSync(worldStorePath(root))).toBe(true);
      expect(store.isLaunched()).toBe(false);
    });
  });

  describe("the world's element id key (#482)", () => {
    it('is minted when the store is created, as this host creates the world', () => {
      expect(store.elementIdKey()).toMatch(/^[0-9a-f]{24}$/);
    });

    it('is the same key on every later open, so the world reads its own ids back', () => {
      const key = store.elementIdKey();
      store.close();
      store = openWorldStore(worldStorePath(root), BUDGETS);
      expect(store.elementIdKey()).toBe(key);
    });

    it('is a different key for a different world', () => {
      const other = openWorldStore(worldStorePath(tempTree('bs-world-store-other-')), BUDGETS);
      try {
        expect(other.elementIdKey()).not.toBe(store.elementIdKey());
      } finally {
        other.close();
      }
    });
  });

  function born(partitions: Record<string, { parentId: number; json: unknown }>): WorldGenesis {
    return { partitions: partitions as WorldGenesis['partitions'], nextElementId: 1_000_100 };
  }

  describe('genesis', () => {
    it('writes the partitions and the launched flag together', async () => {
      await store.createAll(
        born({
          world: { parentId: 0, json: { name: 'world' } },
          'room/lobby': { parentId: 1, json: { name: 'lobby' } },
        }),
      );
      expect(store.isLaunched()).toBe(true);
      expect(await store.read('world')).toEqual({ parentId: 0, json: { name: 'world' } });
      expect(await store.read('room/lobby')).toEqual({ parentId: 1, json: { name: 'lobby' } });
    });

    it('answers undefined for a partition this world does not have', async () => {
      expect(await store.read('room/nowhere')).toBeUndefined();
    });

    it('writes NOTHING when one partition name is unstorable, launched flag included', async () => {
      // defineProperty, because { __proto__: x } sets the prototype instead of creating the key.
      const records: Record<string, { parentId: number; json: unknown }> = Object.create(null);
      records.world = { parentId: 0, json: { name: 'world' } };
      Object.defineProperty(records, '__proto__', {
        value: { parentId: 1, json: {} },
        enumerable: true,
      });
      await expect(store.createAll(born(records))).rejects.toThrow(/reserved by JavaScript objects/);
      expect(store.isLaunched()).toBe(false);
      expect(await store.read('world')).toBeUndefined();
    });

    it('refuses a partition over the budget it was GIVEN, not a hardcoded one', async () => {
      const small = openWorldStore(join(root, 'small', 'world.db'), worldBudgets({ partitionMaxBytes: 64 }));
      try {
        await expect(
          small.createAll(born({ world: { parentId: 0, json: { pad: 'x'.repeat(200) } } })),
        ).rejects.toThrow(/over the 64-byte limit/);
      } finally {
        small.close();
      }
    });
  });

  describe('the dirty set', () => {
    it('accumulates what commands dirtied, without duplicates', () => {
      store.recordDirty(['room/a', 'room/b']);
      store.recordDirty(['room/b', 'room/c']);
      expect(store.dirtyPartitions()).toEqual(['room/a', 'room/b', 'room/c']);
    });

    it('is cleared for exactly the partitions a checkpoint wrote', async () => {
      await store.createAll(
        born({ 'room/a': { parentId: 1, json: {} }, 'room/b': { parentId: 1, json: {} } }),
      );
      store.recordDirty(['room/a', 'room/b']);
      await store.writeCheckpoint(cp({ 'room/a': '{"n":1}' }));
      expect(store.dirtyPartitions()).toEqual(['room/b']);
    });

    it('can be discarded by a host that threw its resident world away (#167)', async () => {
      store.recordDirty(['room/a', 'room/b']);
      store.discardDirty(['room/a']);
      expect(store.dirtyPartitions()).toEqual(['room/b']);
      store.discardDirty(store.dirtyPartitions());
      expect(store.dirtyPartitions()).toEqual([]);
    });
  });

  describe('a checkpoint', () => {
    beforeEach(async () => {
      await store.createAll(born({ 'room/a': { parentId: 1, json: { n: 0 } } }));
    });

    it('records the allocation stamp its bytes were minted under (#224)', async () => {
      await store.writeCheckpoint(cp({ 'room/a': '{"n":7}' }, 1_000_250));
      expect(store.nextElementId()).toBe(1_000_250);
    });

    it('leaves the stamp where it was when the checkpoint is refused', async () => {
      await store.writeCheckpoint(cp({ 'room/a': '{"n":7}' }, 1_000_250));
      await expect(store.writeCheckpoint(cp({ 'room/ghost': '{}' }, 1_000_900))).rejects.toThrow(
        /neither read nor created/,
      );
      expect(store.nextElementId()).toBe(1_000_250);
    });

    it('rewrites a partition without re-parenting it', async () => {
      await store.writeCheckpoint(cp({ 'room/a': '{"n":7}' }));
      expect(await store.read('room/a')).toEqual({ parentId: 1, json: { n: 7 } });
    });

    it('refuses a partition the store has never seen, because it cannot know where it hangs', async () => {
      await expect(store.writeCheckpoint(cp({ 'room/ghost': '{}' }))).rejects.toThrow(
        /neither read nor created/,
      );
    });

    it('writes nothing at all when one named partition is unknown', async () => {
      await expect(
        store.writeCheckpoint(cp({ 'room/a': '{"n":7}', 'room/ghost': '{}' })),
      ).rejects.toThrow(/neither read nor created/);
      expect(await store.read('room/a')).toEqual({ parentId: 1, json: { n: 0 } });
    });

    it('settles the events it ran and arms the ones it scheduled', async () => {
      await store.writeCheckpoint(cp({}), { schedule: [event({ id: 'e1', due: 100, seq: 0 })] });
      await store.writeCheckpoint(cp({ 'room/a': '{"n":1}' }),
        { settle: ['e1'], schedule: [event({ id: 'e2', due: 200, seq: 1 })] },
      );
      expect(store.pendingEvents().map((e) => e.id)).toEqual(['e2']);
    });

    it('advances the sequence with the events that used it', async () => {
      expect(store.nextSeq()).toBe(0);
      await store.writeCheckpoint(cp({}), { schedule: [event({ id: 'e1', seq: 4 })] });
      expect(store.nextSeq()).toBe(5);
    });

    it('leaves the sequence where it was when the checkpoint is refused', async () => {
      await store.writeCheckpoint(cp({}), { schedule: [event({ id: 'e1', seq: 4 })] });
      await expect(
        store.writeCheckpoint(cp({ 'room/ghost': '{}' }), { schedule: [event({ id: 'e2', seq: 9 })] }),
      ).rejects.toThrow();
      expect(store.nextSeq()).toBe(5);
      expect(store.pendingEvents().map((e) => e.id)).toEqual(['e1']);
    });
  });

  describe('the receipt ledger (#195)', () => {
    beforeEach(async () => {
      await store.createAll(born({ 'room/a': { parentId: 1, json: { n: 0 } } }));
    });

    it('writes a receipt in the same transaction as the effects it belongs to', async () => {
      await store.writeCheckpoint(cp({ 'room/a': '{"n":1}' }),
        { receipt: { orderId: 'o1', player: 'seat-3', at: 500, message: 'Colony founded.' } },
      );
      expect(store.receipt('seat-3', 'o1')).toEqual({
        orderId: 'o1',
        player: 'seat-3',
        at: 500,
        message: 'Colony founded.',
      });
    });

    it('writes no receipt when the checkpoint is refused, so an order nothing changed has none', async () => {
      await expect(
        store.writeCheckpoint(cp({ 'room/ghost': '{}' }),
          { receipt: { orderId: 'o1', player: 'seat-3', at: 500 } },
        ),
      ).rejects.toThrow();
      expect(store.receipt('seat-3', 'o1')).toBeUndefined();
    });

    it('keeps one seat out of another seat\'s ledger', async () => {
      await store.writeCheckpoint(cp({}), { receipt: { orderId: 'o1', player: 'seat-3', at: 500 } });
      expect(store.receipt('seat-4', 'o1')).toBeUndefined();
    });

    it('keeps a receipt with no message, which is still an answer', async () => {
      await store.writeCheckpoint(cp({}), { receipt: { orderId: 'o1', player: 'seat-3', at: 500 } });
      expect(store.receipt('seat-3', 'o1')).toEqual({ orderId: 'o1', player: 'seat-3', at: 500 });
    });

    it('survives a reopen, which is the whole point of a durable receipt', async () => {
      await store.writeCheckpoint(cp({}), { receipt: { orderId: 'o1', player: 'seat-3', at: 500 } });
      store.close();
      store = openWorldStore(worldStorePath(root), BUDGETS);
      expect(store.receipt('seat-3', 'o1')?.orderId).toBe('o1');
    });

    it('starts with a floor of zero: a new world has swept nothing', () => {
      expect(store.receiptFloorAt()).toBe(0);
    });

    it('sweeps to the floor it is given and remembers where it swept to', async () => {
      await store.writeCheckpoint(cp({}), { receipt: { orderId: 'old', player: 'seat-3', at: 100 } });
      await store.writeCheckpoint(cp({}),
        { receipt: { orderId: 'new', player: 'seat-3', at: 900 }, receiptFloorAt: 500 },
      );
      expect(store.receipt('seat-3', 'old')).toBeUndefined();
      expect(store.receipt('seat-3', 'new')?.orderId).toBe('new');
      expect(store.receiptFloorAt()).toBe(500);
    });

    it('keeps a receipt written exactly at the floor', async () => {
      await store.writeCheckpoint(cp({}), { receipt: { orderId: 'edge', player: 'seat-3', at: 500 } });
      await store.writeCheckpoint(cp({}), { receiptFloorAt: 500 });
      expect(store.receipt('seat-3', 'edge')?.orderId).toBe('edge');
    });
  });

  describe('the schedule', () => {
    it('orders by (due, seq), so two events in one millisecond keep their insertion order', async () => {
      await store.writeCheckpoint(cp({}),
        {
          schedule: [
            event({ id: 'late', due: 200, seq: 0 }),
            event({ id: 'second', due: 100, seq: 2 }),
            event({ id: 'first', due: 100, seq: 1 }),
          ],
        },
      );
      expect(store.pendingEvents().map((e) => e.id)).toEqual(['first', 'second', 'late']);
    });

    it('round-trips every field a planned event carries', async () => {
      const planned = event({
        id: 'raid',
        due: 5_000,
        seq: 3,
        key: 'raid:north',
        owner: 'world:self',
        action: 'raid',
        args: { target: 'north', size: 4 },
        everyMs: 60_000,
        attempts: 2,
      });
      await store.writeCheckpoint(cp({}), { schedule: [planned] });
      expect(store.pendingEvents()).toEqual([planned]);
    });

    it('leaves a one-shot with no key and no interval, rather than nulls a drain would have to read past', async () => {
      await store.writeCheckpoint(cp({}), { schedule: [event({ id: 'once' })] });
      const [pending] = store.pendingEvents();
      expect('key' in pending).toBe(false);
      expect('everyMs' in pending).toBe(false);
    });

    it('replaces an event written again under the same id, which is how a recurrence re-arms', async () => {
      await store.writeCheckpoint(cp({}), { schedule: [event({ id: 'tick', due: 100, everyMs: 50 })] });
      await store.writeCheckpoint(cp({}), { schedule: [event({ id: 'tick', due: 150, everyMs: 50 })] });
      expect(store.pendingEvents()).toHaveLength(1);
      expect(store.pendingEvents()[0].due).toBe(150);
    });
  });

  describe('the roster', () => {
    it('records which player holds which seat', () => {
      store.seat('player-a', 1, SEATED_AT);
      store.seat('player-b', 2, SEATED_AT);
      expect(store.seats()).toEqual([
        { player: 'player-a', seat: 1 },
        { player: 'player-b', seat: 2 },
      ]);
    });

    it('is free to re-seat a player in the seat they already hold, which is what a reconnect looks like', () => {
      store.seat('player-a', 1, SEATED_AT);
      store.seat('player-a', 1, SEATED_AT);
      expect(store.seats()).toEqual([{ player: 'player-a', seat: 1 }]);
    });

    it('measures a newcomer from when they SAT DOWN, not from when the world began recording', () => {
      store.activitySince(SEATED_AT - 400 * 86_400_000);
      store.seat('player-a', 1, SEATED_AT);

      const stamp = store.activityOf(1);
      expect(stamp.at).toBeNull();
      expect(stamp.since).toBe(SEATED_AT);
      expect(stamp.tenancy).toBe('held');
    });

    it('answers an EMPTY chair, which is not the same as a silent one', () => {
      store.activitySince(SEATED_AT);
      store.seat('player-a', 1, SEATED_AT);

      expect(store.activityOf(2)).toEqual({
        seat: 2,
        at: null,
        since: SEATED_AT,
        tenancy: 'empty',
      });
    });
  });

  describe("the world's clock advance (#216)", () => {
    it('starts level with the wall clock', () => {
      expect(store.clockSkewMs()).toBe(0);
    });

    it('accumulates every advance and answers the running total', () => {
      expect(store.advanceClock(600_000)).toBe(600_000);
      expect(store.advanceClock(14_000)).toBe(614_000);
      expect(store.clockSkewMs()).toBe(614_000);
    });

    it('is still there for the next host to open this world', () => {
      store.advanceClock(600_000);
      store.close();
      const reopened = openWorldStore(worldStorePath(root), BUDGETS);
      expect(reopened.clockSkewMs()).toBe(600_000);
      reopened.close();
    });

    it('refuses to move a world\'s clock backwards', () => {
      expect(() => store.advanceClock(-1)).toThrow(/only ever moves forward/);
      expect(store.clockSkewMs()).toBe(0);
    });
  });

  describe("a seat's activity watermark (ShufflewickPub #383)", () => {
    it('opens a world by recording WHEN it began recording, so nobody is retroactively idle', () => {
      const opened = store.activitySince(5_000);
      expect(opened).toBe(5_000);
      expect(store.activityOf(3)).toEqual({
        seat: 3,
        at: null,
        since: 5_000,
        tenancy: 'empty',
      });
    });

    it('fixes the recording epoch on the FIRST open and never moves it again', () => {
      store.activitySince(5_000);
      expect(store.activitySince(9_000_000)).toBe(5_000);
      expect(store.activityOf(3).since).toBe(5_000);
    });

    it('remembers a seat\'s last accepted arrival, per seat', () => {
      store.activitySince(5_000);
      store.writeCheckpoint(cp({}), { activity: { seat: 1, at: 10_000 } });
      store.writeCheckpoint(cp({}), { activity: { seat: 2, at: 12_000 } });

      expect(store.activityOf(1)).toEqual({
        seat: 1,
        at: 10_000,
        since: 5_000,
        tenancy: 'empty',
      });
      expect(store.activityOf(2)).toEqual({
        seat: 2,
        at: 12_000,
        since: 5_000,
        tenancy: 'empty',
      });
      expect(store.activityOf(3).at).toBeNull();
    });

    it('is still there for the next host to open this world', () => {
      store.activitySince(5_000);
      store.writeCheckpoint(cp({}), { activity: { seat: 1, at: 10_000 } });
      store.close();

      const reopened = openWorldStore(worldStorePath(root), BUDGETS);
      expect(reopened.activitySince(90_000)).toBe(5_000);
      expect(reopened.activityOf(1)).toEqual({
        seat: 1,
        at: 10_000,
        since: 5_000,
        tenancy: 'empty',
      });
      reopened.close();
    });
  });

  describe('the presence ledger (#339)', () => {
    it('starts with nobody told present', () => {
      expect(store.presenceTold()).toEqual([]);
    });

    it('records a seat told present, the instant its last socket went, and a seat told it left', () => {
      store.tellPresent(1);
      store.tellPresent(2);
      store.stampPresenceClosedAt(2, 40_000);
      store.tellPresent(3);
      store.untellPresent(3);

      expect(store.presenceTold()).toEqual([
        { seat: 1, closedAt: null },
        { seat: 2, closedAt: 40_000 },
      ]);
      expect(store.presenceOf(2)).toEqual({ closedAt: 40_000 });
      expect(store.presenceOf(3)).toBeUndefined();
    });

    it('clears the stamp when the seat is told present again', () => {
      store.tellPresent(1);
      store.stampPresenceClosedAt(1, 40_000);
      store.tellPresent(1);
      expect(store.presenceOf(1)).toEqual({ closedAt: null });
    });

    it('is still there for the next host to open this world', () => {
      store.tellPresent(1);
      store.stampPresenceClosedAt(1, 40_000);
      store.close();

      const reopened = openWorldStore(worldStorePath(root), BUDGETS);
      expect(reopened.presenceTold()).toEqual([{ seat: 1, closedAt: 40_000 }]);
      reopened.close();
    });

    it('forgets a chair the clock hands on, in the same checkpoint, because its next holder arrives', async () => {
      store.seat('player-a', 1, SEATED_AT);
      store.tellPresent(1);
      store.tellPresent(2);

      await store.writeCheckpoint(cp({}), { vacate: { seat: 1, player: 'player-a' } });
      await store.writeCheckpoint(cp({}), { vacate: { seat: 2, player: 'player-b' } });

      expect(store.presenceTold()).toEqual([{ seat: 2, closedAt: null }]);
    });
  });

  describe("a seat's notice box (ShufflewickPub #521)", () => {
    const notice = (text: string, at = 1_000) => ({ at, payload: { text }, text });
    const boxOf = (...texts: string[]) => ({ entries: texts.map((text) => notice(text)), dropped: 0 });

    beforeEach(async () => {
      await store.createAll(born({ 'room/a': { parentId: 1, json: { n: 0 } } }));
    });

    it('answers an empty box for a seat nothing was left for', () => {
      expect(store.noticeBox(3)).toEqual({ entries: [], dropped: 0 });
    });

    it('writes a box in the same checkpoint as the effects, and reads it back as a point read', async () => {
      await store.writeCheckpoint(cp({ 'room/a': '{"n":1}' }), {
        notices: [{ seat: 3, box: { ...boxOf('alarm', 'again'), dropped: 2 } }],
      });
      expect(store.noticeBox(3)).toEqual({ ...boxOf('alarm', 'again'), dropped: 2 });
      expect(store.noticeBox(4)).toEqual({ entries: [], dropped: 0 });
    });

    it('keeps no row for an emptied box', async () => {
      await store.writeCheckpoint(cp({}), { notices: [{ seat: 3, box: boxOf('alarm') }] });
      await store.writeCheckpoint(cp({}), { notices: [{ seat: 3, box: { entries: [], dropped: 0 } }] });
      store.close();
      expect(rawRows(worldStorePath(root), 'SELECT seat FROM notice_boxes')).toEqual([]);
    });

    it('writes no box when the checkpoint is refused', async () => {
      await expect(
        store.writeCheckpoint(cp({ 'room/ghost': '{}' }), { notices: [{ seat: 3, box: boxOf('lost') }] }),
      ).rejects.toThrow();
      expect(store.noticeBox(3)).toEqual({ entries: [], dropped: 0 });
    });

    it("drops a chair's box when the clock hands the chair on, and only then", async () => {
      store.seat('player-a', 1, SEATED_AT);
      await store.writeCheckpoint(cp({}), {
        notices: [
          { seat: 1, box: boxOf('for a') },
          { seat: 2, box: boxOf('for b') },
        ],
      });
      for (const vacate of [{ seat: 2, player: 'player-b' }, { seat: 1, player: 'player-a' }]) {
        await store.writeCheckpoint(cp({}), { vacate });
      }
      expect(store.noticeBox(1)).toEqual({ entries: [], dropped: 0 });
      expect(store.noticeBox(2)).toEqual(boxOf('for b'));
    });

    it('is still there for the next host to open this world', async () => {
      await store.writeCheckpoint(cp({}), { notices: [{ seat: 3, box: boxOf('alarm') }] });
      store.close();
      const reopened = openWorldStore(worldStorePath(root), BUDGETS);
      expect(reopened.noticeBox(3)).toEqual(boxOf('alarm'));
      reopened.close();
    });
  });

  describe('a world written under another store layout', () => {
    async function anOccupiedWorld(): Promise<void> {
      await store.createAll(
        born({
          world: { parentId: 0, json: { name: 'world' } },
          'room/aster': { parentId: 1, json: { colony: 'Aster' } },
        }),
        2,
      );
      store.seat('player-a', 7, SEATED_AT);
      store.advanceClock(600_000);
      await store.writeCheckpoint(cp({ 'room/aster': '{"colony":"Aster","pop":9}' }, 1_000_500), {
        schedule: [event({ id: 'raid', due: 5_000, key: 'raid:north' })],
        receipt: { orderId: 'o1', player: 'player-a', at: 500, message: 'Colony founded.' },
      });
      store.recordDirty(['room/aster']);
      store.close();
    }

    it('refuses a world stored before its ids were keyed, naming the reset, writing nothing', async () => {
      await anOccupiedWorld();
      rewindToLayout7(worldStorePath(root));

      expect(() => openWorldStore(worldStorePath(root), BUDGETS)).toThrow(
        /layout 7, and this BoardSmith reads layout 8.*#482.*boardsmith dev --reset/s,
      );
      expect(layoutOf(worldStorePath(root))).toBe('7');
      expect(keyOf(worldStorePath(root))).toBeUndefined();
    });

    it('refuses a layout it has no upgrade for, without writing anything into it', async () => {
      await anOccupiedWorld();
      rewindToLayout7(worldStorePath(root));
      rawExec(worldStorePath(root), "UPDATE meta SET value = '2' WHERE key = 'schemaVersion'");

      expect(() => openWorldStore(worldStorePath(root), BUDGETS)).toThrow(
        /layout 2, and this BoardSmith reads layout 8.*no upgrade/s,
      );
      expect(layoutOf(worldStorePath(root))).toBe('2');
      expect(keyOf(worldStorePath(root))).toBeUndefined();
    });

    it('refuses a store written by a NEWER BoardSmith, and says which way to move', async () => {
      store.close();
      rawExec(worldStorePath(root), "UPDATE meta SET value = '9' WHERE key = 'schemaVersion'");

      expect(() => openWorldStore(worldStorePath(root), BUDGETS)).toThrow(
        /layout 9, and this BoardSmith reads layout 8.*newer BoardSmith/s,
      );
      expect(layoutOf(worldStorePath(root))).toBe('9');
    });

    it('closes the database when it refuses to open one', async () => {
      // A leaked handle keeps SQLite's WAL sidecars, so their absence proves the refused open closed.
      await anOccupiedWorld();
      rewindToLayout7(worldStorePath(root));

      expect(() => openWorldStore(worldStorePath(root), BUDGETS)).toThrow();
      expect(existsSync(`${worldStorePath(root)}-shm`)).toBe(false);
      expect(existsSync(`${worldStorePath(root)}-wal`)).toBe(false);
    });
  });

  describe('reset', () => {
    it('removes the whole store, sidecars included, and keeps only the lock a run holds', () => {
      store.recordDirty(['room/a']);
      store.close();
      expect(readdirSync(worldStoreDir(root)).length).toBeGreaterThan(0);
      expect(resetWorldStore(root)).toBe(true);
      expect(readdirSync(worldStoreDir(root))).toEqual(['world.db.lock']);
      expect(resetWorldStore(root)).toBe(false);
      // Reopened so afterEach has a handle to close.
      store = openWorldStore(worldStorePath(root), BUDGETS);
    });

    it('says so when there was nothing to reset', () => {
      expect(resetWorldStore(join(root, 'never-played'))).toBe(false);
    });
  });

  describe('what a publish carries', () => {
    it('never carries the store: the bundle is dist/, and the store is beside boardsmith.json', () => {
      const dist = join(root, 'dist');
      mkdirSync(join(dist, 'rules'), { recursive: true });
      mkdirSync(join(dist, 'ui'), { recursive: true });
      writeFileSync(
        join(dist, 'manifest.json'),
        JSON.stringify({ backend: 'world', world: { maxPlayers: 8 } }),
      );
      writeFileSync(join(dist, 'rules', 'rules.js'), 'export const rules = 1;');
      writeFileSync(join(dist, 'ui', 'world.html'), '<!doctype html>');

      store.recordDirty(['room/a']);
      const bundle = [...readDistDir(dist).keys()];
      expect(bundle.some((entry) => entry.includes('boardsmith-dev-world'))).toBe(false);
      expect(bundle.some((entry) => entry.includes('world.db'))).toBe(false);
    });

    it('is ignored by the .gitignore every scaffolded project gets', () => {
      const lines = generateGitignore()
        .split('\n')
        .map((line) => line.trim());
      expect(lines).toContain('.boardsmith-dev-world/');
      expect(lines).toContain('.boardsmith-dev-store.json');
    });
  });

  describe('boardsmith dev --reset', () => {
    it('says what it deleted, and says so plainly when there was nothing there', () => {
      expect(worldResetNotice(true, '/p/.boardsmith-dev-world')).toContain('deleted the local world');
      expect(worldResetNotice(true, '/p/.boardsmith-dev-world')).toContain('genesis again');
      expect(worldResetNotice(false, '/p/.boardsmith-dev-world')).toContain('nothing to delete');
    });

    it('is refused on a project that declares no world, rather than quietly doing nothing', () => {
      expect(() => assertWorldProjectForReset(true)).not.toThrow();
      expect(() => assertWorldProjectForReset(false)).toThrow(/^--reset takes a project that declares "backend": "world"/);
    });
  });

  describe('shutting down', () => {
    it('#197: closes idempotently, because a signal can arrive twice', () => {
      const other = openWorldStore(join(root, 'twice', 'world.db'), BUDGETS);
      other.close();
      expect(() => other.close()).not.toThrow();
    });
  });

  describe('the Node floor', () => {
    it('accepts the version node:sqlite arrived in, and everything after it', () => {
      expect(() => assertNodeSupportsSqlite(REQUIRED_NODE_VERSION)).not.toThrow();
      expect(() => assertNodeSupportsSqlite('24.0.0')).not.toThrow();
      expect(() => assertNodeSupportsSqlite('22.21.1')).not.toThrow();
    });

    it('refuses an older Node by naming the version and what to do, with no degraded mode offered', () => {
      let message = '';
      try {
        assertNodeSupportsSqlite('20.11.0');
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain('Node 22.5.0 or newer');
      expect(message).toContain('Node 20.11.0');
      expect(message).toContain('nvm install 22');
      expect(message).toContain('there is no fallback');
    });
  });

  it('never prints Node\'s SQLite experimental warning at an author', () => {
    // Opening a store provokes the warning; the swallow is scoped to that call so others still surface.


    const seen: string[] = [];
    const original = process.emitWarning;
    process.emitWarning = ((warning: string | Error) => {
      seen.push(typeof warning === 'string' ? warning : warning.message);
    }) as typeof process.emitWarning;
    try {
      const other = openWorldStore(join(root, 'warning-probe', 'world.db'), BUDGETS);
      other.close();
      process.emitWarning('a warning of the author\'s own', 'ExperimentalWarning');
    } finally {
      process.emitWarning = original;
    }
    expect(seen.some((text) => text.includes('SQLite is an experimental feature'))).toBe(false);
    expect(seen).toContain('a warning of the author\'s own');
  });
});

describe('a migration that grows a partition past the budget', () => {
  const small = worldBudgets({ partitionMaxBytes: 64 });

  async function refusal(store: WorldStore): Promise<unknown> {
    await store.createAll({
      partitions: { world: { parentId: 0, json: { name: 'world' } } } as WorldGenesis['partitions'],
      nextElementId: 1_000_100,
    });
    try {
      store.migrate({
        partitions: { world: JSON.stringify({ pad: 'x'.repeat(200) }) },
        created: { partitions: {}, created: {}, nextElementId: 1_000_100 },
        events: [],
        toStateVersion: 1,
      });
    } catch (error) {
      expect(store.stateVersion()).toBe(0);
      expect(await store.read('world')).toEqual({ parentId: 0, json: { name: 'world' } });
      return error;
    }
    throw new Error('the migration was written');
  }

  it('is refused by the local store and the memory store with the same error', async () => {
    const local = openWorldStore(worldStorePath(tempTree('bs-world-store-')), small);
    try {
      const fromLocal = await refusal(local);
      const fromMemory = await refusal(createMemoryWorldStore('key', small));
      expect(fromLocal).toMatchObject({ code: 'partition-too-large' });
      expect(fromLocal).toEqual(fromMemory);
    } finally {
      local.close();
    }
  });
});

describe.each([
  ['the local store', () => openWorldStore(worldStorePath(tempTree('bs-world-store-')), BUDGETS)],
  ['the memory store', () => createMemoryWorldStore('key', BUDGETS)],
])('the targeted schedule queries (#953): %s', (_name, open: () => WorldStore) => {
  let store: WorldStore;
  beforeEach(async () => {
    store = open();
    await store.writeCheckpoint(cp({}), {
      schedule: [
        event({ id: 'late', due: 300, seq: 0, owner: 'p1' }),
        event({ id: 'tie-b', due: 100, seq: 2, owner: 'p1', key: 'march' }),
        event({ id: 'tie-a', due: 100, seq: 1, owner: 'p1' }),
        event({ id: 'other', due: 200, seq: 3, owner: 'p2', key: 'march' }),
      ],
    });
  });
  afterEach(() => store.close());

  it('counts every pending event across owners', () => {
    expect(store.pendingCount()).toBe(4);
  });

  it("answers one owner's unkeyed count and the event id under each of its keys", () => {
    const mine = store.pendingOf('p1');
    expect(mine.unkeyed).toBe(2);
    expect([...mine.keyed]).toEqual([['march', 'tie-b']]);
    expect(store.pendingOf('nobody')).toEqual({ unkeyed: 0, keyed: new Map() });
  });

  it('answers the earliest event by (due, seq), or the earliest strictly after an instant', () => {
    expect(store.earliestEvent()?.id).toBe('tie-a');
    expect(store.earliestEvent(100)?.id).toBe('other');
    expect(store.earliestEvent(300)).toBeUndefined();
  });

  it('answers the next due event a drain has not taken, in (due, seq) order', () => {
    expect(store.nextDue(100, new Set())?.id).toBe('tie-a');
    expect(store.nextDue(100, new Set(['tie-a']))?.id).toBe('tie-b');
    expect(store.nextDue(100, new Set(['tie-a', 'tie-b']))).toBeUndefined();
    expect(store.nextDue(1_000, new Set(['tie-a', 'tie-b', 'other']))?.id).toBe('late');
  });

  it('decodes the arguments of the event it answers', async () => {
    await store.writeCheckpoint(cp({}), { schedule: [event({ id: 'first', due: 50, seq: 9, args: { n: 1 } })] });
    expect(store.nextDue(50, new Set())?.args).toEqual({ n: 1 });
  });
});

describe.each([
  ['the local store', () => openWorldStore(worldStorePath(tempTree('bs-world-store-')), BUDGETS)],
  ['the memory store', () => createMemoryWorldStore('key', BUDGETS)],
])("a seat's activity watermark (#916): %s", (_name, open: () => WorldStore) => {
  it('never moves backwards', async () => {
    const store = open();
    store.activitySince(5_000);
    await store.writeCheckpoint(cp({}), { activity: { seat: 1, at: 20_000 } });
    await store.writeCheckpoint(cp({}), { activity: { seat: 1, at: 9_000 } });
    expect(store.activityOf(1).at).toBe(20_000);
    store.close();
  });

  it('refuses to answer before the recording epoch is fixed (#1867)', () => {
    const store = open();
    store.seat('p1', 1, 5_000);
    expect(() => store.activityOf(1)).toThrow(activityBeforeEpochRefused());
    store.close();
  });
});
