import { describe, it, expect, afterEach } from 'vitest';
import { createConnection } from 'node:net';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { type InlineConfig, type Plugin as VitePlugin, type ViteDevServer } from 'vite';
import { WebSocket as WsClient } from 'ws';

import { claimWebSocketPath, serveVite } from './dev-server.js';
import { freePort } from '../lib/free-port.js';
import { teardownInOrder } from '../dev-host/shutdown.js';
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
    projectDir: dir,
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
      projectDir: dir,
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

describe("a served Vite leaves the folders checks write in alone (#2210)", () => {
  it('sees no file a check writes in .boardsmith/ or a checkout under .worktrees/, such as the type check\'s temporary tsconfig.json, which Vite would reload the page for', async () => {
    dir = tempTree('bs-dev-check-folders-');
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>t</title>');
    mkdirSync(join(dir, '.boardsmith', 'dev-tmp-a'), { recursive: true });
    mkdirSync(join(dir, '.worktrees', 'demo'), { recursive: true });
    let watching!: Promise<void>;
    const watcherReady: VitePlugin = {
      name: 'test-watcher-ready',
      configureServer(server) {
        watching = new Promise((resolve) => server.watcher.once('ready', () => resolve()));
      },
    };
    const served = await serveVite({
      config: { root: dir, configFile: false, logLevel: 'silent', plugins: [watcherReady] },
      projectDir: dir,
      port: await freePort(),
      host: '127.0.0.1',
      watch: true,
      sockets: [],
      release: () => {},
    });
    const teardown = teardownInOrder(served.resources);
    stopServed = () => teardown.run();
    // A file written before the first scan ends is taken as already there and never reported.
    await watching;
    const skipped = (path: string): boolean => /[\\/]\.(boardsmith|worktrees)([\\/]|$)/.test(path);
    expect(Object.keys(served.vite.watcher.getWatched()).filter(skipped)).toEqual([]);
    const seen: string[] = [];
    const project = realpathSync(dir);
    const sentinel = join(project, 'other', 'tsconfig.json');
    const sentinelSeen = new Promise<void>((resolve) => {
      served.vite.watcher.on('all', (_event: string, path: string) => {
        seen.push(path);
        if (path === sentinel) resolve();
      });
    });
    for (const checked of [join(project, '.boardsmith', 'typecheck-tmp-a'), join(project, '.worktrees', 'demo', '.boardsmith', 'typecheck-tmp-a')]) {
      mkdirSync(checked, { recursive: true });
      writeFileSync(join(checked, 'tsconfig.json'), '{}');
    }
    mkdirSync(join(project, 'other'));
    writeFileSync(sentinel, '{}');
    await sentinelSeen;
    expect(seen.filter(skipped)).toEqual([]);
  }, 30000);

  it('keeps watching off when the project\'s vite.config turns it off', async () => {
    dir = tempTree('bs-dev-config-no-watch-');
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>t</title>');
    writeFileSync(join(dir, 'vite.config.mjs'), 'export default { server: { watch: null } };\n');
    const served = await serveVite({
      config: { root: dir, logLevel: 'silent' },
      projectDir: dir,
      port: await freePort(),
      host: '127.0.0.1',
      watch: true,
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
      projectDir: dir,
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
