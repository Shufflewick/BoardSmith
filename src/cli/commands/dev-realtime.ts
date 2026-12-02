import { randomInt, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { styleText } from 'node:util';
import open from 'open';
import type { Plugin as VitePlugin } from 'vite';

import { REALTIME_RELAY_PATH, STEP_MS, STEPS_PER_SECOND } from '../../realtime/index.js';
import { createRealtimeRelay } from '../dev-host/realtime-relay.js';
import { announceHost, type HeldResource, type HostHoldings } from '../dev-host/shutdown.js';
import { TABLE_UI_ENTRY } from '../lib/game-project.js';
import { answerAlive, claimWebSocketPath, devNotFoundMiddleware, resolveDevHostDir, serveDevDocuments, serveVite } from './dev-server.js';

const REVEAL_LIMIT = 2 ** 32;

function realtimeDevPlugin(entryPath: string): VitePlugin {
  return {
    name: 'boardsmith-realtime-dev-host',
    enforce: 'pre',
    config: () => ({ appType: 'custom' as const }),
    configureServer(server) {
      answerAlive(server);
      serveDevDocuments(server, (url) => (url === '/' || url === '/index.html' ? readFileSync(entryPath, 'utf-8') : null));
      return devNotFoundMiddleware(
        server,
        () => `Game assets live in the project's public/ directory and are served from the site root: public/x.png is /x.png.\n`,
      );
    },
  };
}

export async function startRealtimeDevServer(options: {
  readonly cwd: string;
  readonly uiPath: string;
  readonly displayName: string;
  readonly seats: number;
  readonly port: number;
  readonly host: string;
  readonly holdings: HostHoldings;
  readonly openBrowser: boolean;
  readonly watch: boolean;
}): Promise<void> {
  const seed = randomUUID();
  const relay = createRealtimeRelay({ seats: options.seats, seed, reveal: () => randomInt(REVEAL_LIMIT) });
  let clock: NodeJS.Timeout | null = null;
  // The clock runs only while a page is open, so a page that opens later does not replay hours of idle steps.
  const keepTime = () => {
    if (relay.pages > 0 && clock === null) clock = setInterval(() => relay.tick(), STEP_MS);
    if (relay.pages === 0 && clock !== null) {
      clearInterval(clock);
      clock = null;
    }
  };

  const relaySocket = claimWebSocketPath(REALTIME_RELAY_PATH, (socket) => {
    const page = relay.join((message) => socket.send(JSON.stringify(message)));
    keepTime();
    socket.on('message', (data) => {
      try {
        page.receive(String(data));
      } catch (error) {
        console.error(styleText('red', `[boardsmith dev] ${error instanceof Error ? error.message : String(error)}`));
      }
    });
    socket.on('close', () => {
      page.leave();
      keepTime();
    });
  });

  const pages: readonly HeldResource[] = [
    {
      name: 'the relay clock',
      close: () => {
        if (clock !== null) clearInterval(clock);
        clock = null;
      },
    },
    { name: "the relay's socket", close: () => relaySocket.close() },
  ];
  const boardsmithRoot = resolve(resolveDevHostDir(dirname(fileURLToPath(import.meta.url)), 'host-main.ts'), '..', '..', '..');
  const served = await options.holdings.acquire(
    () =>
      serveVite({
        config: {
          root: options.uiPath,
          server: { fs: { allow: [options.uiPath, options.cwd, boardsmithRoot] } },
          plugins: [realtimeDevPlugin(join(options.uiPath, TABLE_UI_ENTRY))],
          optimizeDeps: { exclude: ['boardsmith', 'boardsmith/realtime'] },
        },
        port: options.port,
        host: options.host,
        watch: options.watch,
        sockets: [relaySocket],
        release: () => relaySocket.close(),
      }),
    (opened) => [...pages, ...opened.resources],
  );

  announceHost({
    hostUrl: served.localUrl,
    what: 'Real-time host',
    join: 'others can join',
    networkUrls: served.networkUrls,
    say: (line) => console.log(line),
    green: (text: string) => styleText('green', text),
    cyan: (text: string) => styleText('cyan', text),
  });
  console.log(styleText('dim', `  Real-time game: ${options.displayName}, ${options.seats} seat(s), seed ${seed}.`));
  console.log(styleText('dim', `  A local relay plays ${STEPS_PER_SECOND} steps a second while a page is open. Each page takes the lowest free seat; a page past the last seat watches.`));
  if (options.openBrowser) await open(served.localUrl);
  console.log(styleText('green', '\n  Ready! Press Ctrl+C to stop.\n'));
}
