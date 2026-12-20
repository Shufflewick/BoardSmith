import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { worldBudgets } from '../../world/budgets.js';
import { openWorldStore, worldStorePath } from './world-store.js';
import { endedBy } from '../../testing/processes.test-helper.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';

const CHILD = join(dirname(fileURLToPath(import.meta.url)), 'world-store-child.test-helper.mjs');
// These tests run the child by its path; this links them to it, loading nothing (#1416).
import.meta.glob('./world-store-child.test-helper.mjs');
const BUDGETS = worldBudgets();

// Big enough that a kill lands inside the transaction; the write time is measured, not assumed.
const PARTITIONS = 120_000;
const PARTITION_BYTES = 200;

// Far enough in that the transaction has written, far enough from the end for a faster second pass.
const KILL_AT = 0.35;

interface ChildRun {
  readonly signal: NodeJS.Signals | null;
  readonly code: number | null;
  readonly stderr: string;
}

// Timed from the child's started marker, since Node boot and tsx loading vary far more than the write.
function runChild(
  mode: string,
  storePath: string,
  markers: string,
  options: { killAfterMs?: number } = {},
): Promise<ChildRun> {
  const child = spawn(
    process.execPath,
    [CHILD, mode, storePath, markers, String(PARTITIONS), String(PARTITION_BYTES)],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const timers: NodeJS.Timeout[] = [];
  if (options.killAfterMs !== undefined) {
    const watch = setInterval(() => {
      if (!existsSync(join(markers, 'started'))) return;
      clearInterval(watch);
      timers.push(setTimeout(() => child.kill('SIGKILL'), options.killAfterMs));
    }, 2);
    timers.push(watch);
  }
  return new Promise((resolve) => {
    child.on('exit', (code, signal) => {
      for (const timer of timers) clearTimeout(timer);
      resolve({ code, signal, stderr });
    });
  });
}

function workspace(): { root: string; markers: string; store: string } {
  const root = tempTree('bs-world-durability-');
  const markers = join(root, 'markers');
  mkdirSync(markers, { recursive: true });
  return { root, markers, store: worldStorePath(root) };
}

describe('a world that outlives the process that wrote it', () => {
  it('finds its partitions, its pending events and its seats after a SIGKILL and a reopen', async () => {
    const { root, markers, store: path } = workspace();
    const run = await runChild('live', path, markers);
    expect({ code: run.code, signal: run.signal }, run.stderr).toEqual(endedBy('SIGKILL'));
    expect(existsSync(join(markers, 'committed'))).toBe(true);

    const store = openWorldStore(path, BUDGETS);
    try {
      expect(store.isLaunched()).toBe(true);
      expect(await store.read('world')).toEqual({ parentId: 0, json: { season: 1 } });
      expect(await store.read('room/lobby')).toEqual({ parentId: 1, json: { visitors: 3 } });
      expect(store.pendingEvents().map((event) => event.id)).toEqual([
        'seeded-0',
        'seeded-1',
        'seeded-2',
        'seeded-3',
        'seeded-4',
        'seeded-5',
        'seeded-6',
        'seeded-7',
        'seeded-8',
        'seeded-9',
      ]);
      expect(store.pendingEvents()[0].args).toEqual({ index: 0 });
      expect(store.seats()).toEqual([
        { player: 'player-a', seat: 1 },
        { player: 'player-b', seat: 2 },
      ]);
      expect(store.dirtyPartitions()).toEqual(['room/unwritten']);
    } finally {
      store.close();
    }
  }, 60_000);

  it('reopens un-torn when a checkpoint is killed partway through', async () => {
    const baseline = workspace();
    const interrupted = workspace();
    try {
      await runChild('seed', baseline.store, baseline.markers);
      const timed = await runChild('checkpoint', baseline.store, baseline.markers);
      expect(timed.code, timed.stderr).toBe(0);
      const elapsed = Number(readFileSync(join(baseline.markers, 'elapsed'), 'utf8'));

      await runChild('seed', interrupted.store, interrupted.markers);
      const killed = await runChild('checkpoint', interrupted.store, interrupted.markers, {
        killAfterMs: Math.max(20, Math.round(elapsed * KILL_AT)),
      });
      expect(killed.signal, killed.stderr).toBe('SIGKILL');
      // A child that finished proves nothing, so an inconclusive run must fail rather than pass.
      expect(existsSync(join(interrupted.markers, 'done'))).toBe(false);
      expect(existsSync(join(interrupted.markers, 'started'))).toBe(true);

      const store = openWorldStore(interrupted.store, BUDGETS);
      try {
        const versions = new Set<number>();
        for (let index = 0; index < PARTITIONS; index += 1) {
          const partition = await store.read(`room/${index}`);
          versions.add((partition?.json as { version: number }).version);
        }
        const pending = store.pendingEvents().map((event) => event.id);
        const dirty = store.dirtyPartitions();

        expect(versions.size).toBe(1);
        const [version] = versions;

        if (version === 0) {
          expect(dirty).toHaveLength(PARTITIONS);
          expect(pending).toEqual([
            'seeded-0',
            'seeded-1',
            'seeded-2',
            'seeded-3',
            'seeded-4',
            'seeded-5',
            'seeded-6',
            'seeded-7',
            'seeded-8',
            'seeded-9',
          ]);
        } else {
          expect(dirty).toHaveLength(0);
          expect(pending).toEqual([
            'seeded-5',
            'seeded-6',
            'seeded-7',
            'seeded-8',
            'seeded-9',
            'armed-0',
            'armed-1',
            'armed-2',
            'armed-3',
            'armed-4',
          ]);
        }
        expect(version).toBe(0);
      } finally {
        store.close();
      }
    } finally {
      rmSync(baseline.root, { recursive: true, force: true });
      rmSync(interrupted.root, { recursive: true, force: true });
    }
  }, 120_000);
});
