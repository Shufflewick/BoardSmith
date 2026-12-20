import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { styleText } from 'node:util';
import open from 'open';
import type { Plugin as VitePlugin } from 'vite';
import type { GameRules } from '../../next/index.js';
import { announceHost, type HostHoldings } from '../dev-host/shutdown.js';
import { devStorePath } from '../dev-host/persistence-file-store.js';
import { clearCarried } from '../dev-host/next-carry-store.js';
import { RECORDINGS_DIR } from '../lib/next-game.js';
import { NEXT_TUTORIAL, nextPageConfig, nextPageHtml, nextTutorialHtml } from '../lib/next-page.js';
import { isSameOrInside } from '../lib/path-inside.js';
import { escapeHtml } from '../lib/project-scaffold.js';
import { answerAlive, claimWebSocketPath, devNotFoundMiddleware, resolveDevHostDir, serveDevDocuments, serveVite } from './dev-server.js';
import { toPosix } from '../lib/posix-path.js';
import { startNextDevHost, type FromPage } from './next-dev-host.js';

export const NEXT_DEV_SOCKET = '/__boardsmith-next';

// The page each seat's frame loads: the table page a build ships, at the path the tutorial page frames it from.
const TABLE_PAGE = '/index.html';

// `--tutorial` plays the game's tutorial page; a boardsmith/next tutorial is one, with no lessons to name, at the fewest seats the game takes.
export function nextDevTutorial(options: { readonly tutorial?: boolean | string; readonly players?: string }, game: { readonly name: string; readonly world?: true; readonly tutorial?: object }): boolean {
  const flag = options.tutorial;
  if (flag === undefined || flag === false) return false;
  if (typeof flag === 'string') throw new Error(`--tutorial ${flag} names a lesson, but a tutorial written with boardsmith/next has no lessons. Pass --tutorial alone.`);
  if (options.players !== undefined) throw new Error('--tutorial starts with the fewest seats the game takes, so it takes no --players. Leave --players out.');
  if (game.world === true) throw new Error(`--tutorial plays a game’s tutorial, but ${game.name} is a world, which has none. Leave --tutorial out.`);
  if (game.tutorial === undefined) throw new Error(`--tutorial plays the game’s tutorial, but ${game.name} has none. Give its rules.game a tutorial, or leave --tutorial out.`);
  return true;
}

// `--reset` forgets what a campaign carried; returns what it did, for dev to say, or nothing without the flag.
export function nextDevReset(options: { readonly reset?: boolean }, game: { readonly name: string; readonly carry?: object }, cwd: string): string | undefined {
  if (options.reset !== true) return undefined;
  if (game.carry === undefined) throw new Error(`--reset forgets what a campaign carried from one sitting to the next, but ${game.name} declares no carry. Leave --reset out.`);
  const store = devStorePath(cwd);
  return clearCarried(store) ? `Forgot what the campaign carried (${relative(cwd, store)}): the next sitting is its first.` : 'The campaign had carried nothing yet: the next sitting is its first.';
}

export const nextHostHtml = (title: string, main: string) => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><title>${escapeHtml(title)} (dev)</title></head>
<body><script type="module" src="${main}"></script></body>
</html>
`;

function devPlugin(game: GameRules<unknown>, devHostDir: string): VitePlugin {
  const title = game.name;
  return {
    name: 'boardsmith-next-dev-host',
    enforce: 'pre',
    config: () => ({ appType: 'custom' as const }),
    configureServer(server) {
      answerAlive(server);
      const main = `/@fs/${toPosix(join(devHostDir, 'next-host-main.ts'))}`;
      const tutorial = game.tutorial === undefined ? null : nextTutorialHtml(title);
      serveDevDocuments(server, (url) => (url === '/' ? nextHostHtml(title, main) : url === TABLE_PAGE ? nextPageHtml(title) : url === `/${NEXT_TUTORIAL}` ? tutorial : null));
      return devNotFoundMiddleware(server, () => `Game assets live in the project's public/ directory and are named by a path relative to the page: public/x.png is x.png, never /x.png.\n`);
    },
  };
}

export async function startNextDevServer(options: {
  readonly cwd: string;
  readonly rulesPath: string;
  readonly game: GameRules<unknown>;
  readonly seats: number;
  readonly port: number;
  readonly host: string;
  readonly holdings: HostHoldings;
  readonly openBrowser: boolean;
  readonly watch: boolean;
  readonly tutorial?: boolean;
}): Promise<void> {
  const { cwd, rulesPath } = options;
  const host = await options.holdings.acquire(
    () => startNextDevHost({ cwd, rulesPath, seats: options.seats, seed: `dev-${Date.now()}`, carryStore: options.game.carry === undefined ? null : devStorePath(cwd) }),
    (started) => [{ name: 'the rules worker', close: () => started.close() }],
  );

  const socket = claimWebSocketPath(NEXT_DEV_SOCKET, (page) => {
    const joined = host.join((message) => page.send(JSON.stringify(message)));
    page.on('message', (data) => {
      void joined.then(({ receive }) => receive(JSON.parse(String(data)) as FromPage));
    });
    page.on('close', () => void joined.then(({ leave }) => leave()));
  });

  const devHostDir = resolveDevHostDir(dirname(fileURLToPath(import.meta.url)), 'next-host-main.ts');
  const page = await nextPageConfig(cwd, rulesPath, options.game);
  const served = await options.holdings.acquire(
    () =>
      serveVite({
        config: {
          ...page,
          plugins: [...page.plugins!, devPlugin(options.game, devHostDir)],
          // The rules too, which boardsmith.json may keep outside the project: the tutorial page loads them in the browser.
          server: { fs: { allow: [cwd, rulesPath, resolve(devHostDir, '..', '..', '..')] } },
          optimizeDeps: { include: ['vue'], exclude: ['boardsmith', 'boardsmith/next', 'boardsmith/next/ui'] },
        },
        port: options.port,
        host: options.host,
        watch: options.watch,
        sockets: [socket],
        release: () => socket.close(),
      }),
    (opened) => [{ name: "the table's socket", close: () => socket.close() }, ...opened.resources],
  );

  served.vite.watcher.add(rulesPath);
  served.vite.watcher.on('change', (changed: string) => {
    if (isSameOrInside(rulesPath, changed)) void host.reload(changed);
  });

  if (options.tutorial === true) {
    announceHost({ hostUrl: `${served.localUrl}/${NEXT_TUTORIAL}`, what: 'Tutorial', join: 'the tab plays the learner', networkUrls: served.networkUrls.map((url) => `${url}/${NEXT_TUTORIAL}`) });
    console.log(styleText('dim', `  The tab plays the ${options.game.name} tutorial as the platform's tutorial.html does. Saving the rules reloads it.`));
    if (options.openBrowser) await open(`${served.localUrl}/${NEXT_TUTORIAL}`);
  } else {
    announceHost({ hostUrl: served.localUrl, what: 'Dev host', join: 'each tab plays a seat', networkUrls: served.networkUrls });
    console.log(styleText('dim', `  ${options.game.name}, ${options.seats} seats. Each tab plays the seat in its address (?seat=2); the bar switches it.`));
    console.log(styleText('dim', '  Click a move in the list to go back to it. Saving the rules replays the moves into them.'));
    console.log(styleText('dim', `  "Save as test" writes the moves so far to ${RECORDINGS_DIR}/, which \`boardsmith test\` replays.`));
    // A world may hold hundreds of seats, so it opens one tab; its bar switches seats.
    const tabs = options.game.world === true ? 1 : options.seats;
    if (options.openBrowser) {
      for (let seat = 1; seat <= tabs; seat += 1) await open(`${served.localUrl}/?seat=${seat}`);
    }
  }
  console.log(styleText('green', '\n  Ready! Press Ctrl+C to stop.\n'));
}
