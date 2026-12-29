import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, promises as fsPromises, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { endedBy, processesMentioning } from '../../testing/processes.test-helper.js';
import { requestStop } from '../lib/process-tree.js';
import { REPO_ROOT } from '../spawn-cli.test-helper.js';
import { writeFiles } from '../lib/verify-result.test-helper.js';
import { browserProblem, playwrightChromium, playwrightConfig, readPlaywrightReport, runSmoke } from './smoke.js';
import { chromium as boardsmithChromium } from '@playwright/test';
import { smokeProject } from './smoke-project.test-helper.js';
import { quiet, smokeIn } from './smoke-walk.test-helper.js';

vi.setConfig({ testTimeout: 300_000, hookTimeout: 120_000 });

const REALTIME = { realtime: true } as const;

describe('boardsmith smoke', () => {
  // Windows chmod sets only the read-only flag, which a folder ignores, so it cannot make one unreadable.
  it.skipIf(process.platform === 'win32')('refuses a tracked file it cannot look at when it copies the game, rather than leaving it out of the copy', async () => {
    const dir = await smokeProject({ 'notes/rules.md': 'house rules\n' }, REALTIME);
    chmodSync(join(dir, 'notes'), 0o000);
    try {
      await expect(runSmoke({ projectDir: dir, log: quiet })).rejects.toThrow(`Could not read ${join(dir, 'notes', 'rules.md')} (EACCES)`);
    } finally {
      chmodSync(join(dir, 'notes'), 0o755);
    }
    expect(existsSync(join(dir, '.boardsmith', 'smoke'))).toBe(false);
  });

  it('skips an untracked file that is deleted between its listing and its copy, as Vite does its config bundle (#1564)', async () => {
    const dir = await smokeProject({}, REALTIME);
    const transient = join(dir, 'vite.config.ts.timestamp-1-0.mjs');
    writeFileSync(transient, 'export default {};\n');
    const copyFile = fsPromises.copyFile;
    const spy = vi.spyOn(fsPromises, 'copyFile').mockImplementation(async (from, to, mode) => {
      if (from === transient) rmSync(transient);
      return copyFile(from, to, mode);
    });
    try {
      const { outcome } = await runSmoke({ projectDir: dir, log: quiet });
      expect(outcome.passed).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it.each(['ENOENT', 'ENOSPC'])('throws a copy failure (%s) of a file that is still there as it is, rather than leaving the file out (#1564)', async (code) => {
    const dir = await smokeProject({ 'notes/rules.md': 'house rules\n' }, REALTIME);
    const rules = join(dir, 'notes', 'rules.md');
    const copyFile = fsPromises.copyFile;
    const spy = vi.spyOn(fsPromises, 'copyFile').mockImplementation(async (from, to, mode) => {
      if (from === rules) throw Object.assign(new Error(`${code}: the copy could not be written`), { code });
      return copyFile(from, to, mode);
    });
    try {
      await expect(runSmoke({ projectDir: dir, log: quiet })).rejects.toThrow(`${code}: the copy could not be written`);
    } finally {
      spy.mockRestore();
    }
  });

  it('fails a spec that passes without playing the game', async () => {
    const dir = await smokeProject({
      'tests/browser/smoke.spec.ts': "import { test } from '@playwright/test';\n\ntest('opens nothing', () => {});\n",
    }, REALTIME);
    const { outcome } = await smokeIn(dir);

    expect(outcome).toMatchObject({
      passed: false,
      summary: 'tests/browser/smoke.spec.ts passed without playing the game: it has no `defineRealtimeSmokeTest` call, so nothing pressed a control.',
    });
  });

  it("fails with boardsmith dev's own words when it cannot start, and stops it", async () => {
    const dir = await smokeProject({ 'src/rules/index.ts': "throw new Error('these rules do not load');\n" }, REALTIME);
    const { outcome, pids } = await smokeIn(dir);

    expect(pids.length).toBeGreaterThan(0);
    expect(outcome.summary).toMatch(/`boardsmith dev` stopped before it was ready\. Its last output: .*these rules do not load/s);
    expect(outcome).toMatchObject({ passed: false, next: expect.stringMatching(/^Run `boardsmith dev` to see it fail/) });
  });

  it('refuses a project with no smoke test, saying what to write, and starts nothing', async () => {
    const dir = await smokeProject({}, REALTIME);
    execFileSync('git', ['rm', '-q', 'tests/browser/smoke.spec.ts'], { cwd: dir });

    const { outcome, pids } = await runSmoke({ projectDir: dir, log: quiet });

    expect(outcome.passed).toBe(false);
    expect(outcome.summary).toBe('This project has no tests/browser/smoke.spec.ts, so nothing opens the game in a browser.');
    expect(outcome.next).toMatch(/defineRealtimeSmokeTest\(\{ game: realtimeGame, controls: \[/);
    expect(pids).toEqual([]);
  });

  it("refuses a game that has not installed Playwright, saying how, rather than using BoardSmith's own copy (#2225)", async () => {
    const dir = await smokeProject({}, REALTIME);
    rmSync(join(dir, 'node_modules', '@playwright'), { recursive: true });

    await expect(runSmoke({ projectDir: dir, log: quiet })).rejects.toThrow('npm install -D @playwright/test');
    expect(existsSync(join(dir, '.boardsmith', 'smoke'))).toBe(false);
  });

  it('refuses a Playwright older than BoardSmith is tested with, saying how to upgrade it (#2225)', async () => {
    const dir = await smokeProject({}, REALTIME);
    const installed = join(dir, 'node_modules', '@playwright', 'test');
    rmSync(installed);
    mkdirSync(installed);
    writeFileSync(join(installed, 'package.json'), JSON.stringify({ name: '@playwright/test', version: '1.9.0' }));

    await expect(runSmoke({ projectDir: dir, log: quiet })).rejects.toThrow(/has Playwright 1\.9\.0, .*\nUpgrade it with: npm install -D @playwright\/test@latest/);
  });

  it("runs the game's Playwright throughout, not another one nearer its copy of the game (#2225)", async () => {
    const dir = await smokeProject({}, REALTIME);
    await writeFiles(join(dir, '.boardsmith', 'node_modules', '@playwright', 'test'), {
      'package.json': JSON.stringify({ name: '@playwright/test', version: '1.9.0' }),
    });

    expect((await runSmoke({ projectDir: dir, log: quiet })).outcome.passed).toBe(true);
  });

  it('stops boardsmith dev and the browser run, and removes its copy, when it is interrupted', async () => {
    const dir = await smokeProject({}, REALTIME);
    // The IPC channel carries the stop on Windows, where a signal from another process ends smoke before its handler.
    const cli = spawn(process.execPath, [join(REPO_ROOT, 'bin', 'boardsmith.js'), 'smoke'], { cwd: dir, stdio: ['pipe', 'pipe', 'pipe', 'ipc'] });
    let output = '';
    const serving = new Promise<string>((resolve) => {
      const read = (chunk: Buffer) => {
        output += chunk;
        const port = /serving a fresh copy of the game at http:\/\/127\.0\.0\.1:(\d+)/.exec(output)?.[1];
        if (port) resolve(port);
      };
      cli.stdout!.on('data', read);
      cli.stderr!.on('data', read);
    });
    const port = await serving;

    const exited = once(cli, 'exit');
    requestStop(cli, 'SIGTERM');
    const [code, signal] = (await exited) as [number | null, NodeJS.Signals | null];

    expect({ code, signal }).toEqual(endedBy('SIGTERM'));
    expect(processesMentioning(`dev --port ${port}`)).toEqual([]);
    expect(processesMentioning(join(dir, '.boardsmith', 'smoke'))).toEqual([]);
    expect(existsSync(join(dir, '.boardsmith', 'smoke'))).toBe(false);
  });
});

describe('playwrightConfig (#464)', () => {
  it('bounds every action, read and page load the walk makes, so nothing it waits on can wait out the run', async () => {
    const tree = tempTree('bs-smoke-config-');
    await writeFiles(tree, { 'playwright.config.mjs': playwrightConfig(tree, 'http://127.0.0.1:5173') });
    // Dynamic import: the config module the test just wrote.
    const { default: config } = (await import(pathToFileURL(join(tree, 'playwright.config.mjs')).href)) as {
      default: { use: { actionTimeout: number; navigationTimeout: number } };
    };
    expect(config.use.actionTimeout).toBe(15_000);
    expect(config.use.navigationTimeout).toBe(90_000);
  });

  it('sets no limit on the whole run, which the walk sets itself from its deals and steps (#1601)', async () => {
    const tree = tempTree('bs-smoke-config-');
    await writeFiles(tree, { 'playwright.config.mjs': playwrightConfig(tree, 'http://127.0.0.1:5173') });
    // Dynamic import: the config module the test just wrote.
    const { default: config } = (await import(pathToFileURL(join(tree, 'playwright.config.mjs')).href)) as { default: { globalTimeout?: number } };
    expect(config.globalTimeout).toBeUndefined();
  });
});

describe('playwrightChromium', () => {
  it("is the Chromium of the Playwright installed where it is asked, the one the browser regressions launch (#533)", async () => {
    const found = await playwrightChromium(REPO_ROOT);
    expect(found.chromium).toBe(boardsmithChromium);
    expect(found.executable).toBe(boardsmithChromium.executablePath());
  });
});

describe('browserProblem', () => {
  it('says which command installs the browser when it is missing, and nothing when it is there', async () => {
    const missing = browserProblem({ version: '1.63.0', executable: '/nowhere/chrome' });
    expect(missing?.passed).toBe(false);
    expect(missing?.summary).toMatch(/Playwright 1\.63\.0 looks for Chromium at \/nowhere\/chrome/);
    expect(missing?.next).toMatch(/^Run `boardsmith install-browser`/);

    const tree = tempTree('bs-smoke-browser-');
    await writeFiles(tree, { chrome: '' });
    expect(browserProblem({ version: '1.63.0', executable: join(tree, 'chrome') })).toBeUndefined();
  });
});

describe('readPlaywrightReport (#1049)', () => {
  it('reads no report when the walk wrote none, or wrote only part of one', async () => {
    const dir = tempTree('bs-smoke-report-');
    expect(await readPlaywrightReport(join(dir, 'report.json'))).toBeUndefined();
    writeFileSync(join(dir, 'report.json'), '{"suites": [{"title": "smo');
    expect(await readPlaywrightReport(join(dir, 'report.json'))).toBeUndefined();
  });

  it('refuses a report it cannot read, rather than reading it as no report', async () => {
    const dir = tempTree('bs-smoke-report-');
    mkdirSync(join(dir, 'report.json'));
    await expect(readPlaywrightReport(join(dir, 'report.json'))).rejects.toThrow(`Could not read ${join(dir, 'report.json')} (EISDIR)`);
  });
});
