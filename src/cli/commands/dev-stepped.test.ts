import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import open from 'open';
import { describe, expect, it, vi } from 'vitest';
import { checkers } from '../../stepped/examples/checkers.js';
import { cribbage } from '../../stepped/examples/cribbage.js';
import { hall } from '../../stepped/examples/hall.js';
import type { GameRules } from '../../stepped/index.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { hostHoldings } from '../dev-host/shutdown.js';
import { freePort } from '../lib/free-port.js';
import { steppedDevBots, steppedDevReset, steppedDevTutorial, startSteppedDevServer } from './dev-stepped.js';
import { endsWithTest, spawnDev } from './dev-project.test-helper.js';
import { caravan } from '../../stepped/examples/caravan.js';

vi.mock('open', () => ({ default: vi.fn(async () => undefined) }));

// The dev host bundles these by path; this links the test to them, loading nothing (#1415).
import.meta.glob(['../../stepped/*.ts', '../../stepped/examples/*.ts', '../../stepped/ui/*.{ts,vue}', '../dev-host/stepped-*.ts']);

// Bundling the rules under full-suite load can pass Vitest's default. A hang guard, not a budget.
vi.setConfig({ testTimeout: 90_000 });

const repo = fileURLToPath(new URL('../../..', import.meta.url));

describe('boardsmith dev on a @boardsmith/engine/stepped world', () => {
  it('opens one tab, not one for each of the 40 seats the world holds', async () => {
    const cwd = tempTree('boardsmith-dev-stepped-');
    mkdirSync(join(cwd, 'src', 'rules'), { recursive: true });
    writeFileSync(join(cwd, 'src', 'rules', 'index.ts'), `export { hall as game } from ${JSON.stringify(fileURLToPath(new URL('../../stepped/examples/hall.ts', import.meta.url)))};\n`);
    symlinkSync(join(repo, 'node_modules'), join(cwd, 'node_modules'));
    const holdings = hostHoldings();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await startSteppedDevServer({ cwd, rulesPath: join(cwd, 'src', 'rules'), game: hall as unknown as GameRules<unknown>, seats: 40, bots: [], port: await freePort(), host: '127.0.0.1', holdings, openBrowser: true, watch: false, palette: [], firstTurnTip: undefined });
      expect(vi.mocked(open)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(open).mock.calls[0]![0]).toMatch(/\/$/);
    } finally {
      log.mockRestore();
      await holdings.run();
    }
  });
});

describe('boardsmith dev --bot on a @boardsmith/engine/stepped game', () => {
  it('seats the bot in each seat named, once, and refuses every seat, a game with no bot, a world and the tutorial', () => {
    expect(steppedDevBots([], {}, checkers, 2)).toEqual([]);
    expect(steppedDevBots([2, 2], {}, checkers, 2)).toEqual([2]);
    expect(() => steppedDevBots([2, 1], {}, checkers, 2)).toThrow('--bot names every seat at the table, so nobody would play the bot. Leave at least one seat out of --bot.');
    expect(() => steppedDevBots([2], {}, cribbage, 2)).toThrow('--bot gives seats to the game’s bot, but Cribbage has none. Give its rules.game a bot (see Bots in the docs), or leave --bot out.');
    expect(() => steppedDevBots([2], {}, hall, 40)).toThrow('--bot gives seats to a game’s bot, but The Hall is a world, which cannot have one. Leave --bot out.');
    expect(() => steppedDevBots([2], { tutorial: true }, checkers, 2)).toThrow('--tutorial plays the tutorial’s own seats, so it takes no --bot. Leave --bot out.');
  });

  it("opens one tab, which follows whose turn it is among the seats the bot does not play, on a page that shows boardsmith.json's first-turn tip (#2168, #2171)", async () => {
    const cwd = checkersProject();
    const holdings = hostHoldings();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.mocked(open).mockClear();
    try {
      await startSteppedDevServer({ cwd, rulesPath: join(cwd, 'src', 'rules'), game: checkers as unknown as GameRules<unknown>, seats: 2, bots: [1], port: await freePort(), host: '127.0.0.1', holdings, openBrowser: true, watch: false, palette: [], firstTurnTip: 'Jump to capture.' });
      const [page] = vi.mocked(open).mock.calls.map(([url]) => url);
      expect(page).toMatch(/\/$/);
      expect(vi.mocked(open).mock.calls).toHaveLength(1);
      expect(await (await fetch(new URL('/@boardsmith/stepped-page.ts', page))).text()).toContain('firstTurnTip: {"text":"Jump to capture.","game":"Checkers"}');
      expect(log.mock.calls.flat().join('\n')).toContain('The bot plays seat 1.');
    } finally {
      log.mockRestore();
      await holdings.run();
    }
  });
});

describe('boardsmith dev --reset on a @boardsmith/engine/stepped game', () => {
  it('forgets what a campaign carried, so the next sitting is its first, and refuses a game that carries nothing', () => {
    const cwd = tempTree('boardsmith-dev-stepped-reset-');
    const store = join(cwd, '.boardsmith-dev-store.json');
    expect(steppedDevReset({}, caravan, cwd)).toBeUndefined();
    writeFileSync(store, JSON.stringify({ carried: { shared: 1, seats: { 1: 0 } } }));
    expect(steppedDevReset({ reset: true }, caravan, cwd)).toBe('Forgot what the campaign carried (.boardsmith-dev-store.json): the next sitting is its first.');
    expect(existsSync(store)).toBe(false);
    expect(steppedDevReset({ reset: true }, caravan, cwd)).toBe('The campaign had carried nothing yet: the next sitting is its first.');
    expect(() => steppedDevReset({ reset: true }, checkers, cwd)).toThrow('--reset forgets what a campaign carried from one sitting to the next, but Checkers declares no carry. Leave --reset out.');
  });

  it('checks --players and --tutorial before it forgets anything, so a refused run keeps the campaign', async () => {
    const cwd = tempTree('boardsmith-dev-stepped-reset-refused-');
    writeFileSync(join(cwd, 'boardsmith.json'), JSON.stringify({ name: 'caravan', backend: 'table' }));
    mkdirSync(join(cwd, 'src', 'rules'), { recursive: true });
    writeFileSync(join(cwd, 'src', 'rules', 'index.ts'), `export { caravan as game } from ${JSON.stringify(fileURLToPath(new URL('../../stepped/examples/caravan.ts', import.meta.url)))};\n`);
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
  const cwd = tempTree('boardsmith-dev-stepped-tutorial-');
  mkdirSync(join(cwd, 'src', 'rules'), { recursive: true });
  writeFileSync(join(cwd, 'src', 'rules', 'index.ts'), `export { checkers as game } from ${JSON.stringify(fileURLToPath(new URL('../../stepped/examples/checkers.ts', import.meta.url)))};\n`);
  symlinkSync(join(repo, 'node_modules'), join(cwd, 'node_modules'));
  return cwd;
};

describe('boardsmith dev --tutorial on a @boardsmith/engine/stepped game', () => {
  it('takes --tutorial for a game with a tutorial, alone', () => {
    expect(steppedDevTutorial({}, checkers)).toBe(false);
    expect(steppedDevTutorial({ tutorial: true }, checkers)).toBe(true);
    expect(() => steppedDevTutorial({ tutorial: true, players: '2' }, checkers)).toThrow('--tutorial starts with the fewest seats the game takes, so it takes no --players. Leave --players out.');
    expect(() => steppedDevTutorial({ tutorial: true }, cribbage)).toThrow('--tutorial plays the game’s tutorial, but Cribbage has none. Give its rules.game a tutorial, or leave --tutorial out.');
    expect(() => steppedDevTutorial({ tutorial: true }, hall)).toThrow('--tutorial plays a game’s tutorial, but The Hall is a world, which has none. Leave --tutorial out.');
  });

  it('serves rules kept outside the project to the tutorial page, which loads them in the browser', async () => {
    const cwd = checkersProject();
    // Real, as the rules path from a real working directory is: macOS links the temp root.
    const rulesPath = realpathSync(tempTree('boardsmith-dev-stepped-shared-rules-'));
    writeFileSync(join(rulesPath, 'index.ts'), `export { checkers as game } from ${JSON.stringify(fileURLToPath(new URL('../../stepped/examples/checkers.ts', import.meta.url)))};\n`);
    const holdings = hostHoldings();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.mocked(open).mockClear();
    try {
      await startSteppedDevServer({ cwd, rulesPath, game: checkers as unknown as GameRules<unknown>, seats: 2, bots: [], port: await freePort(), host: '127.0.0.1', holdings, openBrowser: true, watch: false, palette: [], firstTurnTip: undefined, tutorial: true });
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
      await startSteppedDevServer({ cwd, rulesPath: join(cwd, 'src', 'rules'), game: checkers as unknown as GameRules<unknown>, seats: 2, bots: [], port: await freePort(), host: '127.0.0.1', holdings, openBrowser: true, watch: false, palette: [], firstTurnTip: undefined, tutorial: true });
      expect(vi.mocked(open)).toHaveBeenCalledTimes(1);
      const url = vi.mocked(open).mock.calls[0]![0];
      expect(url).toMatch(/\/tutorial\.html$/);
      expect(await (await fetch(url)).text()).toContain('/@boardsmith/stepped-tutorial.ts');
      expect(await (await fetch(new URL('index.html', url))).text()).toContain('/@boardsmith/stepped-page.ts');
    } finally {
      log.mockRestore();
      await holdings.run();
    }
  });
});
