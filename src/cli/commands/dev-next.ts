import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { styleText } from 'node:util';
import open from 'open';
import type { Plugin as VitePlugin } from 'vite';
import type { GameRules } from '../../next/index.js';
import { announceHost, type HostHoldings } from '../dev-host/shutdown.js';
import { RECORDINGS_DIR } from '../lib/next-game.js';
import { nextPageConfig, nextPageHtml } from '../lib/next-page.js';
import { isSameOrInside } from '../lib/path-inside.js';
import { escapeHtml } from '../lib/project-scaffold.js';
import { answerAlive, claimWebSocketPath, devNotFoundMiddleware, resolveDevHostDir, serveDevDocuments, serveVite } from './dev-server.js';
import { toPosix } from './game-runtime.js';
import { startNextDevHost, type FromPage } from './next-dev-host.js';

/** Where the dev host's pages reach the table. */
export const NEXT_DEV_SOCKET = '/__boardsmith-next';

/** The page each seat's frame loads: the table page a build ships. */
const TABLE_PAGE = '/__table.html';

/** The dev host's own page, which frames the table page for the seat in its address. */
export const nextHostHtml = (title: string, main: string) => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><title>${escapeHtml(title)} (dev)</title></head>
<body><script type="module" src="${main}"></script></body>
</html>
`;

function devPlugin(title: string, devHostDir: string): VitePlugin {
  return {
    name: 'boardsmith-next-dev-host',
    enforce: 'pre',
    config: () => ({ appType: 'custom' as const }),
    configureServer(server) {
      answerAlive(server);
      const main = `/@fs/${toPosix(join(devHostDir, 'next-host-main.ts'))}`;
      serveDevDocuments(server, (url) => (url === '/' ? nextHostHtml(title, main) : url === TABLE_PAGE ? nextPageHtml(title) : null));
      return devNotFoundMiddleware(server, () => `Game assets live in the project's public/ directory and are served from the site root: public/x.png is /x.png.\n`);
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
}): Promise<void> {
  const { cwd, rulesPath } = options;
  const host = await options.holdings.acquire(
    () => startNextDevHost({ cwd, rulesPath, seats: options.seats, seed: `dev-${Date.now()}` }),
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
  const page = nextPageConfig(cwd, options.game.name);
  const served = await options.holdings.acquire(
    () =>
      serveVite({
        config: {
          ...page,
          plugins: [...page.plugins!, devPlugin(options.game.name, devHostDir)],
          server: { fs: { allow: [cwd, resolve(devHostDir, '..', '..', '..')] } },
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

  announceHost({ hostUrl: served.localUrl, what: 'Dev host', join: 'each tab plays a seat', networkUrls: served.networkUrls });
  console.log(styleText('dim', `  ${options.game.name}, ${options.seats} seats. Each tab plays the seat in its address (?seat=2); the bar switches it.`));
  console.log(styleText('dim', '  Click a move in the list to go back to it. Saving the rules replays the moves into them.'));
  console.log(styleText('dim', `  "Save as test" writes the moves so far to ${RECORDINGS_DIR}/, which \`boardsmith test\` replays.`));
  if (options.openBrowser) {
    for (let seat = 1; seat <= options.seats; seat += 1) await open(`${served.localUrl}/?seat=${seat}`);
  }
  console.log(styleText('green', '\n  Ready! Press Ctrl+C to stop.\n'));
}
