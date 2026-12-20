import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

import { withFixtureRealtime } from './fixture-table.test-helper.js';
import { REPO_ROOT } from '../spawn-cli.test-helper.js';

// The dev server serves its host page by path; this links these tests to it, loading nothing (#1416).
import.meta.glob('../dev-host/host.html');

const CASE_GUARD_MS = 240_000;

const EXIT_GUARD_MS = 30_000;

function descendants(root: number): number[] {
  const table = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).stdout;
  const rows = table.trim().split('\n').map((line) => line.trim().split(/\s+/).map(Number));
  const found: number[] = [];
  for (let frontier = [root]; frontier.length > 0; ) {
    frontier = rows.filter(([, ppid]) => frontier.includes(ppid)).map(([pid]) => pid);
    found.push(...frontier);
  }
  return found;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Vite's esbuild service exits only once dev's pipe closes, a moment after dev, so wait for it.
async function stillAlive(pids: number[]): Promise<number[]> {
  const guard = Date.now() + EXIT_GUARD_MS;
  while (pids.some(alive) && Date.now() < guard) await new Promise((settle) => setTimeout(settle, 100));
  return pids.filter(alive);
}

const SERVE_UNTIL_STOPPED = `
const { withFixtureRealtime } = await import(${JSON.stringify(pathToFileURL(join(REPO_ROOT, 'src/cli/commands/fixture-table.test-helper.ts')).href)});
await withFixtureRealtime(async ({ fixture }) => {
  console.log('SERVING ' + fixture);
  await new Promise(() => {});
});
`;

describe('withFixtureRealtime (#703)', () => {
  it('serves the real-time scaffold through boardsmith dev, then stops it and removes the project', async () => {
    const seen = await withFixtureRealtime(async ({ hostUrl, fixture }) => ({
      hostUrl,
      fixture,
      status: (await fetch(hostUrl)).status,
    }));
    expect(seen.status).toBe(200);
    await expect(fetch(seen.hostUrl), 'the dev host outlived its fixture').rejects.toThrow();
    expect(existsSync(seen.fixture), 'the fixture outlived its host').toBe(false);
  }, CASE_GUARD_MS);

  it('writes the files it is given over the scaffold before it serves it (#1318)', async () => {
    const files = { 'src/ui/components/Edges.vue': '<template><div /></template>\n' };
    const written = await withFixtureRealtime(async ({ fixture }) => Object.keys(files).map((path) => readFileSync(join(fixture, path), 'utf8')), [], files);
    expect(written).toEqual(Object.values(files));
  }, CASE_GUARD_MS);

  it('stops boardsmith dev and removes the project when its process is sent SIGTERM', async () => {
    const run = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', SERVE_UNTIL_STOPPED], { cwd: REPO_ROOT });
    let output = '';
    run.stderr.on('data', (chunk) => (output += chunk));
    const fixture = await new Promise<string>((resolve, reject) => {
      run.stdout.on('data', (chunk) => {
        output += chunk;
        const serving = /SERVING (\S+)/.exec(output);
        if (serving) resolve(serving[1]);
      });
      run.on('exit', () => reject(new Error(`the fixture process stopped before it served:\n${output}`)));
    });
    const started = descendants(run.pid!);
    expect(started.length, 'the fixture process started no boardsmith dev').toBeGreaterThan(0);

    const exited = once(run, 'exit');
    run.kill('SIGTERM');
    await exited;

    expect(await stillAlive(started), 'a process the fixture started outlived it').toEqual([]);
    expect(existsSync(fixture), 'the fixture outlived its process').toBe(false);
  }, CASE_GUARD_MS);
});
