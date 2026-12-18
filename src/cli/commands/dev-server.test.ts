import { describe, it, expect, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { createConnection } from 'node:net';
import type { Server } from 'node:http';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { createServer as createViteServer, type InlineConfig, type ViteDevServer } from 'vite';
import { WebSocket as WsClient } from 'ws';

import { answerAlive, claimWebSocketPath, reloadOnRulesEdit, serveVite } from './dev-server.js';
import { DEV_HOST_ALIVE_PATH } from '../../testing/browser-smoke-clock.js';
import { freePort } from '../lib/free-port.js';
import { teardownInOrder } from '../dev-host/shutdown.js';
import { createRulesReloadQueue } from '../dev-host/rules-reload-queue.js';
import { bundledTable } from '../dev-host/table-host.test-helper.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';

const TEST_WS_PATH = '/__boardsmith/test-ws';

let dir: string | null = null;
let vite: ViteDevServer | null = null;
let stopServed: (() => Promise<void>) | null = null;
afterEach(async () => {
  if (vite) await vite.close();
  vite = null;
  if (stopServed) await stopServed();
  stopServed = null;
  dir = null;
});

function connect(port: number, headers?: Record<string, string>): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = new WsClient(`ws://127.0.0.1:${port}${TEST_WS_PATH}`, { headers });
    const timer = setTimeout(() => {
      socket.terminate();
      reject(new Error('the claimed socket path never answered the upgrade'));
    }, 5000);
    socket.on('message', (raw) => {
      clearTimeout(timer);
      socket.close();
      resolve(raw.toString());
    });
    socket.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

async function serveEmpty(
  onConnection: Parameters<typeof claimWebSocketPath>[1],
  config: Pick<InlineConfig, 'server' | 'preview' | 'plugins'> = {},
) {
  dir = tempTree('bs-dev-server-');
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>t</title>');
  const claimed = claimWebSocketPath(TEST_WS_PATH, onConnection);
  const port = await freePort();
  const served = await serveVite({
    config: { root: dir, configFile: false, logLevel: 'silent', ...config },
    port,
    host: '127.0.0.1',
    watch: true,
    sockets: [claimed],
    release: () => claimed.close(),
  });
  const teardown = teardownInOrder([{ name: 'the socket', close: () => claimed.close() }, ...served.resources]);
  stopServed = () => teardown.run();
  return { served, port };
}

describe('a dev host socket survives what Vite does on restart (#214)', () => {
  it('answers the claimed path before and after a config restart', async () => {
    let greeted = 0;
    const { served, port } = await serveEmpty((socket) => {
      greeted += 1;
      socket.send(`hello ${greeted}`);
    });

    expect(await connect(port)).toBe('hello 1');

    await served.vite.restart();

    expect(await connect(port)).toBe('hello 2');
  }, 30000);

  it('leaves every other upgrade to Vite, restart or not', async () => {
    const { served, port } = await serveEmpty((socket) => socket.send('ours'));
    await served.vite.restart();

    // Vite's own HMR socket, which a { server } attachment would have stolen.
    const hmr = await new Promise<boolean>((resolve) => {
      const socket = new WsClient(`ws://127.0.0.1:${port}/`, 'vite-hmr');
      const timer = setTimeout(() => {
        socket.terminate();
        resolve(false);
      }, 5000);
      socket.on('open', () => {
        clearTimeout(timer);
        socket.close();
        resolve(true);
      });
      socket.on('error', () => {
        clearTimeout(timer);
        resolve(false);
      });
    });
    expect(hmr).toBe(true);
  }, 30000);
});

describe('a dev host socket answers only pages it served (#719)', () => {
  it('refuses an upgrade from another site\'s page', async () => {
    const { port } = await serveEmpty((socket) => socket.send('ours'));
    await expect(connect(port, { Origin: 'http://evil.example' })).rejects.toThrow(/socket hang up/);
  }, 30000);

  it('refuses a page whose origin is opaque', async () => {
    const { port } = await serveEmpty((socket) => socket.send('ours'));
    await expect(connect(port, { Origin: 'null' })).rejects.toThrow(/socket hang up/);
  }, 30000);

  it('refuses a host name Vite would refuse, which is what a DNS-rebound page connects as', async () => {
    const { port } = await serveEmpty((socket) => socket.send('ours'));
    const rebound = `rebind.evil:${port}`;
    await expect(connect(port, { Host: rebound, Origin: `http://${rebound}` })).rejects.toThrow(/socket hang up/);
  }, 30000);

  it('accepts a host name the project lists in server.allowedHosts', async () => {
    const { port } = await serveEmpty((socket) => socket.send('ours'), { server: { allowedHosts: ['.table.example'] } });
    const named = `den.table.example:${port}`;
    expect(await connect(port, { Host: named, Origin: `http://${named}` })).toBe('ours');
  }, 30000);

  it.each<[string, Pick<InlineConfig, 'server' | 'preview' | 'plugins'>]>([
    ['server.host', { server: { host: 'den.table.example' } }],
    ['server.origin', { server: { origin: 'http://den.table.example:9999' } }],
    ['preview.host', { preview: { host: 'den.table.example' } }],
    // serveVite replaces the inline server.hmr, so a game's hmr.host arrives merged from its own config.
    ['server.hmr.host', { plugins: [{ name: 'game-config', config: () => ({ server: { hmr: { host: 'den.table.example' } } }) }] }],
  ])('accepts the host name the project names in %s', async (_option, config) => {
    const { port } = await serveEmpty((socket) => socket.send('ours'), config);
    const named = `den.table.example:${port}`;
    expect(await connect(port, { Host: named, Origin: `http://${named}` })).toBe('ours');
  }, 30000);

  it('still refuses a host the project names nowhere, beside one it does name (#941)', async () => {
    const { port } = await serveEmpty((socket) => socket.send('ours'), { server: { host: 'den.table.example' } });
    const other = `sub.den.table.example:${port}`;
    await expect(connect(port, { Host: other, Origin: `http://${other}` })).rejects.toThrow(/socket hang up/);
  }, 30000);

  it('accepts a page whose origin is the host it connected to, as a --lan browser\'s is', async () => {
    const { port } = await serveEmpty((socket) => socket.send('ours'));
    expect(await connect(port, { Origin: `http://127.0.0.1:${port}` })).toBe('ours');
  }, 30000);
});

describe('a served Vite leaves the process alone (#382)', () => {
  it('registers no SIGTERM handler and no stdin end handler, restart or not', async () => {
    const sigterm = process.listenerCount('SIGTERM');
    const stdinEnd = process.stdin.listenerCount('end');
    const { served } = await serveEmpty(() => {});
    await served.vite.restart();
    expect(process.listenerCount('SIGTERM')).toBe(sigterm);
    expect(process.stdin.listenerCount('end')).toBe(stdinEnd);
  }, 30000);
});

describe('a served Vite that is told not to watch watches nothing (#1594)', () => {
  it('turns its file watcher off, even under a project vite.config, whose merge drops an inline `watch: null`', async () => {
    dir = tempTree('bs-dev-no-watch-');
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>t</title>');
    writeFileSync(join(dir, 'vite.config.mjs'), 'export default {};\n');
    const served = await serveVite({
      config: { root: dir, logLevel: 'silent' },
      port: await freePort(),
      host: '127.0.0.1',
      watch: false,
      sockets: [],
      release: () => {},
    });
    const teardown = teardownInOrder(served.resources);
    stopServed = () => teardown.run();
    expect(served.vite.config.server.watch).toBeNull();
  }, 30000);
});

describe('a dev host stops with a page still connected (#979)', () => {
  it('closes the page\'s socket and the HMR socket, and the HTTP server finishes closing', async () => {
    const { port } = await serveEmpty(() => {});
    const open = (url: string, protocol?: string): Promise<WsClient> =>
      new Promise((resolve, reject) => {
        const socket = new WsClient(url, protocol);
        socket.once('open', () => resolve(socket));
        socket.once('error', reject);
      });
    const page = await open(`ws://127.0.0.1:${port}${TEST_WS_PATH}`);
    const hmr = await open(`ws://127.0.0.1:${port}/`, 'vite-hmr');
    const closed = (socket: WsClient): Promise<void> => new Promise((resolve) => socket.once('close', () => resolve()));
    const pageClosed = closed(page);
    const hmrClosed = closed(hmr);
    const stop = stopServed!;
    stopServed = null;
    await expect(stop()).resolves.toBeUndefined();
    await pageClosed;
    await hmrClosed;
  }, 30000);
});

describe('a dev host stops with an upgraded socket no listener took (#1304)', () => {
  it('ends that socket too, and the HTTP server finishes closing', async () => {
    dir = tempTree('bs-dev-unclaimed-upgrade-');
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>t</title>');
    let upgradeSeen!: () => void;
    const upgraded = new Promise<void>((resolve) => { upgradeSeen = resolve; });
    const port = await freePort();
    const served = await serveVite({
      config: { root: dir, configFile: false, logLevel: 'silent' },
      port,
      host: '127.0.0.1',
      watch: true,
      sockets: [{ attach: (httpServer) => httpServer.on('upgrade', () => upgradeSeen()), close: () => {} }],
      release: () => {},
    });
    const teardown = teardownInOrder(served.resources);
    stopServed = () => teardown.run();
    const raw = createConnection({ port, host: '127.0.0.1' });
    await new Promise<void>((resolve) => raw.once('connect', () => resolve()));
    raw.write('GET /nobody-claims-this HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n');
    const ended = new Promise<void>((resolve) => raw.once('close', () => resolve()));
    raw.on('error', () => {});
    await upgraded;
    const stop = stopServed!;
    stopServed = null;
    await expect(stop()).resolves.toBeUndefined();
    await ended;
  }, 30000);
});

async function servedAlive(): Promise<number> {
  dir = tempTree('bs-dev-alive-');
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>t</title>');
  const port = await freePort();
  const served = await serveVite({
    config: {
      root: dir,
      configFile: false,
      logLevel: 'silent',
      plugins: [{ name: 'alive', configureServer: (server) => answerAlive(server) }],
    },
    port,
    host: '127.0.0.1',
    watch: true,
    sockets: [],
    release: () => {},
  });
  const teardown = teardownInOrder(served.resources);
  stopServed = () => teardown.run();
  return port;
}

// Rules that keep their worker busy while loading, as a loaded machine does (#885).
const RULES_BUSY_LOADING = [
  "import { Game, Player } from 'boardsmith';",
  'const until = Date.now() + 1_000;',
  'while (Date.now() < until) { /* busy */ }',
  'class Idle extends Game<Idle, Player> {}',
  "export const gameDefinition = { gameClass: Idle, gameType: 'alive-busy', minPlayers: 1, maxPlayers: 1 };",
].join('\n');

describe('the dev host says it is answering (#609)', () => {
  it(`answers ${DEV_HOST_ALIVE_PATH} with nothing, and leaves every other path to the rest of the dev host`, async () => {
    const port = await servedAlive();

    const alive = await fetch(`http://127.0.0.1:${port}${DEV_HOST_ALIVE_PATH}`);
    const page = await fetch(`http://127.0.0.1:${port}/`);

    expect(alive.status).toBe(204);
    expect(await alive.text()).toBe('');
    expect(page.status).toBe(200);
  }, 30000);

  it('answers only once rules busy in their worker have answered, since the rules run in it (#885)', async () => {
    const start = await bundledTable('bs-dev-alive-busy-', RULES_BUSY_LOADING);
    const port = await servedAlive();
    const order: string[] = [];

    const loading = start().then((runtime) => {
      order.push('rules loaded');
      return runtime;
    });
    const alive = fetch(`http://127.0.0.1:${port}${DEV_HOST_ALIVE_PATH}`).then((answer) => {
      order.push('alive answered');
      return answer;
    });
    const [runtime, answer] = await Promise.all([loading, alive]);
    await runtime.close();

    expect(answer.status).toBe(204);
    expect(order).toEqual(['rules loaded', 'alive answered']);
  }, 60_000);
});

describe('a rules edit reloads the rules on the server (#201, #343)', () => {
  async function watchedProject() {
    dir = tempTree('bs-dev-rules-watch-');
    const rulesDir = join(dir, 'src', 'rules');
    mkdirSync(rulesDir, { recursive: true });
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>t</title>');
    writeFileSync(join(rulesDir, 'index.ts'), 'export const version = 1;');
    vite = await createViteServer({
      root: dir,
      configFile: false,
      logLevel: 'silent',
      // Polled: native file events can start late on a loaded machine and drop the one write a test makes.
      server: { port: 0, host: '127.0.0.1', open: false, watch: { usePolling: true, interval: 50 } },
    });
    await vite.listen();
    return { root: dir, rulesDir, server: vite };
  }

  // Touch until the watcher reports one: a write before its first stat is never reported (#625).
  function polled(server: ViteDevServer, file: string): Promise<void> {
    const past = new Date(2000, 0, 1);
    return new Promise((resolve) => {
      const touch = setInterval(() => utimesSync(file, new Date(), past), 50);
      const heard = (_event: string, path: string) => {
        if (path !== file) return;
        clearInterval(touch);
        server.watcher.off('raw', heard);
        resolve();
      };
      server.watcher.on('raw', heard);
    });
  }

  function watch(
    server: ViteDevServer,
    rulesDir: string,
    root: string,
    reload: Omit<Parameters<typeof createRulesReloadQueue<number>>[0], 'tell'>,
  ): void {
    reloadOnRulesEdit({ vite: server, rulesDir, cwd: root, queue: createRulesReloadQueue({ ...reload, tell: () => {} }) });
  }

  function nextCall<T>() {
    let settle: (value: T) => void = () => {};
    const called = new Promise<T>((resolve) => (settle = resolve));
    return { called, fn: (value: T) => settle(value) };
  }

  it('loads the edited rules and hands them to the host', async () => {
    const { root, rulesDir, server } = await watchedProject();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const adopted = nextCall<number>();
    let loads = 0;
    watch(server, rulesDir, root, {
      what: 'table',
      load: async () => ++loads,
      adopt: async (rules) => adopted.fn(rules),
    });

    await polled(server, join(rulesDir, 'index.ts'));
    writeFileSync(join(rulesDir, 'index.ts'), 'export const version = 2;');

    expect(await adopted.called).toBe(1);
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining(join('src', 'rules', 'index.ts')));
    vi.restoreAllMocks();
  }, 30000);

  it('keeps the rules it had when the edited ones do not load, and says why', async () => {
    const { root, rulesDir, server } = await watchedProject();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const printed = nextCall<string>();
    vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => printed.fn(parts.join(' ')));
    const adopt = vi.fn(async () => {});
    watch(server, rulesDir, root, {
      what: 'table',
      load: async () => {
        throw new Error('Expected ";" but found "}"');
      },
      adopt,
    });

    await polled(server, join(rulesDir, 'index.ts'));
    writeFileSync(join(rulesDir, 'index.ts'), 'export const version = ;');

    const said = await printed.called;
    expect(said).toContain('this table is still running the ones it had');
    expect(said).toContain('Expected ";" but found "}"');
    expect(adopt).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  }, 30000);

  it('reloads one save at a time, in order, so a save-all never overlaps itself', async () => {
    const { root, rulesDir, server } = await watchedProject();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    writeFileSync(join(rulesDir, 'other.ts'), 'export const other = 1;');
    const events: string[] = [];
    const first = nextCall<void>();
    const second = nextCall<void>();
    const otherQueued = nextCall<void>();
    let release: () => void = () => {};
    const firstHeld = new Promise<void>((resolve) => (release = resolve));
    let loads = 0;
    const queue = createRulesReloadQueue({
      what: 'table',
      tell: () => {},
      load: async () => {
        events.push(`load ${++loads}`);
        return loads;
      },
      adopt: async (rules) => {
        events.push(`start ${rules}`);
        if (rules === 1) {
          first.fn();
          await firstHeld;
        }
        events.push(`end ${rules}`);
        if (rules === 2) second.fn();
      },
    });
    const other = join('src', 'rules', 'other.ts');
    reloadOnRulesEdit({
      vite: server,
      rulesDir,
      cwd: root,
      queue: {
        saved: (file) => {
          const reloaded = queue.saved(file);
          if (file === other) otherQueued.fn();
          return reloaded;
        },
      },
    });

    await polled(server, join(rulesDir, 'index.ts'));
    await polled(server, join(rulesDir, 'other.ts'));
    writeFileSync(join(rulesDir, 'index.ts'), 'export const version = 2;');
    await first.called;
    writeFileSync(join(rulesDir, 'other.ts'), 'export const other = 2;');
    await otherQueued.called;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(loads).toBe(1);
    expect(events).toEqual(['load 1', 'start 1']);
    release();

    await second.called;
    expect(events).toEqual(['load 1', 'start 1', 'end 1', 'load 2', 'start 2', 'end 2']);
    vi.restoreAllMocks();
  }, 30000);
});

describe('only a change inside the rules folder reloads the rules (#1053)', () => {
  function savedFor(rulesDir: string, changes: string[]): string[] {
    const watcher = Object.assign(new EventEmitter(), { add: () => watcher });
    const saved: string[] = [];
    reloadOnRulesEdit({
      vite: { watcher } as unknown as Pick<ViteDevServer, 'watcher'>,
      rulesDir,
      cwd: '/game',
      queue: { saved: async (file) => void saved.push(file) },
    });
    for (const change of changes) watcher.emit('change', change);
    return saved;
  }

  it('ignores a sibling folder whose name starts with the rules folder\'s', () => {
    expect(savedFor('/game/src/rules', ['/game/src/rules-old/index.ts', '/game/src/rules/index.ts'])).toEqual([
      join('src', 'rules', 'index.ts'),
    ]);
  });
});
