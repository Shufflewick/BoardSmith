import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

import { withFixtureRealtime, withMotionGraphics, withSite } from './fixture-table.test-helper.js';
import { REPO_ROOT } from '../spawn-cli.test-helper.js';
import { requestStop } from '../lib/process-tree.js';
import { descendants } from '../../testing/processes.test-helper.js';

// The dev server serves its host page by path; this links these tests to it, loading nothing (#1416).
import.meta.glob('../dev-host/host.html');
// The motion graphics are built by a script this test runs by path, from the files beside it and the pages that tell their stories.
import.meta.glob(['/docs/motion/*', '/docs/**/*.md', '/src/site/*.{html,css,js}'], { query: '?raw' });

const CASE_GUARD_MS = 240_000;

const EXIT_GUARD_MS = 30_000;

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
    // The IPC channel carries the stop on Windows, where a signal from another process ends the fixture before its handler.
    const run = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', SERVE_UNTIL_STOPPED], { cwd: REPO_ROOT, stdio: ['pipe', 'pipe', 'pipe', 'ipc'] });
    let output = '';
    run.stderr!.on('data', (chunk) => (output += chunk));
    const fixture = await new Promise<string>((resolve, reject) => {
      run.stdout!.on('data', (chunk) => {
        output += chunk;
        const serving = /SERVING (\S+)/.exec(output);
        if (serving) resolve(serving[1]);
      });
      run.on('exit', () => reject(new Error(`the fixture process stopped before it served:\n${output}`)));
    });
    const started = descendants(run.pid!);
    expect(started.length, 'the fixture process started no boardsmith dev').toBeGreaterThan(0);

    const exited = once(run, 'exit');
    requestStop(run, 'SIGTERM');
    await exited;

    expect(await stillAlive(started), 'a process the fixture started outlived it').toEqual([]);
    expect(existsSync(fixture), 'the fixture outlived its process').toBe(false);
  }, CASE_GUARD_MS);
});

describe('withMotionGraphics', () => {
  it('builds a page for each film script in docs/motion and one with them all, then removes them', async () => {
    const scripts = readdirSync(join(REPO_ROOT, 'docs', 'motion')).filter((file) => file.endsWith('.js') && file !== 'stage.js');
    const { fixture, pages, films } = await withMotionGraphics(async (served) => ({
      fixture: served.fixture,
      pages: readdirSync(served.fixture),
      films: [...readFileSync(new URL('review.html', served.hostUrl), 'utf8').matchAll(/ data-film="([^"]+)"/g)].map(([, film]) => film),
    }));
    expect(scripts.length).toBeGreaterThan(0);
    expect(films.sort()).toEqual(scripts.map((file) => file.replace(/\.js$/, '')).sort());
    expect(pages).toEqual(expect.arrayContaining([...films, 'thread'].map((name) => `${name}.html`)));
    expect(existsSync(fixture), 'the pages outlived the fixture').toBe(false);
  }, CASE_GUARD_MS);

  it('says why when Node cannot be started to build them', async () => {
    const node = process.execPath;
    process.execPath = join(REPO_ROOT, 'no-such-node');
    try {
      await expect(withMotionGraphics(async () => {})).rejects.toThrow(/^docs\/motion\/pages\.mjs could not build the motion graphics \(spawnSync .*no-such-node ENOENT\):\n$/);
    } finally {
      process.execPath = node;
    }
  });
});

describe('withSite', () => {
  it('serves boardsmith.dev with its security headers, then stops and removes it', async () => {
    const { fixture, hostUrl, status, policy } = await withSite(async (served) => {
      const home = await fetch(served.hostUrl);
      return { ...served, status: home.status, policy: home.headers.get('content-security-policy') };
    });
    expect(status).toBe(200);
    expect(policy).toContain("default-src 'none'");
    expect(existsSync(fixture), 'the site outlived the fixture').toBe(false);
    await expect(fetch(hostUrl), 'its server outlived the fixture').rejects.toThrow();
  }, CASE_GUARD_MS);
});
