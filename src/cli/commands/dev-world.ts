import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { styleText } from 'node:util';
import open from 'open';
import type { Plugin as VitePlugin, ViteDevServer } from 'vite';

import { worldBudgets } from '../../world/index.js';
import type { WorldMigrationOutcome } from '../../world/host/index.js';
import { createRulesReloadQueue, type RulesReloadQueue } from '../dev-host/rules-reload-queue.js';
import { startRulesWorker, type RulesWorker } from '../dev-host/rules-worker.js';
import { createWorldConnections } from '../dev-host/world-connections.js';
import type { OpenedWorld, WorldCalls, WorldEvent, WorldFacts } from '../dev-host/world-rules-worker.js';
import { takeWorldLock, worldStorePath, type WorldCommitted, type WorldLock } from '../dev-host/world-store.js';
import { announceHost, teardownInOrder, type HeldResource, type HostHoldings } from '../dev-host/shutdown.js';
import type { WorldDevConfig } from '../dev-host/world-config-types.js';
import { ensureWorldEntry, WORLD_ENTRY_HTML } from '../lib/world-entry.js';
import { buildRuntimeBundle, cliSourceFile } from './game-runtime.js';
import { toPosix } from '../lib/posix-path.js';
import {
  claimWebSocketPath,
  answerAlive,
  devNotFoundMiddleware,
  fromOurOwnPage,
  reloadOnRulesEdit,
  requestPath,
  resolveDevHostDir,
  serveDevDocuments,
  serveVite,
} from './dev-server.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

// One path segment: the bundle's art is referenced relatively, so a nested path resolves every asset a directory too deep (issue 134).
export const WORLD_IFRAME_PATH = '/__boardsmith-world';

export const WORLD_WS_PATH = '/__boardsmith/world';

export const WORLD_READ_PATH = '/__boardsmith/world/read';

export function worldDevBanner(args: {
  worldName: string;
  seatCount: number;
  launched: boolean;
  storePath: string;
}): string[] {
  return [
    `Persistent world: ${args.worldName}, ${args.seatCount} seats.`,
    args.launched
      ? `  Reopening the world already in ${args.storePath}. Genesis has already run.`
      : `  This world has never been played. Genesis runs into ${args.storePath} at startup.`,
    `  Serving your ${WORLD_ENTRY_HTML}.`,
    '  The dev bar switches seats, fires due events without waiting for them, and wakes the',
    '  world from parked so the rehydration path is exercised rather than assumed.',
    '  `boardsmith dev --reset` deletes this world and runs genesis again.',
  ];
}

function boardsmithWorldDevPlugin(args: {
  devHostDir: string;
  uiPath: string;
  surfacePath: string;
  config: WorldDevConfig;
  read: () => Promise<WorldCommitted>;
}): VitePlugin {
  const VIRTUAL_CONFIG = 'virtual:boardsmith-world-dev-config';
  const RESOLVED_CONFIG = '\0' + VIRTUAL_CONFIG;
  const hostHtmlPath = join(args.devHostDir, 'world-host.html');
  const hostMainPath = join(args.devHostDir, 'world-host-main.ts');

  return {
    name: 'boardsmith-world-dev-host',
    enforce: 'pre',
    config() {
      return { appType: 'custom' as const };
    },
    resolveId(source) {
      return source === VIRTUAL_CONFIG ? RESOLVED_CONFIG : null;
    },
    load(id) {
      return id === RESOLVED_CONFIG
        ? `export const worldDevConfig = ${JSON.stringify(args.config)};`
        : null;
    },
    configureServer(server) {
      answerAlive(server);
      serveDevDocuments(server, (url) => {
        const isHostPage = url === '/' || url === '/index.html';
        if (!isHostPage) {
          if (url !== WORLD_IFRAME_PATH) return null;
          return readFileSync(args.surfacePath, 'utf-8');
        }
        return readFileSync(hostHtmlPath, 'utf-8').replace(
          '__HOST_MAIN_SRC__',
          `/@fs/${toPosix(hostMainPath)}`,
        );
      });

      const notFound = devNotFoundMiddleware(
        server,
        () =>
          `This is a persistent-world run. The world's own surface is ${WORLD_IFRAME_PATH}; ` +
          `game assets live in the project's public/ directory and are served from the site ` +
          `root, so public/cards/x.png is /cards/x.png.\n`,
      );
      // After Vite's own middlewares, so its DNS-rebinding host check runs first.
      return () => {
        answerWorldRead(server, args.read);
        notFound();
      };
    },
  };
}

export function answerWorldRead(server: ViteDevServer, read: () => Promise<WorldCommitted>): void {
  server.middlewares.use(async (req, res, next) => {
    if (requestPath(req) !== WORLD_READ_PATH) return next();
    const answer = (status: number, type: string, body: string) => {
      res.statusCode = status;
      res.setHeader('Content-Type', type);
      res.end(body);
    };
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return answer(405, 'text/plain; charset=utf-8',
        `boardsmith dev: ${WORLD_READ_PATH} only answers GET. It reads the world and never changes it; ` +
          'change the world through its actions.\n');
    }
    if (!fromOurOwnPage(req)) {
      return answer(403, 'text/plain; charset=utf-8',
        `boardsmith dev: ${WORLD_READ_PATH} only answers pages served by this boardsmith dev, ` +
          'and scripts that send no Origin header.\n');
    }
    try {
      answer(200, 'application/json', JSON.stringify(await read()));
    } catch (error) {
      answer(503, 'text/plain; charset=utf-8',
        `boardsmith dev could not read the world: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  });
}

// Host and rules come from one bundle: a host on the CLI's own engine walked the world through a proxy, 15-30s a command (#283).
export interface WorldRuntime {
  readonly gameDefinition: WorldFacts;
  readonly worker: RulesWorker;
}

export function bundleWorldRules(rulesPath: string, tempDir: string): Promise<string> {
  const worker = JSON.stringify(toPosix(cliSourceFile('dev-host/world-rules-worker.ts')));
  return buildRuntimeBundle({
    rulesPath,
    tempDir,
    name: 'world-runtime',
    context: 'standalone',
    exports: [`import { serveWorld } from ${worker};`, 'serveWorld(gameDefinition);'],
  });
}

export async function startWorldRuntime(bundlePath: string): Promise<WorldRuntime> {
  const { worker, ready } = await startRulesWorker(bundlePath, undefined);
  return { gameDefinition: ready as WorldFacts, worker };
}

export async function loadWorldRuntime(rulesPath: string, tempDir: string): Promise<WorldRuntime> {
  return startWorldRuntime(await bundleWorldRules(rulesPath, tempDir));
}

interface WorldDevServerOptions {
  readonly cwd: string;
  readonly uiPath: string;
  readonly rulesDir: string;
  readonly runtime: WorldRuntime;
  readonly displayName: string;
  readonly port: number;
  readonly host: string;
  readonly holdings: HostHoldings;
  readonly openBrowser: boolean;
  readonly watch: boolean;
  readonly reloadRules: () => Promise<WorldRuntime>;
}

interface WorldRun {
  readonly connections: ReturnType<typeof createWorldConnections>;
  readonly queue: RulesReloadQueue;
  readonly seatCount: number;
  readonly storePath: string;
  readonly launchedBefore: boolean;
  read(): Promise<WorldCommitted>;
  close(): Promise<void>;
}

function closesWorld(run: WorldRun): HeldResource {
  return { name: 'the world', close: () => run.close() };
}

export async function openWorldRun(
  options: Pick<WorldDevServerOptions, 'cwd' | 'displayName' | 'runtime' | 'reloadRules' | 'port'>,
): Promise<WorldRun> {
  const budgets = worldBudgets();
  // Held in this process for the whole run (#1040), so neither a reload nor a worker that stops on its own lets another run in.
  const lock = takeWorldLock(worldStorePath(options.cwd), { port: options.port });
  try {
    return await openWorld(options, budgets, lock);
  } catch (error) {
    lock.release();
    throw error;
  }
}

async function openWorld(
  options: Parameters<typeof openWorldRun>[0],
  budgets: ReturnType<typeof worldBudgets>,
  lock: WorldLock,
): Promise<WorldRun> {
  const storePath = worldStorePath(options.cwd);

  // The queue loads new rules first, so a broken edit leaves the world on the old ones; a world made of two rule versions must never happen (#201).
  const queue = createRulesReloadQueue<WorldRuntime>({
    what: 'world',
    load: options.reloadRules,
    adopt: adoptRules,
    tell: (notice) => {
      if (closed !== null) return;
      if (notice.state === 'reloaded') {
        connections.forgetAll({ type: 'world_reload' });
        console.log(styleText('green', '  Reloaded. The world is durable and running the new rules.\n'));
        return;
      }
      connections.broadcast({ type: 'world_rules_reload', ...notice });
    },
  });

  let running: WorldRuntime = options.runtime;
  let pages: readonly string[] = [];
  const call = <T extends keyof WorldCalls, R = void>(rules: WorldRuntime, type: T, payload: WorldCalls[T]) =>
    rules.worker.call<R>(type, payload);

  const connections = createWorldConnections(
    () => ({
      handleMessage: (clientId, message) => call(running, 'message', { clientId, message }),
      disconnect: (clientId) => call(running, 'disconnect', { clientId }),
    }),
    queue,
    (openPages) => {
      pages = openPages;
      if (running.worker.alive) call(running, 'pages', openPages).catch(reportWorldFailure);
    },
  );

  async function openIn(rules: WorldRuntime): Promise<OpenedWorld> {
    rules.worker.listen((event) => {
      const told = event as WorldEvent;
      if ('send' in told) {
        connections.sendFrame(told.send.clientId, told.send.frame, told.send.requestId);
        return;
      }
      queue.hold(() => (rules.worker.alive ? call(rules, 'runHeld', told.hold) : undefined));
    });
    const opened = await call<'open', OpenedWorld>(rules, 'open', {
      storePath,
      port: options.port,
      worldName: options.displayName,
      budgets,
      pages,
    });
    await call(rules, 'pages', pages);
    reportMigration(opened);
    return opened;
  }

  const first = await openIn(running);
  let closed: Promise<void> | null = null;
  let adopting: Promise<void> = Promise.resolve();

  // A reload that lands once the world is closing must not open it again: that world would run unlocked and hold its files open.
  function adoptRules(rules: WorldRuntime): Promise<void> {
    if (closed !== null) return rules.worker.close();
    const swap = reloadWorld(rules);
    adopting = swap.catch(() => {});
    return swap;
  }

  async function reloadWorld(rules: WorldRuntime): Promise<void> {
    let seated: Array<[string, number]> = [];
    try {
      if (running.worker.alive) {
        seated = await call<'attachments', Array<[string, number]>>(running, 'attachments', undefined);
        await call(running, 'close', undefined);
      }
    } catch (error) {
      await rules.worker.close();
      throw error;
    }
    let refusal: Error | null = null;
    try {
      await openIn(rules);
    } catch (error) {
      await rules.worker.close();
      const reason = error instanceof Error ? error.message : String(error);
      if (!running.worker.alive) {
        throw new Error(
          `Those rules cannot run this world, and the rules it had stopped running, so no world is open. ` +
            `Nothing was changed on disk. Save a rules file to open it again: ${reason}`,
        );
      }
      refusal = new Error(
        'Those rules cannot run this world, so it is still running the ones it had, and nothing ' +
          `was changed on disk: ${reason}`,
      );
      await openIn(running);
    }
    if (refusal === null) {
      const replaced = running;
      running = rules;
      await replaced.worker.close();
    }
    for (const [clientId, seat] of seated) {
      await call(running, 'message', { clientId, message: { type: 'attach', seat } });
    }
    if (refusal !== null) throw refusal;
  }

  return {
    connections,
    queue,
    seatCount: first.seatCount,
    storePath: first.storePath,
    launchedBefore: first.launchedBefore,
    read: async () => {
      let committed: WorldCommitted | undefined;
      await queue.admit({ run: async () => void (committed = await call<'read', WorldCommitted>(running, 'read', undefined)) });
      return committed!;
    },
    close: () =>
      (closed ??= (async () => {
        await adopting;
        try {
          if (running.worker.alive) await call(running, 'close', undefined);
        } finally {
          try {
            await running.worker.close();
          } finally {
            lock.release();
          }
        }
      })()),
  };
}

function reportWorldFailure(error: unknown): void {
  console.error(styleText('red', `[boardsmith dev] ${error instanceof Error ? error.message : String(error)}`));
}

interface WorldDevServer {
  readonly hostUrl: string;
  stop(): Promise<void>;
}

export async function startWorldDevServer(
  options: WorldDevServerOptions,
): Promise<WorldDevServer> {
  const devHostDir = resolveDevHostDir(__dirname, 'world-host.html');
  const boardsmithRoot = resolve(devHostDir, '..', '..', '..');
  const { created } = await ensureWorldEntry(options.cwd, options.displayName);
  const surfacePath = join(options.uiPath, WORLD_ENTRY_HTML);

  const run = await options.holdings.acquire(
    () => openWorldRun(options),
    (opened) => [closesWorld(opened)],
  );

  const config: WorldDevConfig = {
    displayName: options.displayName,
    seatCount: run.seatCount,
    worldUrl: WORLD_IFRAME_PATH,
    storePath: run.storePath,
  };

  for (const line of worldDevBanner({
    worldName: options.displayName,
    seatCount: run.seatCount,
    launched: run.launchedBefore,
    storePath: run.storePath,
  })) {
    console.log(styleText('dim', `  ${line}`));
  }
  for (const file of created) {
    console.log(styleText('dim', `  Wrote ${file} -- a world project needs an entry, and this one had none.`));
  }

  const worldSocket = claimWebSocketPath(WORLD_WS_PATH, run.connections.accept);

  const plugins: VitePlugin[] = [
    boardsmithWorldDevPlugin({
      devHostDir,
      uiPath: options.uiPath,
      surfacePath,
      config,
      read: () => run.read(),
    }),
  ];

  // Pages are forgotten before their sockets end, so a socket closing is not read as a departure (#1304).
  const pages: readonly HeldResource[] = [
    { name: 'the browser connections', close: () => run.connections.forgetAll() },
    { name: "the world's socket", close: () => worldSocket.close() },
  ];

  // The port can be taken between devCommand's check and this listen, so a refusal here closes the world too (#345).
  const served = await options.holdings.acquire(
    () =>
      serveVite({
        config: {
          root: options.uiPath,
          server: { fs: { allow: [options.uiPath, options.cwd, boardsmithRoot] } },
          plugins,
          optimizeDeps: { exclude: ['boardsmith', 'boardsmith/ui', 'boardsmith/client', 'boardsmith/session'] },
        },
        port: options.port,
        host: options.host,
        watch: options.watch,
        sockets: [worldSocket],
        release: () => teardownInOrder([...pages, closesWorld(run)]).run(),
      }),
    (opened) => [...pages, ...opened.resources],
  );
  const { vite } = served;

  reloadOnRulesEdit({ vite, rulesDir: options.rulesDir, cwd: options.cwd, queue: run.queue });

  const hostUrl = served.localUrl;
  announceHost({
    hostUrl,
    what: 'World host',
    join: 'others can join this world',
    networkUrls: served.networkUrls,
  });
  if (options.openBrowser) await open(hostUrl);
  console.log(styleText('green', '\n  Ready! Press Ctrl+C to stop.\n'));

  return { hostUrl, stop: () => options.holdings.run() };
}

function reportMigration(started: { migrated?: WorldMigrationOutcome }): void {
  if (started.migrated === undefined) return;
  const { from, to, partitions, created, events } = started.migrated;
  console.log(
    styleText('green',
      `  Migrated this world from state version ${from} to ${to}: ` +
        `${partitions} partition(s), ${created} new partition root(s) and ` +
        `${events} queued event(s), in one durable step.`,
    ),
  );
}
