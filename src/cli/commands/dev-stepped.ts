import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { styleText } from 'node:util';
import open from 'open';
import type { Plugin as VitePlugin } from 'vite';
import type { GameRules, SeatColour } from '../../stepped/index.js';
import { announceHost, type HostHoldings } from '../dev-host/shutdown.js';
import { clearCarried, devStorePath } from '../dev-host/stepped-carry-store.js';
import { RECORDINGS_DIR } from '../lib/stepped-game.js';
import { STEPPED_TUTORIAL, steppedPageConfig, steppedPageHtml, steppedTutorialHtml } from '../lib/stepped-page.js';
import { isSameOrInside } from '../lib/path-inside.js';
import { escapeHtml } from '../lib/project-scaffold.js';
import { claimWebSocketPath, devNotFoundMiddleware, resolveDevHostDir, serveDevDocuments, serveVite } from './dev-server.js';
import { toPosix } from '../lib/posix-path.js';
import { startSteppedDevHost, type FromPage } from './stepped-dev-host.js';

export const STEPPED_DEV_SOCKET = '/__boardsmith-stepped';

// The page each seat's frame loads: the table page a build ships, at the path the tutorial page frames it from.
const TABLE_PAGE = '/index.html';

// `--tutorial` plays the game's tutorial page, at the fewest seats the game takes.
export function steppedDevTutorial(options: { readonly tutorial?: boolean; readonly players?: string }, game: { readonly name: string; readonly world?: true; readonly tutorial?: object }): boolean {
  if (options.tutorial !== true) return false;
  if (options.players !== undefined) throw new Error('--tutorial starts with the fewest seats the game takes, so it takes no --players. Leave --players out.');
  if (game.world === true) throw new Error(`--tutorial plays a game’s tutorial, but ${game.name} is a world, which has none. Leave --tutorial out.`);
  if (game.tutorial === undefined) throw new Error(`--tutorial plays the game’s tutorial, but ${game.name} has none. Give its rules.game a tutorial, or leave --tutorial out.`);
  return true;
}

// `--bot` seats the game's bot in each seat it names, sorted and each once.
export function steppedDevBots(named: readonly number[], options: { readonly tutorial?: boolean }, game: { readonly name: string; readonly world?: true; readonly bot?: object }, seats: number): number[] {
  if (named.length === 0) return [];
  if (game.world === true) throw new Error(`--bot gives seats to a game’s bot, but ${game.name} is a world, which cannot have one. Leave --bot out.`);
  if (game.bot === undefined) throw new Error(`--bot gives seats to the game’s bot, but ${game.name} has none. Give its rules.game a bot (see Bots in the docs), or leave --bot out.`);
  if (options.tutorial === true) throw new Error('--tutorial plays the tutorial’s own seats, so it takes no --bot. Leave --bot out.');
  const bots = [...new Set(named)].sort((a, b) => a - b);
  if (bots.length >= seats) throw new Error('--bot names every seat at the table, so nobody would play the bot. Leave at least one seat out of --bot.');
  return bots;
}

// `--reset` forgets what a campaign carried; returns what it did, for dev to say, or nothing without the flag.
export function steppedDevReset(options: { readonly reset?: boolean }, game: { readonly name: string; readonly carry?: object }, cwd: string): string | undefined {
  if (options.reset !== true) return undefined;
  if (game.carry === undefined) throw new Error(`--reset forgets what a campaign carried from one sitting to the next, but ${game.name} declares no carry. Leave --reset out.`);
  const store = devStorePath(cwd);
  return clearCarried(store) ? `Forgot what the campaign carried (${relative(cwd, store)}): the next sitting is its first.` : 'The campaign had carried nothing yet: the next sitting is its first.';
}

export const steppedHostHtml = (title: string, main: string) => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><title>${escapeHtml(title)} (dev)</title></head>
<body><script type="module" src="${main}"></script></body>
</html>
`;

function devPlugin(game: GameRules<unknown>, devHostDir: string): VitePlugin {
  const title = game.name;
  return {
    name: 'boardsmith-stepped-dev-host',
    enforce: 'pre',
    config: () => ({ appType: 'custom' as const }),
    configureServer(server) {
      const main = `/@fs/${toPosix(join(devHostDir, 'stepped-host-main.ts'))}`;
      const tutorial = game.tutorial === undefined ? null : steppedTutorialHtml(title);
      serveDevDocuments(server, (url) => (url === '/' ? steppedHostHtml(title, main) : url === TABLE_PAGE ? steppedPageHtml(title) : url === `/${STEPPED_TUTORIAL}` ? tutorial : null));
      return devNotFoundMiddleware(server, () => `Game assets live in the project's public/ directory and are named by a path relative to the page: public/x.png is x.png, never /x.png.\n`);
    },
  };
}

export async function startSteppedDevServer(options: {
  readonly cwd: string;
  readonly rulesPath: string;
  readonly game: GameRules<unknown>;
  readonly seats: number;
  readonly bots: readonly number[];
  readonly palette: readonly SeatColour[];
  readonly port: number;
  readonly host: string;
  readonly holdings: HostHoldings;
  readonly openBrowser: boolean;
  readonly watch: boolean;
  readonly tutorial?: boolean;
  readonly firstTurnTip: string | undefined;
}): Promise<void> {
  const { cwd, rulesPath } = options;
  const host = await options.holdings.acquire(
    () => startSteppedDevHost({ cwd, rulesPath, seats: options.seats, seed: `dev-${Date.now()}`, carryStore: options.game.carry === undefined ? null : devStorePath(cwd), bots: options.bots, palette: options.palette }),
    (started) => [{ name: 'the rules worker', close: () => started.close() }],
  );

  const socket = claimWebSocketPath(STEPPED_DEV_SOCKET, (page) => {
    const joined = host.join((message) => page.send(JSON.stringify(message)));
    page.on('message', (data) => {
      void joined.then(({ receive }) => receive(JSON.parse(String(data)) as FromPage));
    });
    page.on('close', () => void joined.then(({ leave }) => leave()));
  });

  const devHostDir = resolveDevHostDir(dirname(fileURLToPath(import.meta.url)), 'stepped-host-main.ts');
  const page = await steppedPageConfig(cwd, rulesPath, options.game, options.firstTurnTip);
  const served = await options.holdings.acquire(
    () =>
      serveVite({
        config: {
          ...page,
          plugins: [...page.plugins!, devPlugin(options.game, devHostDir)],
          // The rules too, which boardsmith.json may keep outside the project: the tutorial page loads them in the browser.
          server: { fs: { allow: [cwd, rulesPath, resolve(devHostDir, '..', '..', '..')] } },
        },
        projectDir: cwd,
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
    announceHost({ hostUrl: `${served.localUrl}/${STEPPED_TUTORIAL}`, what: 'Tutorial', join: 'the tab plays the learner', networkUrls: served.networkUrls.map((url) => `${url}/${STEPPED_TUTORIAL}`) });
    console.log(styleText('dim', `  The tab plays the ${options.game.name} tutorial as the platform's tutorial.html does. Saving the rules reloads it.`));
    if (options.openBrowser) await open(`${served.localUrl}/${STEPPED_TUTORIAL}`);
  } else {
    await announceTable(served, options);
  }
  console.log(styleText('green', '\n  Ready! Press Ctrl+C to stop.\n'));
}

// Opens one tab, which plays whichever seat no bot plays the game awaits, or seat 1 of a world; `?seat=N` keeps a tab on one seat.
async function announceTable(
  served: { readonly localUrl: string; readonly networkUrls: readonly string[] },
  options: { readonly game: GameRules<unknown>; readonly seats: number; readonly bots: readonly number[]; readonly openBrowser: boolean },
): Promise<void> {
  const world = options.game.world === true;
  announceHost({ hostUrl: served.localUrl, what: 'Dev host', join: 'add ?seat=2 to play seat 2', networkUrls: served.networkUrls });
  if (world) console.log(styleText('dim', `  ${options.game.name}, ${options.seats} seats. The tab plays seat 1, or the seat in its address (?seat=2); the bar's seat menu switches it.`));
  else if (options.game.bot === undefined) console.log(styleText('dim', `  ${options.game.name}, ${options.seats} seats. The tab plays whichever seat the game awaits; the bar's seat menu stops it on one seat, as an address with ?seat=2 does.`));
  else console.log(styleText('dim', `  ${options.game.name}, ${options.seats} seats. The tab plays whichever seat the game awaits; a seat chosen in the bar's seat menu plays against the bot, which takes the seats no tab has open.${options.bots.length === 0 ? ' Two tabs opened at ?seat=1 and ?seat=2 play each other with no bot.' : ''}`));
  if (options.bots.length > 0) console.log(styleText('dim', `  The bot plays ${options.bots.length === 1 ? 'seat' : 'seats'} ${options.bots.join(' and ')}.`));
  console.log(styleText('dim', '  The bar\'s Moves list goes back to any move. Saving the rules replays the moves into them.'));
  console.log(styleText('dim', `  "Save as test" writes the moves so far to ${RECORDINGS_DIR}/, which \`boardsmith test\` replays.`));
  if (options.openBrowser) await open(`${served.localUrl}/`);
}
