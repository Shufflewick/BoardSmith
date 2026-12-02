import { describe, it, expect, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { WebSocket as WsClient } from 'ws';

import { devProject, endsWithTest, EXIT_WITHIN_MS, spawnDev, type DevRunEnding } from './dev-project.test-helper.js';
import { freePort } from '../lib/free-port.js';
import { openWorldStore, worldStorePath } from '../dev-host/world-store.js';
import { worldBudgets } from '../../world/index.js';
import { scratchDir } from '../lib/project-paths.js';
import { commandBuildDirs } from '../lib/command-build-dirs.test-helper.js';
import { DEV_HOST_WS_PATH } from '../dev-host/socket-path.js';
import { WORLD_WS_PATH } from './dev-world.js';

// The dev server serves host pages and entries by path; this links these tests to them, loading nothing (#1416).
import.meta.glob(['../dev-host/host.html', '../dev-host/host-main.ts', '../dev-host/world-host.html', '../dev-host/world-host-main.ts']);

// .boardsmith/ also holds scratch files and chunk worktrees, which dev's teardown must not remove (#391).
function plantAuthorFiles(cwd: string): () => void {
  const scratchFile = join(scratchDir(cwd), 'keep.txt');
  const worktreeFile = join(cwd, '.boardsmith', 'worktrees', 'chunk-a', 'src', 'rules', 'game.ts');
  mkdirSync(scratchDir(cwd), { recursive: true });
  mkdirSync(join(worktreeFile, '..'), { recursive: true });
  writeFileSync(scratchFile, 'a playtest note\n');
  writeFileSync(worktreeFile, 'export const unfinished = true;\n');
  return () => {
    expect(existsSync(scratchFile), 'the stop removed a scratch file dev did not create').toBe(true);
    expect(readFileSync(scratchFile, 'utf-8')).toBe('a playtest note\n');
    expect(existsSync(worktreeFile), 'the stop removed a chunk worktree dev did not create').toBe(true);
    expect(readFileSync(worktreeFile, 'utf-8')).toBe('export const unfinished = true;\n');
  };
}

// Each run bundles the rules and starts Vite. A hang guard, not a budget.
vi.setConfig({ testTimeout: 120_000 });

// The page imports Vue, which Vite pre-bundles, so the optimiser is mid-run when the signal arrives.
async function stopWhileOptimising(cwd: string, signal: NodeJS.Signals): Promise<DevRunEnding> {
  const port = await freePort();
  const run = spawnDev(cwd, port);
  endsWithTest(run.child);
  const ready = new Promise<boolean>((resolve) => {
    run.child.stdout.on('data', () => {
      if (run.output().includes('Ready!')) resolve(true);
    });
    run.child.on('exit', () => resolve(false));
  });
  if (!(await ready)) return run.ended;
  expect(commandBuildDirs(cwd, 'dev'), 'dev is ready without its build directory').toHaveLength(1);

  const base = `http://127.0.0.1:${port}`;
  const page = await (await fetch(`${base}/`)).text();
  const entry = [...page.matchAll(/<script type="module" src="([^"]+)"/g)].at(-1)?.[1];
  expect(entry, `the dev chrome has no module script:\n${page}`).toBeDefined();
  const module = await (await fetch(`${base}${entry}`)).text();
  expect(module).toContain('/node_modules/.vite/deps/');
  run.child.kill(signal);
  return run.ended;
}

async function expectStoppedWhole(cwd: string, signal: NodeJS.Signals = 'SIGINT'): Promise<void> {
  const expectAuthorFilesKept = plantAuthorFiles(cwd);
  const run = await stopWhileOptimising(cwd, signal);
  expect(run.stuck, `boardsmith dev was still running ${EXIT_WITHIN_MS}ms after it started:\n${run.output}`).toBe(false);
  expect(run.output).toContain('Shutting down...');
  expect(run.output, 'the teardown reported something it could not close').not.toContain('Still open');
  expect(run.code, run.output).toBe(0);
  // The build directory is removed last, so it is gone only if everything before it, Vite included, closed.
  expect(commandBuildDirs(cwd, 'dev'), `the teardown never finished:\n${run.output}`).toEqual([]);
  expectAuthorFilesKept();
}

describe('boardsmith dev stopped while Vite optimises its dependencies (#366)', () => {
  it('a world project: closes the world and Vite, removes its build directory, and exits', async () => {
    const cwd = await devProject(true);
    await expectStoppedWhole(cwd);
    expect(existsSync(worldStorePath(cwd)), 'the world was never opened').toBe(true);
    expect(existsSync(`${worldStorePath(cwd)}-wal`), 'the world store was left open').toBe(false);
  });

  it('a table project: closes Vite, removes its build directory, and exits', async () => {
    await expectStoppedWhole(await devProject(false));
  });
});

describe('boardsmith dev stopped with SIGTERM (#382)', () => {
  async function stopWithPageConnected(cwd: string, socketPath: string): Promise<void> {
    const expectAuthorFilesKept = plantAuthorFiles(cwd);
    const port = await freePort();
    const run = spawnDev(cwd, port);
    endsWithTest(run.child);
    const ready = await new Promise<boolean>((resolve) => {
      run.child.stdout.on('data', () => {
        if (run.output().includes('Ready!')) resolve(true);
      });
      run.child.on('exit', () => resolve(false));
    });
    expect(ready, run.output()).toBe(true);
    const page = new WsClient(`ws://127.0.0.1:${port}${socketPath}`);
    await new Promise<void>((resolve, reject) => {
      page.once('open', () => resolve());
      page.once('error', reject);
    });
    const pageClosed = new Promise<void>((resolve) => page.once('close', () => resolve()));
    run.child.kill('SIGTERM');
    const ended = await run.ended;
    expect(ended.stuck, ended.output).toBe(false);
    expect(ended.output, 'the teardown reported something it could not close').not.toContain('Still open');
    expect(ended.code, ended.output).toBe(0);
    await pageClosed;
    expect(commandBuildDirs(cwd, 'dev'), `the build directory was left behind:\n${ended.output}`).toEqual([]);
    expectAuthorFilesKept();
  }

  it('a world project with a page connected: closes its socket and exits whole (#979)', async () => {
    await stopWithPageConnected(await devProject(true), WORLD_WS_PATH);
  });

  it('a table project with a page connected: closes its socket and exits whole (#979)', async () => {
    await stopWithPageConnected(await devProject(false), DEV_HOST_WS_PATH);
  });

  it('a world project: runs the whole teardown before it exits', async () => {
    const cwd = await devProject(true);
    await expectStoppedWhole(cwd, 'SIGTERM');
    expect(existsSync(`${worldStorePath(cwd)}-wal`), 'the world store was left open').toBe(false);
  });

  it('a table project: runs the whole teardown before it exits', async () => {
    await expectStoppedWhole(await devProject(false), 'SIGTERM');
  });
});

async function stopDuringStartup(cwd: string, stage: string): Promise<void> {
  const expectAuthorFilesKept = plantAuthorFiles(cwd);
  const run = spawnDev(cwd, await freePort());
  endsWithTest(run.child);
  const reached = await new Promise<boolean>((resolve) => {
    run.child.stdout.on('data', () => {
      if (run.output().includes(stage)) resolve(true);
    });
    run.child.on('exit', () => resolve(false));
  });
  expect(reached, `boardsmith dev ended before it printed "${stage}":\n${run.output()}`).toBe(true);
  expect(commandBuildDirs(cwd, 'dev'), `dev printed "${stage}" before making its build directory`).toHaveLength(1);
  run.child.kill('SIGINT');
  const ended = await run.ended;
  expect(ended.stuck, `boardsmith dev was still running ${EXIT_WITHIN_MS}ms after it started:\n${ended.output}`).toBe(false);
  expect(ended.output, 'the stop came after startup, so it tested nothing').not.toContain('Ready!');
  expect(ended.output).toContain('Shutting down...');
  expect(ended.output, 'the teardown reported something it could not close').not.toContain('Still open');
  expect(ended.code, ended.output).toBe(0);
  expect(commandBuildDirs(cwd, 'dev'), `the build directory was left behind:\n${ended.output}`).toEqual([]);
  expectAuthorFilesKept();
}

function expectWorldOpenable(cwd: string): void {
  expect(existsSync(`${worldStorePath(cwd)}-wal`), 'the world store was left open').toBe(false);
  const store = openWorldStore(worldStorePath(cwd), worldBudgets());
  try {
    expect(store.isLaunched(), 'the world was opened but genesis never finished').toBe(true);
  } finally {
    store.close();
  }
}

describe('boardsmith dev stopped before it is ready (#386)', () => {
  it('a world project, while its rules are bundling', async () => {
    const cwd = await devProject(true);
    await stopDuringStartup(cwd, 'Loading game rules');
    expect(existsSync(`${worldStorePath(cwd)}-wal`), 'the world store was left open').toBe(false);
  });

  it('a world project, once its store is open and before Vite listens', async () => {
    const cwd = await devProject(true);
    await stopDuringStartup(cwd, 'Persistent world:');
    expectWorldOpenable(cwd);
  });

  it('a table project, while its rules are bundling', async () => {
    await stopDuringStartup(await devProject(false), 'Loading game rules');
  });

  it('a table project, once its rules are loaded and before Vite listens', async () => {
    await stopDuringStartup(await devProject(false), 'Loaded game:');
  });
});
