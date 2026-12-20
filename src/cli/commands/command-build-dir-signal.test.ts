import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';

import { devProject, EXIT_WITHIN_MS } from './dev-project.test-helper.js';
import { collectOutput } from '../lib/child-output.js';
import { REPO_ROOT } from '../spawn-cli.test-helper.js';
import { commandBuildDirs } from '../lib/command-build-dirs.test-helper.js';
import { requestStop } from '../lib/process-tree.js';
import { endedBy } from '../../testing/processes.test-helper.js';

// Each run bundles the project's rules. A hang guard, not a budget.
vi.setConfig({ testTimeout: 120_000 });

const LOADING = 'the rules are loading and will not finish';

const HANGING_RULES = [
  `console.log(${JSON.stringify(LOADING)});`,
  'await new Promise(() => { setInterval(() => {}, 1_000); });',
  'export const gameDefinition = {};',
].join('\n');

async function stopWhileLoading(cwd: string, args: string[], signal: 'SIGINT' | 'SIGTERM') {
  // The IPC channel carries the stop on Windows, where a signal from another process ends the run before its handler.
  const child = spawn(process.execPath, [join(REPO_ROOT, 'bin', 'boardsmith.js'), ...args], { cwd, stdio: ['pipe', 'pipe', 'pipe', 'ipc'] });
  const output = collectOutput(child);
  const ended = new Promise<{ end: { code: number | null; signal: NodeJS.Signals | null }; stuck: boolean }>((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve({ end: { code: null, signal: null }, stuck: true });
    }, EXIT_WITHIN_MS);
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ end: { code, signal }, stuck: false });
    });
  });
  const loading = await new Promise<boolean>((resolve) => {
    child.stdout!.on('data', () => {
      if (output().includes(LOADING)) resolve(true);
    });
    child.on('exit', () => resolve(false));
  });
  expect(loading, `boardsmith ${args[0]} ended before its rules started loading:\n${output()}`).toBe(true);
  requestStop(child, signal);
  return { ...(await ended), output: output() };
}

describe('a run stopped by a signal removes its build directory (#543)', () => {
  for (const [command, signal] of [
    ['simulate', 'SIGINT'],
    ['validate', 'SIGTERM'],
  ] as const) {
    it(`${command}, stopped with ${signal}`, async () => {
      const cwd = await devProject(false);
      writeFileSync(join(cwd, 'src', 'rules', 'index.ts'), HANGING_RULES);

      const ended = await stopWhileLoading(cwd, [command], signal);

      expect(ended.stuck, ended.output).toBe(false);
      expect(ended.end, ended.output).toEqual(endedBy(signal));
      expect(commandBuildDirs(cwd, command), `the build directory was left behind:\n${ended.output}`).toEqual([]);
    });
  }
});
