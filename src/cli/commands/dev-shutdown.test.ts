import { describe, it, expect, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { WebSocket as WsClient } from 'ws';

import { devProject, endsWithTest, EXIT_WITHIN_MS, spawnDev, type DevRunEnding } from './dev-project.test-helper.js';
import { freePort } from '../lib/free-port.js';
import { scratchDir } from '../lib/project-paths.js';
import { commandBuildDirs } from '../lib/command-build-dirs.test-helper.js';
import { STEPPED_DEV_SOCKET } from './dev-stepped.js';

// The dev server serves host pages and entries by path; this links these tests to them, loading nothing (#1416).
import.meta.glob(['../dev-host/host.html', '../dev-host/stepped-host-main.ts']);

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

// The table page imports Vue, which Vite pre-bundles, so the optimiser is mid-run when the signal arrives.
async function stopWhileOptimising(cwd: string, signal: 'SIGINT' | 'SIGTERM'): Promise<DevRunEnding> {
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
  const page = await (await fetch(`${base}/index.html`)).text();
  const entry = [...page.matchAll(/<script type="module" src="([^"]+)"/g)].at(-1)?.[1];
  expect(entry, `the table page has no module script:\n${page}`).toBeDefined();
  const module = await (await fetch(`${base}${entry}`)).text();
  const mountTable = /import \{ mountTable \} from "([^"]+)"/.exec(module)?.[1];
  expect(mountTable, `the table page's entry does not import mountTable:\n${module}`).toBeDefined();
  expect(await (await fetch(`${base}${mountTable}`)).text()).toContain('/node_modules/.vite/deps/');
  run.stop(signal);
  return run.ended;
}

async function expectStoppedWhole(cwd: string, signal: 'SIGINT' | 'SIGTERM' = 'SIGINT'): Promise<void> {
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
  it('closes Vite, removes its build directory, and exits', async () => {
    await expectStoppedWhole(await devProject());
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
    run.stop('SIGTERM');
    const ended = await run.ended;
    expect(ended.stuck, ended.output).toBe(false);
    expect(ended.output, 'the teardown reported something it could not close').not.toContain('Still open');
    expect(ended.code, ended.output).toBe(0);
    await pageClosed;
    expect(commandBuildDirs(cwd, 'dev'), `the build directory was left behind:\n${ended.output}`).toEqual([]);
    expectAuthorFilesKept();
  }

  it('with a page connected: closes its socket and exits whole (#979)', async () => {
    await stopWithPageConnected(await devProject(), STEPPED_DEV_SOCKET);
  });

  it('runs the whole teardown before it exits', async () => {
    await expectStoppedWhole(await devProject(), 'SIGTERM');
  });
});
