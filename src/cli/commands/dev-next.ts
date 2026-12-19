import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { styleText } from 'node:util';
import open from 'open';
import type { Plugin as VitePlugin } from 'vite';
import type { WebSocket } from 'ws';
import type { GameRules } from '../../next/index.js';
import { createDevTable, type DevTable } from '../dev-host/next-dev-table.js';
import { announceHost, type HostHoldings } from '../dev-host/shutdown.js';
import { withCommandBuildDir } from '../lib/command-build-dir.js';
import { RECORDINGS_DIR } from '../lib/next-game.js';
import { nextPageConfig, nextPageHtml } from '../lib/next-page.js';
import { isSameOrInside } from '../lib/path-inside.js';
import { getProjectContext } from '../lib/project-context.js';
import { answerAlive, claimWebSocketPath, devNotFoundMiddleware, resolveDevHostDir, serveDevDocuments, serveVite } from './dev-server.js';
import { loadNextGame, toPosix } from './game-runtime.js';

/** Where the dev host's pages reach the table. */
export const NEXT_DEV_SOCKET = '/__boardsmith-next';

/** The page each seat's frame loads: the table page a build ships. */
const TABLE_PAGE = '/__table.html';

const hostHtml = (title: string, main: string) => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><title>${title} (dev)</title></head>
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
      serveDevDocuments(server, (url) => (url === '/' ? hostHtml(title, main) : url === TABLE_PAGE ? nextPageHtml(title) : null));
      return devNotFoundMiddleware(server, () => `Game assets live in the project's public/ directory and are served from the site root: public/x.png is /x.png.\n`);
    },
  };
}

type FromPage =
  | { readonly type: 'request'; readonly requestId: string; readonly seat: number; readonly op: string; readonly payload: { readonly move: string; readonly picks: Record<string, never>; readonly step: number } }
  | { readonly type: 'travel'; readonly to: number }
  | { readonly type: 'restart' }
  | { readonly type: 'save' };

// Each message is answered, or the table is shown again with a notice, so a page never waits on one the host could not read.
function receive(table: DevTable, message: FromPage, send: (message: unknown) => void, show: (notice?: string) => void, save: () => string): void {
  if (message.type === 'request') {
    const { requestId, seat, op, payload } = message;
    if (op === 'nextPick') return send({ type: 'answer', requestId, result: table.nextPick(seat, payload) });
    if (op !== 'play') return send({ type: 'answer', requestId, result: { ok: false, reason: `The table answers nextPick and play, not ${op}.` } });
    const result = table.play(seat, payload);
    if (result.ok) show();
    return send({ type: 'answer', requestId, result });
  }
  if (message.type === 'travel') table.travel(message.to);
  if (message.type === 'restart') table.restart();
  show(message.type === 'save' ? `Saved ${save()}; \`boardsmith test\` replays it.` : undefined);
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
  const table = createDevTable(options.game, { seats: options.seats, seed: `dev-${Date.now()}` });
  const pages = new Set<WebSocket>();
  const sendTo = (socket: WebSocket, message: unknown) => socket.send(JSON.stringify(message));
  const show = (notice?: string) => {
    for (const page of pages) sendTo(page, { type: 'table', ...table.shown(), ...(notice === undefined ? {} : { notice }) });
  };
  const save = () => {
    const path = join(RECORDINGS_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    mkdirSync(join(cwd, RECORDINGS_DIR), { recursive: true });
    writeFileSync(join(cwd, path), `${JSON.stringify(table.recording(), null, 2)}\n`);
    return path;
  };

  const socket = claimWebSocketPath(NEXT_DEV_SOCKET, (page) => {
    pages.add(page);
    sendTo(page, { type: 'table', ...table.shown() });
    page.on('message', (data) => {
      try {
        receive(table, JSON.parse(String(data)) as FromPage, (message) => sendTo(page, message), show, save);
      } catch (error) {
        sendTo(page, { type: 'table', ...table.shown(), notice: (error as Error).message });
      }
    });
    page.on('close', () => pages.delete(page));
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

  // One reload at a time, each from the rules as saved when it starts, so a quick second save is never lost.
  let reloading = Promise.resolve();
  served.vite.watcher.add(rulesPath);
  served.vite.watcher.on('change', (changed: string) => {
    if (!isSameOrInside(rulesPath, changed)) return;
    reloading = reloading.then(async () => {
      try {
        const game = await withCommandBuildDir(cwd, 'dev', (tempDir) => loadNextGame(rulesPath, tempDir, getProjectContext(cwd)));
        if (game === undefined) throw new Error(`${join(rulesPath, 'index.ts')} no longer exports a game written with boardsmith/next.`);
        const dropped = table.reload(game);
        show(dropped ?? `Reloaded the rules after ${relative(cwd, changed)} changed, and replayed the moves.`);
      } catch (error) {
        show(`The rules did not reload: ${(error as Error).message}`);
      }
    });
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
