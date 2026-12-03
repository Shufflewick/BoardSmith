import { randomInt, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { styleText } from 'node:util';
import open from 'open';
import type { Plugin as VitePlugin } from 'vite';

import { REVEAL_LIMIT } from '../../realtime/index.js';
import { REALTIME_RELAY_PATH, STEPS_PER_SECOND } from '../../realtime/protocol.js';
import { createRealtimeRelay, describeDesync, type DesyncReport } from '../dev-host/realtime-relay.js';
import { announceHost, type HeldResource, type HostHoldings } from '../dev-host/shutdown.js';
import { TABLE_UI_ENTRY } from '../lib/game-project.js';
import { answerAlive, claimWebSocketPath, devNotFoundMiddleware, resolveDevHostDir, serveDevDocuments, serveVite } from './dev-server.js';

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
  const match = { id: randomUUID(), seed: randomUUID(), seats: options.seats };
  // A page's bad message, or a desync report that cannot be saved, must not stop the host for every other page.
  const reported = (run: () => void) => {
    try {
      run();
    } catch (error) {
      console.error(styleText('red', `[boardsmith dev] ${error instanceof Error ? error.message : String(error)}`));
    }
  };
  const saveDesync = (report: DesyncReport) => {
    const dir = join(options.cwd, '.boardsmith', 'desyncs');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${report.seed}-step-${report.step}.json`);
    writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`);
    console.error(styleText('red', `\n[boardsmith dev] ${describeDesync(report)}`));
    console.error(
      styleText('red', `  Saved ${relative(options.cwd, path)}. Replay it offline: playRealtime(game, report) from boardsmith/realtime plays its steps, and firstDifference compares the result with each page's state.`),
    );
  };
  const relay = createRealtimeRelay({ match, reveal: () => randomInt(REVEAL_LIMIT), desynced: saveDesync });
  let clock: { readonly timer: NodeJS.Timeout; readonly ms: number } | null = null;
  // The clock runs only while a page plays and nobody has paused, so a page that opens later does not replay hours of idle steps.
  const keepTime = () => {
    const ms = relay.stepMs;
    if (clock?.ms === ms) return;
    if (clock !== null) clearInterval(clock.timer);
    clock = ms === null ? null : { ms, timer: setInterval(() => reported(() => relay.tick()), ms) };
  };
  const timed = (run: () => void) => {
    reported(run);
    keepTime();
  };

  const relaySocket = claimWebSocketPath(REALTIME_RELAY_PATH, (socket) => {
    const page = relay.join((message) => socket.send(JSON.stringify(message)));
    socket.on('message', (data) => timed(() => page.receive(String(data))));
    socket.on('close', () => timed(() => page.leave()));
  });

  const pages: readonly HeldResource[] = [
    {
      name: 'the relay clock',
      close: () => {
        if (clock !== null) clearInterval(clock.timer);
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
          optimizeDeps: { exclude: ['boardsmith', 'boardsmith/realtime', 'boardsmith/ui', 'boardsmith/client'] },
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
  });
  console.log(styleText('dim', `  Real-time game: ${options.displayName}, ${options.seats} seat(s), seed ${match.seed}.`));
  console.log(styleText('dim', `  A local relay plays ${STEPS_PER_SECOND} steps a second while a page is open. Each new page takes the lowest free seat; a page past the last seat watches.`));
  console.log(styleText('dim', '  Pages send a checksum of their state every step. If they disagree, the host says where, saves the input log and each page\'s state in .boardsmith/desyncs/, and puts the pages back in step.'));
  console.log(styleText('dim', '  A page that loses the relay reconnects and keeps its seat and state. Restarting this host reloads open pages, which start a new match.'));
  if (options.openBrowser) await open(served.localUrl);
  console.log(styleText('green', '\n  Ready! Press Ctrl+C to stop.\n'));
}
