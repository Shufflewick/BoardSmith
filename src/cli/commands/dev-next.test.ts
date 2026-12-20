import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import open from 'open';
import { describe, expect, it, vi } from 'vitest';
import { checkers } from '../../next/examples/checkers.js';
import { cribbage } from '../../next/examples/cribbage.js';
import { hall } from '../../next/examples/hall.js';
import type { GameRules } from '../../next/index.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { hostHoldings } from '../dev-host/shutdown.js';
import { freePort } from '../lib/free-port.js';
import { nextDevReset, nextDevTutorial, startNextDevServer } from './dev-next.js';
import { endsWithTest, spawnDev } from './dev-project.test-helper.js';
import { caravan } from '../../next/examples/caravan.js';

vi.mock('open', () => ({ default: vi.fn(async () => undefined) }));

// The dev host bundles these by path; this links the test to them, loading nothing (#1415).
import.meta.glob(['../../next/*.ts', '../../next/examples/*.ts', '../../next/ui/*.{ts,vue}', '../dev-host/next-*.ts']);

// Bundling the rules under full-suite load can pass Vitest's default. A hang guard, not a budget.
vi.setConfig({ testTimeout: 90_000 });

const repo = fileURLToPath(new URL('../../..', import.meta.url));

describe('boardsmith dev on a boardsmith/next world', () => {
  it('opens one tab, not one for each of the 40 seats the world holds', async () => {
    const cwd = tempTree('boardsmith-dev-next-');
    mkdirSync(join(cwd, 'src', 'rules'), { recursive: true });
    writeFileSync(join(cwd, 'src', 'rules', 'index.ts'), `export { hall as game } from ${JSON.stringify(fileURLToPath(new URL('../../next/examples/hall.ts', import.meta.url)))};\n`);
    symlinkSync(join(repo, 'node_modules'), join(cwd, 'node_modules'));
    const holdings = hostHoldings();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await startNextDevServer({ cwd, rulesPath: join(cwd, 'src', 'rules'), game: hall as unknown as GameRules<unknown>, seats: 40, port: await freePort(), host: '127.0.0.1', holdings, openBrowser: true, watch: false });
      expect(vi.mocked(open)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(open).mock.calls[0]![0]).toMatch(/\/\?seat=1$/);
    } finally {
      log.mockRestore();
      await holdings.run();
    }
  });
});

describe('boardsmith dev --reset on a boardsmith/next game', () => {
  it('forgets what a campaign carried, so the next sitting is its first, and refuses a game that carries nothing', () => {
    const cwd = tempTree('boardsmith-dev-next-reset-');
    const store = join(cwd, '.boardsmith-dev-store.json');
    expect(nextDevReset({}, caravan, cwd)).toBeUndefined();
    writeFileSync(store, JSON.stringify({ carried: { shared: 1, seats: { 1: 0 } } }));
    expect(nextDevReset({ reset: true }, caravan, cwd)).toBe('Forgot what the campaign carried (.boardsmith-dev-store.json): the next sitting is its first.');
    expect(existsSync(store)).toBe(false);
    expect(nextDevReset({ reset: true }, caravan, cwd)).toBe('The campaign had carried nothing yet: the next sitting is its first.');
    expect(() => nextDevReset({ reset: true }, checkers, cwd)).toThrow('--reset forgets what a campaign carried from one sitting to the next, but Checkers declares no carry. Leave --reset out.');
  });

  it('checks --players and --tutorial before it forgets anything, so a refused run keeps the campaign', async () => {
    const cwd = tempTree('boardsmith-dev-next-reset-refused-');
    writeFileSync(join(cwd, 'boardsmith.json'), JSON.stringify({ name: 'caravan', backend: 'table' }));
    mkdirSync(join(cwd, 'src', 'rules'), { recursive: true });
    writeFileSync(join(cwd, 'src', 'rules', 'index.ts'), `export { caravan as game } from ${JSON.stringify(fileURLToPath(new URL('../../next/examples/caravan.ts', import.meta.url)))};\n`);
    symlinkSync(join(repo, 'node_modules'), join(cwd, 'node_modules'));
    const store = join(cwd, '.boardsmith-dev-store.json');
    writeFileSync(store, JSON.stringify({ carried: { shared: 1, seats: { 1: 0 } } }));
    for (const flags of [['--players', '9'], ['--tutorial']]) {
      const run = spawnDev(cwd, await freePort(), ['--reset', ...flags]);
      endsWithTest(run.child);
      const ended = await run.ended;
      expect(ended.code, ended.output).toBe(1);
      expect(existsSync(store)).toBe(true);
    }
  });
});

const checkersProject = (): string => {
  const cwd = tempTree('boardsmith-dev-next-tutorial-');
  mkdirSync(join(cwd, 'src', 'rules'), { recursive: true });
  writeFileSync(join(cwd, 'src', 'rules', 'index.ts'), `export { checkers as game } from ${JSON.stringify(fileURLToPath(new URL('../../next/examples/checkers.ts', import.meta.url)))};\n`);
  symlinkSync(join(repo, 'node_modules'), join(cwd, 'node_modules'));
  return cwd;
};

describe('boardsmith dev --tutorial on a boardsmith/next game', () => {
  it('takes --tutorial for a game with a tutorial, alone', () => {
    expect(nextDevTutorial({}, checkers)).toBe(false);
    expect(nextDevTutorial({ tutorial: true }, checkers)).toBe(true);
    expect(() => nextDevTutorial({ tutorial: true, players: '2' }, checkers)).toThrow('--tutorial starts with the fewest seats the game takes, so it takes no --players. Leave --players out.');
    expect(() => nextDevTutorial({ tutorial: true }, cribbage)).toThrow('--tutorial plays the game’s tutorial, but Cribbage has none. Give its rules.game a tutorial, or leave --tutorial out.');
    expect(() => nextDevTutorial({ tutorial: true }, hall)).toThrow('--tutorial plays a game’s tutorial, but The Hall is a world, which has none. Leave --tutorial out.');
  });

  it('serves rules kept outside the project to the tutorial page, which loads them in the browser', async () => {
    const cwd = checkersProject();
    // Real, as the rules path from a real working directory is: macOS links the temp root.
    const rulesPath = realpathSync(tempTree('boardsmith-dev-next-shared-rules-'));
    writeFileSync(join(rulesPath, 'index.ts'), `export { checkers as game } from ${JSON.stringify(fileURLToPath(new URL('../../next/examples/checkers.ts', import.meta.url)))};\n`);
    const holdings = hostHoldings();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.mocked(open).mockClear();
    try {
      await startNextDevServer({ cwd, rulesPath, game: checkers as unknown as GameRules<unknown>, seats: 2, port: await freePort(), host: '127.0.0.1', holdings, openBrowser: true, watch: false, tutorial: true });
      const url = vi.mocked(open).mock.calls[0]![0];
      // Vite's /@fs/ takes the path with /, a Windows drive included.
      const served = `/@fs/${rulesPath.split(sep).join('/').replace(/^\//, '')}/index.ts`;
      expect((await fetch(new URL(served, url))).status).toBe(200);
    } finally {
      log.mockRestore();
      await holdings.run();
    }
  });

  it('opens one tab on the tutorial page, which frames the table page as a build lays them out', async () => {
    const cwd = checkersProject();
    const holdings = hostHoldings();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.mocked(open).mockClear();
    try {
      await startNextDevServer({ cwd, rulesPath: join(cwd, 'src', 'rules'), game: checkers as unknown as GameRules<unknown>, seats: 2, port: await freePort(), host: '127.0.0.1', holdings, openBrowser: true, watch: false, tutorial: true });
      expect(vi.mocked(open)).toHaveBeenCalledTimes(1);
      const url = vi.mocked(open).mock.calls[0]![0];
      expect(url).toMatch(/\/tutorial\.html$/);
      expect(await (await fetch(url)).text()).toContain('/@boardsmith/next-tutorial.ts');
      expect(await (await fetch(new URL('index.html', url))).text()).toContain('/@boardsmith/next-page.ts');
    } finally {
      log.mockRestore();
      await holdings.run();
    }
  });
});
