import { existsSync, mkdirSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'vite';
import { describe, expect, it, vi } from 'vitest';
import { checkers } from '../../stepped/examples/checkers.js';
import { notes } from '../../stepped/examples/notes.js';
import type { GameRules } from '../../stepped/index.js';
import { steppedProject } from '../commands/stepped-project.test-helper.js';
import { freePort } from './free-port.js';
import { UI_FILE } from './game-project.js';
import { realtimePageHtml, refuseStrayPage, steppedPageConfig, steppedPageHtml } from './stepped-page.js';

// Starting Vite under full-suite load can pass Vitest's default. A hang guard, not a budget.
vi.setConfig({ testTimeout: 60_000 });

describe("a @boardsmith/engine/stepped game's table page in dev", () => {
  it('mounts a UI file added or deleted while dev runs, reloading the page, without a restart', async () => {
    const cwd = steppedProject();
    const file = join(cwd, UI_FILE);
    if (existsSync(file)) rmSync(file);
    // Vite 8 names files by their real path, so a file event under a symlinked temp folder must too.
    const watched = join(realpathSync(cwd), UI_FILE);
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
    // The file as the page imports it, once Vite has expanded the glob.
    const mounted = async () => /import\("[^"]*\/src\/ui\/index\.ts"\)/.test((await server.transformRequest('/@boardsmith/stepped-page.ts'))!.code);
    try {
      await heard('connected');
      expect(await mounted()).toBe(false);
      mkdirSync(join(cwd, 'src', 'ui'), { recursive: true });
      writeFileSync(file, 'export default {};\n');
      const added = heard('full-reload');
      server.watcher.emit('add', watched);
      await added;
      expect(await mounted()).toBe(true);
      rmSync(file);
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

describe("a @boardsmith/engine/stepped game's table page entry", () => {
  it("in dev loads the game's UI file only when it mounts it, so one that fails to load leaves dev's state view working", async () => {
    const cwd = steppedProject();
    mkdirSync(join(cwd, 'src', 'ui'), { recursive: true });
    writeFileSync(join(cwd, UI_FILE), 'export default {};\n');
    const page = await steppedPageConfig(cwd, join(cwd, 'src', 'rules'), checkers as unknown as GameRules<unknown>, undefined);
    const server = await createServer({ ...page, appType: 'custom', logLevel: 'silent', server: { middlewareMode: true, hmr: false, watch: null } });
    try {
      const entry = (await server.transformRequest('/@boardsmith/stepped-page.ts'))!.code;
      expect(entry).not.toMatch(/import [^;(]* from "[^"]*\/src\/ui\/index\.ts"/);
      expect(entry).toMatch(/import\("[^"]*\/src\/ui\/index\.ts"\)/);
    } finally {
      await server.close();
    }
  });
  it("in dev serves a board's @boardsmith/engine/ui and @boardsmith/engine/client from their source, as the page loads them, never a pre-bundled copy that would not hear the gear (#2200)", async () => {
    const cwd = realpathSync(steppedProject());
    // An installed folder, which Vite would pre-bundle, in place of the link to this checkout, which it would not.
    const installed = join(cwd, 'node_modules', '@boardsmith/engine');
    unlinkSync(installed);
    mkdirSync(installed);
    writeFileSync(join(installed, 'package.json'), JSON.stringify({ name: '@boardsmith/engine', type: 'module', exports: { './ui': './ui.ts', './client': './client.ts' } }));
    for (const entry of ['ui', 'client']) writeFileSync(join(installed, `${entry}.ts`), 'export const shared = {};\n');
    mkdirSync(join(cwd, 'src', 'ui'), { recursive: true });
    writeFileSync(join(cwd, UI_FILE), "import { shared as ui } from '@boardsmith/engine/ui';\nimport { shared as client } from '@boardsmith/engine/client';\nexport default [ui, client];\n");
    const page = await steppedPageConfig(cwd, join(cwd, 'src', 'rules'), checkers as unknown as GameRules<unknown>, undefined);
    const server = await createServer({ ...page, appType: 'custom', logLevel: 'silent', server: { middlewareMode: true, hmr: false, watch: null } });
    try {
      const served = (await server.transformRequest(`/${UI_FILE}`))!.code;
      expect([...served.matchAll(/ from "([^"?]+)/g)].map(([, from]) => from)).toEqual(['/node_modules/@boardsmith/engine/ui.ts', '/node_modules/@boardsmith/engine/client.ts']);
    } finally {
      await server.close();
    }
  });
  it("marks no seat as waited on for a game whose rules turn the marker off, and tells a world's page that it is one (#2222, #2264)", async () => {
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
    expect(await entryFor(checkers as unknown as GameRules<unknown>)).not.toMatch(/marksWaiting|world/);
    expect(await entryFor(notes as unknown as GameRules<unknown>)).toMatch(/mountTable\('#app', \{.* world: true/);
  });
});

describe("a game's page HTML", () => {
  it.each([['a table', steppedPageHtml], ['a real-time', realtimePageHtml]])("draws %s game under a phone's notch and leaves the body no margin, so the page fills the screen without scrolling", (_kind, pageHtml) => {
    const html = pageHtml('Checkers');
    expect(html).toMatch(/<meta name="viewport" content="[^"]*viewport-fit=cover[^"]*">/);
    expect(html).toMatch(/<style>body \{ margin: 0; \}<\/style>/);
  });
});

describe('files a project holds that its page would never show (#2227)', () => {
  it("refuses a board with no src/ui/index.ts to define it, and a real-time game's own index.html, saying what to do", () => {
    const cwd = steppedProject();
    mkdirSync(join(cwd, 'src', 'ui'), { recursive: true });
    rmSync(join(cwd, UI_FILE), { force: true });
    const game = checkers as unknown as GameRules<unknown>;
    writeFileSync(join(cwd, 'src', 'ui', 'Board.vue'), '<template><p>Board</p></template>\n');
    expect(() => refuseStrayPage(cwd, game)).toThrow(`there is no such file, so ${join(cwd, 'src', 'ui', 'Board.vue')} would never be shown. Create it with \`export default defineUi<typeof game>({ board: Board });\``);
    rmSync(join(cwd, 'src', 'ui', 'Board.vue'));
    for (const file of ['labels.ts', join('parts', 'Board.vue')]) {
      mkdirSync(join(cwd, 'src', 'ui', 'parts'), { recursive: true });
      writeFileSync(join(cwd, 'src', 'ui', file), 'export default {};\n');
      expect(() => refuseStrayPage(cwd, game)).toThrow(`so ${join(cwd, 'src', 'ui', file)} would never be shown`);
      rmSync(join(cwd, 'src', 'ui', file));
    }
    writeFileSync(join(cwd, 'src', 'ui', 'theme.css'), ':root {}\n');
    expect(() => refuseStrayPage(cwd, game)).not.toThrow();
    writeFileSync(join(cwd, 'src', 'ui', 'Board.vue'), '<template><p>Board</p></template>\n');
    writeFileSync(join(cwd, UI_FILE), 'export default {};\n');
    expect(() => refuseStrayPage(cwd, game)).not.toThrow();
    writeFileSync(join(cwd, 'index.html'), '<!doctype html>\n');
    expect(() => refuseStrayPage(cwd)).toThrow(`BoardSmith builds a game's pages itself, so ${join(cwd, 'index.html')} would never be shown. Move any styles it holds into a CSS file src/ui/index.ts imports, then delete it: the game's own UI is what src/ui/index.ts gives defineUi.`);
  });
});
