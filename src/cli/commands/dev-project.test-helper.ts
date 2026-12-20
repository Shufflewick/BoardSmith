import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';

import { onTestFinished, vi } from 'vitest';

import { initCommand, type InitOptions } from './init.js';
import { collectOutput } from '../lib/child-output.js';
import { requestStop } from '../lib/process-tree.js';
import { REPO_ROOT } from '../spawn-cli.test-helper.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { INSTALLED_MODULES } from '../../testing/installed-modules.test-helper.js';

export async function devProject(world: boolean, init: Pick<InitOptions, 'sim' | 'realtime'> = {}): Promise<string> {
  const parent = tempTree('bs-dev-project-');
  const cwd = process.cwd();
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  process.chdir(parent);
  try {
    await initCommand('dev-game', { withoutRulebook: true, world, ...init });
  } finally {
    process.chdir(cwd);
    log.mockRestore();
  }
  const dir = join(parent, 'dev-game');
  // A file: dependency installs as a symlink, and the project's vite.config.ts needs its build packages beside it.
  mkdirSync(join(dir, 'node_modules', '@vitejs'), { recursive: true });
  symlinkSync(REPO_ROOT, join(dir, 'node_modules', 'boardsmith'), 'dir');
  for (const name of ['vue', 'vite', '@vitejs/plugin-vue']) {
    symlinkSync(join(INSTALLED_MODULES, name), join(dir, 'node_modules', name), 'dir');
  }
  return dir;
}

export const EXIT_WITHIN_MS = 60_000;

export interface DevRunEnding {
  readonly code: number | null;
  readonly output: string;
  readonly stuck: boolean;
}

interface DevRun {
  readonly child: ChildProcessWithoutNullStreams;
  output(): string;
  readonly ended: Promise<DevRunEnding>;
  // Through IPC on Windows, where a signal from another process ends dev before its teardown runs.
  stop(signal: 'SIGINT' | 'SIGTERM'): void;
}

export function spawnDev(cwd: string, port: number, flags: readonly string[] = [], nodeFlags: readonly string[] = []): DevRun {
  const child = spawn(
    process.execPath,
    [...nodeFlags, join(REPO_ROOT, 'bin', 'boardsmith.js'), 'dev', '--port', String(port), '--no-open', ...flags],
    { cwd, stdio: ['pipe', 'pipe', 'pipe', 'ipc'] },
  ) as ChildProcessWithoutNullStreams;
  const output = collectOutput(child);
  const ended = new Promise<DevRunEnding>((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve({ code: null, output: output(), stuck: true });
    }, EXIT_WITHIN_MS);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, output: output(), stuck: false });
    });
  });
  return { child, output, ended, stop: (signal) => void requestStop(child, signal) };
}

export function endsWithTest(child: ChildProcess): void {
  onTestFinished(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });
}
