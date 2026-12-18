import { randomInt } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { styleText } from 'node:util';
import open from 'open';
import type { Plugin as VitePlugin } from 'vite';

import { REVEAL_LIMIT, type RealtimeGame } from '../../realtime/index.js';
import { REALTIME_HOST_PARAM, REALTIME_RELAY_PATH, STEPS_PER_SECOND, type InputValue, type MatchIdentity } from '../../realtime/protocol.js';
import { createRealtimeDevMatches } from '../dev-host/realtime-dev-matches.js';
import { createRealtimeRelay, describeDesync, type DesyncReport } from '../dev-host/realtime-relay.js';
import { createRealtimeLobby } from '../dev-host/realtime-lobby.js';
import { announceHost, type HeldResource, type HostHoldings } from '../dev-host/shutdown.js';
import { TABLE_UI_ENTRY } from '../lib/game-project.js';
import { answerAlive, claimWebSocketPath, devNotFoundMiddleware, resolveDevHostDir, serveDevDocuments, serveVite } from './dev-server.js';
import { toPosix } from './game-runtime.js';

function realtimeDevPlugin(entryPath: string, devHostDir: string, hostConfig: { readonly game: string; readonly lobby: boolean }): VitePlugin {
  const configId = 'virtual:boardsmith-realtime-host-config';
  const resolvedConfig = `\0${configId}`;
  return {
    name: 'boardsmith-realtime-dev-host',
    enforce: 'pre',
    config: () => ({ appType: 'custom' as const }),
    resolveId(id) {
      return id === configId ? resolvedConfig : null;
    },
    load(id) {
      return id === resolvedConfig ? `export const config = ${JSON.stringify(hostConfig)};` : null;
    },
    configureServer(server) {
      answerAlive(server);
      const main = `/@fs/${toPosix(join(devHostDir, 'realtime-host-main.ts'))}`;
      serveDevDocuments(server, (url, query) => {
        // The dev host, with its bar, frames the game page; /index.html serves that page on its own.
        if (url === '/' && !query.has(REALTIME_HOST_PARAM)) {
          return readFileSync(join(devHostDir, 'host.html'), 'utf-8').replace('__HOST_MAIN_SRC__', main);
        }
        return url === '/' || url === '/index.html' ? readFileSync(entryPath, 'utf-8') : null;
      });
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
  readonly game: RealtimeGame<unknown, InputValue>;
  readonly seats: number;
  readonly lobbyMaxSeats?: number;
  readonly bots: readonly number[];
  // A lobby fills the seats no player checked in for with bots only for a game that defines botInput.
  readonly supportsBots: boolean;
  readonly port: number;
  readonly host: string;
  readonly holdings: HostHoldings;
  readonly openBrowser: boolean;
  readonly watch: boolean;
}): Promise<void> {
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
  const startRelay = (match: MatchIdentity, bots: readonly number[]) => {
    const scenario = match.scenario === undefined ? '' : `, from scenario "${match.scenario}"`;
    console.log(styleText('dim', `  Real-time game: ${options.displayName}, ${match.seats} seat(s)${scenario}, seed ${match.seed}.`));
    if (bots.length > 0) console.log(styleText('dim', `  Bots play seat${bots.length === 1 ? '' : 's'} ${bots.join(', ')}.`));
    const relay = createRealtimeRelay({ match, supportsBots: options.supportsBots, reveal: () => randomInt(REVEAL_LIMIT), desynced: saveDesync });
    relay.setBots(bots);
    return relay;
  };
  const matches = createRealtimeDevMatches(options.game, startRelay);
  const lobby = options.lobbyMaxSeats === undefined
    ? null
    : createRealtimeLobby({ min: options.seats, max: options.lobbyMaxSeats, bots: options.bots }, options.supportsBots, matches.start);
  if (lobby === null) matches.start(options.seats, options.bots);
  let clock: { readonly timer: NodeJS.Timeout; readonly ms: number; readonly relay: unknown } | null = null;
  // The clock runs only while a page plays and nobody has paused, so a page that opens later does not replay hours of idle steps.
  // It follows the match New game starts, once a page joins it.
  const keepTime = () => {
    const relay = matches.relay;
    if (relay === null) return;
    const ms = relay.stepMs;
    if (clock?.ms === ms && clock.relay === relay) return;
    if (clock !== null) clearInterval(clock.timer);
    clock = ms === null ? null : { ms, relay, timer: setInterval(() => reported(() => relay.tick()), ms) };
  };
  const timed = (run: () => void) => {
    reported(run);
    keepTime();
  };

  const relaySocket = claimWebSocketPath(REALTIME_RELAY_PATH, (socket, query) => {
    if (query.has('dev')) return matches.watch(socket);
    const checkIn = query.get('check-in');
    if (lobby !== null && checkIn !== null) return lobby.checkIn(socket, checkIn);
    const client = query.get('play');
    const page = matches.join(client, (message) => socket.send(JSON.stringify(message)), lobby?.claimSeat(client, socket));
    if (page === null) {
      socket.send(JSON.stringify({ type: 'refused', reason: 'Open the dev lobby and wait for the host to start the match.' }));
      return socket.close();
    }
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
  const devHostDir = resolveDevHostDir(dirname(fileURLToPath(import.meta.url)), 'host-main.ts');
  const boardsmithRoot = resolve(devHostDir, '..', '..', '..');
  const served = await options.holdings.acquire(
    () =>
      serveVite({
        config: {
          root: options.uiPath,
          server: { fs: { allow: [options.uiPath, options.cwd, boardsmithRoot] } },
          plugins: [realtimeDevPlugin(join(options.uiPath, TABLE_UI_ENTRY), devHostDir, { game: options.displayName, lobby: lobby !== null })],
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
  console.log(styleText('dim', lobby === null
    ? `  A local relay plays ${STEPS_PER_SECOND} steps a second while a page is open. Each new page takes the lowest free seat; a page past the last seat watches.`
    : `  The first browser to check in can start the match.${options.supportsBots ? " The game's bots play the seats no browser checked in for." : ''} Browsers without a seat watch.`));
  console.log(styleText('dim', '  Pages send a checksum of their state every step. If they disagree, the host says where, saves the input log and each page\'s state in .boardsmith/desyncs/, and puts the pages back in step.'));
  console.log(styleText('dim', "  The bar at the top starts a new match for every browser, from Normal start or one of realtimeGame.scenarios. /index.html serves the game page alone."));
  console.log(styleText('dim', '  A page that loses the relay reconnects and keeps its seat and state. Restarting this host reloads open pages, which start a new match.'));
  if (options.openBrowser) await open(served.localUrl);
  console.log(styleText('green', '\n  Ready! Press Ctrl+C to stop.\n'));
}
