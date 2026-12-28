import { existsSync, mkdirSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'vite';
import { describe, expect, it, vi } from 'vitest';
import { checkers } from '../../stepped/examples/checkers.js';
import type { GameRules } from '../../stepped/index.js';
import { steppedProject } from '../commands/stepped-project.test-helper.js';
import { freePort } from './free-port.js';
import { STEPPED_BOARD, STEPPED_COVERAGE, STEPPED_LABELS, STEPPED_PLAYER_DETAILS, STEPPED_PLAYER_STATS, STEPPED_PREFERENCES, steppedPageConfig, steppedPageHtml } from './stepped-page.js';

// Starting Vite under full-suite load can pass Vitest's default. A hang guard, not a budget.
vi.setConfig({ testTimeout: 60_000 });

describe("a boardsmith/stepped game's table page in dev", () => {
  it('mounts a board added or deleted while dev runs, reloading the page, without a restart', async () => {
    const cwd = steppedProject();
    const board = join(cwd, STEPPED_BOARD);
    if (existsSync(board)) rmSync(board);
    // Vite 8 names files by their real path, so a file event under a symlinked temp folder must too.
    const watched = join(realpathSync(cwd), STEPPED_BOARD);
    const page = await steppedPageConfig(cwd, join(cwd, 'src', 'rules'), checkers as unknown as GameRules<unknown>, undefined);
    const port = await freePort();
    // No file watcher: the test tells Vite of each file itself, so no late event of the watcher's can answer for the next.
    const server = await createServer({ ...page, appType: 'custom', logLevel: 'silent', server: { middlewareMode: true, hmr: { port }, watch: null } });
    const socket = new WebSocket(`ws://127.0.0.1:${port}/?token=${server.config.webSocketToken}`, 'vite-hmr');
    const heard = (type: string) =>
      new Promise<void>((resolve) => {
        const listen = (event: MessageEvent) => {
          if ((JSON.parse(String(event.data)) as { type: string }).type !== type) return;
          socket.removeEventListener('message', listen);
          resolve();
        };
        socket.addEventListener('message', listen);
      });
    // The board as the page imports it, once Vite has expanded the glob.
    const mounted = async () => /import\("[^"]*\/src\/ui\/Board\.vue"\)/.test((await server.transformRequest('/@boardsmith/stepped-page.ts'))!.code);
    try {
      await heard('connected');
      expect(await mounted()).toBe(false);
      mkdirSync(join(cwd, 'src', 'ui'), { recursive: true });
      writeFileSync(board, '<template><p>Board</p></template>\n');
      const added = heard('full-reload');
      server.watcher.emit('add', watched);
      await added;
      expect(await mounted()).toBe(true);
      rmSync(board);
      const deleted = heard('full-reload');
      server.watcher.emit('unlink', watched);
      await deleted;
      expect(await mounted()).toBe(false);
    } finally {
      socket.close();
      await server.close();
    }
  });
});

describe("a boardsmith/stepped game's table page entry", () => {
  it("in dev loads the board, its coverage and its preferences only when it mounts the board, so one that fails to load leaves dev's state view working", async () => {
    const cwd = steppedProject();
    mkdirSync(join(cwd, 'src', 'ui'), { recursive: true });
    writeFileSync(join(cwd, STEPPED_BOARD), '<template><p>Board</p></template>\n');
    writeFileSync(join(cwd, STEPPED_COVERAGE), "export default ['move'];\n");
    writeFileSync(join(cwd, STEPPED_PREFERENCES), 'export default {};\n');
    const page = await steppedPageConfig(cwd, join(cwd, 'src', 'rules'), checkers as unknown as GameRules<unknown>, undefined);
    const server = await createServer({ ...page, appType: 'custom', logLevel: 'silent', server: { middlewareMode: true, hmr: false, watch: null } });
    try {
      const entry = (await server.transformRequest('/@boardsmith/stepped-page.ts'))!.code;
      expect(entry).not.toMatch(/import [^;(]* from "[^"]*\/src\/ui\/(Board\.vue|coverage\.ts|preferences\.ts)"/);
      expect(entry).toMatch(/import\("[^"]*\/src\/ui\/Board\.vue"\)/);
    } finally {
      await server.close();
    }
  });
  it("in dev serves a board's boardsmith/ui and boardsmith/client from their source, as the page loads them, never a pre-bundled copy that would not hear the gear (#2200)", async () => {
    const cwd = realpathSync(steppedProject());
    // An installed folder, which Vite would pre-bundle, in place of the link to this checkout, which it would not.
    const installed = join(cwd, 'node_modules', 'boardsmith');
    unlinkSync(installed);
    mkdirSync(installed);
    writeFileSync(join(installed, 'package.json'), JSON.stringify({ name: 'boardsmith', type: 'module', exports: { './ui': './ui.ts', './client': './client.ts' } }));
    for (const entry of ['ui', 'client']) writeFileSync(join(installed, `${entry}.ts`), 'export const shared = {};\n');
    mkdirSync(join(cwd, 'src', 'ui'), { recursive: true });
    writeFileSync(join(cwd, STEPPED_PREFERENCES), "import { shared as ui } from 'boardsmith/ui';\nimport { shared as client } from 'boardsmith/client';\nexport default [ui, client];\n");
    const page = await steppedPageConfig(cwd, join(cwd, 'src', 'rules'), checkers as unknown as GameRules<unknown>, undefined);
    const server = await createServer({ ...page, appType: 'custom', logLevel: 'silent', server: { middlewareMode: true, hmr: false, watch: null } });
    try {
      const served = (await server.transformRequest(`/${STEPPED_PREFERENCES}`))!.code;
      expect([...served.matchAll(/ from "([^"?]+)/g)].map(([, from]) => from)).toEqual(['/node_modules/boardsmith/ui.ts', '/node_modules/boardsmith/client.ts']);
    } finally {
      await server.close();
    }
  });
  it("hands the Action Panel the game's labels file when it has one", async () => {
    const cwd = steppedProject();
    mkdirSync(join(cwd, 'src', 'ui'), { recursive: true });
    writeFileSync(join(cwd, STEPPED_LABELS), 'export default { option: () => undefined };\n');
    const page = await steppedPageConfig(cwd, join(cwd, 'src', 'rules'), checkers as unknown as GameRules<unknown>, undefined);
    const server = await createServer({ ...page, appType: 'custom', logLevel: 'silent', server: { middlewareMode: true, hmr: false, watch: null } });
    try {
      const entry = (await server.transformRequest('/@boardsmith/stepped-page.ts'))!.code;
      expect(entry).toMatch(/^import \* as \w+ from "[^"]*\/src\/ui\/labels\.ts";/m);
      expect(entry).toMatch(/mountTable\('#app', \{ board, labels: \w+\["\/src\/ui\/labels\.ts"\], coverage: covered, [^}]+\}\)/);
    } finally {
      await server.close();
    }
  });
  it("hands the shell the game's preferences file when it has one", async () => {
    const cwd = steppedProject();
    mkdirSync(join(cwd, 'src', 'ui'), { recursive: true });
    writeFileSync(join(cwd, STEPPED_PREFERENCES), 'export const preferences = {};\n');
    const page = await steppedPageConfig(cwd, join(cwd, 'src', 'rules'), checkers as unknown as GameRules<unknown>, undefined);
    const server = await createServer({ ...page, appType: 'custom', logLevel: 'silent', server: { middlewareMode: true, hmr: false, watch: null } });
    try {
      const entry = (await server.transformRequest('/@boardsmith/stepped-page.ts'))!.code;
      expect(entry).toMatch(/import\("[^"]*\/src\/ui\/preferences\.ts"\)/);
      expect(entry).toMatch(/mountTable\('#app', \{.* preferences, /);
    } finally {
      await server.close();
    }
  });
  it("hands the shell the game's coverage file when it has one", async () => {
    const cwd = steppedProject();
    mkdirSync(join(cwd, 'src', 'ui'), { recursive: true });
    writeFileSync(join(cwd, STEPPED_COVERAGE), "export default ['move'];\n");
    const page = await steppedPageConfig(cwd, join(cwd, 'src', 'rules'), checkers as unknown as GameRules<unknown>, undefined);
    const server = await createServer({ ...page, appType: 'custom', logLevel: 'silent', server: { middlewareMode: true, hmr: false, watch: null } });
    try {
      const entry = (await server.transformRequest('/@boardsmith/stepped-page.ts'))!.code;
      expect(entry).toMatch(/import\("[^"]*\/src\/ui\/coverage\.ts"\)/);
      expect(entry).toMatch(/mountTable\('#app', \{ board, labels: [^,]+, coverage: covered, [^}]+\}\)/);
    } finally {
      await server.close();
    }
  });
  it.each([
    ['playerStats', STEPPED_PLAYER_STATS],
    ['playerDetails', STEPPED_PLAYER_DETAILS],
  ])("hands the shell the game's %s component when it has one", async (option, file) => {
    const cwd = steppedProject();
    mkdirSync(join(cwd, 'src', 'ui'), { recursive: true });
    writeFileSync(join(cwd, file), '<template><span>Drawn</span></template>\n');
    const page = await steppedPageConfig(cwd, join(cwd, 'src', 'rules'), checkers as unknown as GameRules<unknown>, undefined);
    const server = await createServer({ ...page, appType: 'custom', logLevel: 'silent', server: { middlewareMode: true, hmr: false, watch: null } });
    try {
      const entry = (await server.transformRequest('/@boardsmith/stepped-page.ts'))!.code;
      expect(entry).toMatch(new RegExp(`^import \\{ default as \\w+ \\} from "[^"]*/${file}";`, 'm'));
      expect(entry).toMatch(new RegExp(`mountTable\\('#app', \\{.* ${option}: \\w+\\["/${file}"\\]`));
    } finally {
      await server.close();
    }
  });
  it("marks no seat as waited on for a game whose rules turn the marker off, and leaves it on otherwise (#2222)", async () => {
    const cwd = steppedProject();
    const entryFor = async (game: GameRules<unknown>) => {
      const server = await createServer({ ...(await steppedPageConfig(cwd, join(cwd, 'src', 'rules'), game, undefined)), appType: 'custom', logLevel: 'silent', server: { middlewareMode: true, hmr: false, watch: null } });
      try {
        return (await server.transformRequest('/@boardsmith/stepped-page.ts'))!.code;
      } finally {
        await server.close();
      }
    };
    expect(await entryFor({ ...(checkers as unknown as GameRules<unknown>), waitingMarker: false })).toMatch(/mountTable\('#app', \{.* marksWaiting: false/);
    expect(await entryFor(checkers as unknown as GameRules<unknown>)).not.toContain('marksWaiting');
  });
});

describe("a boardsmith/stepped game's page HTML", () => {
  it('draws under a phone\'s notch and leaves the body no margin, so the page fills the screen without scrolling', () => {
    const html = steppedPageHtml('Checkers');
    expect(html).toMatch(/<meta name="viewport" content="[^"]*viewport-fit=cover[^"]*">/);
    expect(html).toMatch(/<style>body \{ margin: 0; \}<\/style>/);
  });
});
