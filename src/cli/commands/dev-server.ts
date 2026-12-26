import { existsSync, realpathSync } from 'node:fs';
import { createServer as createHttpServer, type IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import { isSameOrInside } from '../lib/path-inside.js';

import type { Duplex } from 'node:stream';

import { createServer as createViteServer, type Connect, type InlineConfig, type Plugin as VitePlugin, type ResolvedConfig, type ViteDevServer } from 'vite';
import { WebSocketServer, type WebSocket } from 'ws';

import type { HeldResource } from '../dev-host/shutdown.js';
import { portRefusal } from '../dev-host/port.js';

interface HttpUpgradeServer {
  on(
    event: 'upgrade',
    listener: (req: Connect.IncomingMessage, socket: Duplex, head: Buffer) => void,
  ): unknown;
}

interface ClaimedWebSocketPath {
  attach(httpServer: HttpUpgradeServer, viteConfig: () => ResolvedConfig | undefined): void;
  close(): void;
}

// noServer and our own routing: a second WebSocketServer({ server }) fights Vite's HMR socket for upgrades and the page reload-loops.
export function claimWebSocketPath(
  path: string,
  onConnection: (socket: WebSocket, query: URLSearchParams) => void,
): ClaimedWebSocketPath {
  const wss = new WebSocketServer({ noServer: true });
  return {
    attach(httpServer, viteConfig) {
      httpServer.on('upgrade', (req, socket, head) => {
        let url: URL;
        try {
          url = new URL(req.url ?? '/', 'http://localhost');
        } catch {
          return;
        }
        if (url.pathname !== path) return;
        if (!hostAllowed(viteConfig(), req.headers.host) || !fromOurOwnPage(req)) {
          socket.destroy();
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, url.searchParams));
      });
    },
    close: () => {
      // `ws` leaves its clients open on close, and an open one keeps the HTTP server from closing (#979).
      for (const client of wss.clients) client.terminate();
      wss.close();
    },
  };
}

// Vite's DNS-rebinding guard, which its middleware applies to pages but not to upgrades we route ourselves (#719).
function hostAllowed(config: ResolvedConfig | undefined, hostHeader: string | undefined): boolean {
  const allowedHosts = config?.server.allowedHosts ?? [];
  if (allowedHosts === true) return true;
  const hostname = hostnameOf(hostHeader);
  if (hostname === undefined) return false;
  if (isIP(hostname.replace(/^\[(.*)\]$/, '$1')) !== 0) return true;
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) return true;
  if (config !== undefined && namedHosts(config).includes(hostname)) return true;
  return allowedHosts.some(
    (allowed) => allowed === hostname || (allowed.startsWith('.') && (allowed.slice(1) === hostname || hostname.endsWith(allowed))),
  );
}

function hostnameOf(hostHeader: string | undefined): string | undefined {
  if (hostHeader === undefined) return undefined;
  try {
    return new URL(`http://${hostHeader}`).hostname;
  } catch {
    return undefined;
  }
}

function namedHosts({ server, preview }: ResolvedConfig): string[] {
  const hosts = [server.host, typeof server.hmr === 'object' ? server.hmr.host : undefined, preview.host];
  if (server.origin) {
    try {
      hosts.push(new URL(server.origin).hostname);
    } catch {
      // Vite skips an origin it cannot parse too.
    }
  }
  return hosts.filter((host): host is string => typeof host === 'string' && host !== '');
}

// Any site's page may open a socket here (#719); browsers always send Origin, so a request without one is not a web page.
function fromOurOwnPage(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function requestPath(req: Connect.IncomingMessage): string {
  return (req.url ?? '/').split('?')[0]!;
}

export function serveDevDocuments(
  server: ViteDevServer,
  read: (url: string, query: URLSearchParams) => string | null,
): void {
  server.middlewares.use(async (req, res, next) => {
    const url = requestPath(req);
    let source: string | null;
    try {
      source = read(url, new URLSearchParams(req.url?.slice(url.length)));
    } catch (error) {
      next(error as Error);
      return;
    }
    if (source === null) return next();
    try {
      const html = await server.transformIndexHtml(url, source, req.originalUrl);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/html');
      res.end(html);
    } catch (error) {
      next(error as Error);
    }
  });
}

// Plain text on purpose: connect's default HTML body at a missing asset is what hid issue 134.
export function devNotFoundMiddleware(
  server: ViteDevServer,
  advice: (url: string) => string,
): () => void {
  return () => {
    server.middlewares.use((req, res) => {
      const url = requestPath(req);
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end(`boardsmith dev: nothing is served at ${url}\n\n${advice(url)}`);
    });
  };
}

export function resolveDevHostDir(fromDir: string, marker: string): string {
  const candidates = [
    join(fromDir, '..', 'dev-host'),
    join(fromDir, '..', 'src', 'cli', 'dev-host'),
    join(fromDir, 'dev-host'),
  ];
  for (const candidate of candidates) {
    if (existsSync(join(candidate, marker))) return candidate;
  }
  return candidates[0]!;
}

// Set by mutation in the config hook because merging a project's vite.config drops an inline watch: null.
function noWatchPlugin(): VitePlugin {
  return {
    name: 'boardsmith-no-watch',
    enforce: 'post',
    config(config) {
      config.server = { ...config.server, watch: null };
    },
  };
}

// Checks write temporary files, a tsconfig.json among them, under .boardsmith/ and in the checkouts under .worktrees/, and Vite reloads every page when it sees a tsconfig.json come or go (#2210).
function skipCheckFoldersPlugin(projectDir: string): VitePlugin {
  const folders = [resolve(projectDir), realpathSync.native(projectDir)].flatMap((root) => [join(root, '.boardsmith'), join(root, '.worktrees')]);
  const skipped = (path: string): boolean => folders.some((folder) => isSameOrInside(folder, path));
  return {
    name: 'boardsmith-skip-check-folders',
    enforce: 'post',
    config(config) {
      // A project's vite.config that turns watching off keeps it off.
      if (config.server?.watch === null) return;
      const watch = config.server?.watch ?? {};
      config.server = { ...config.server, watch: { ...watch, ignored: [...[watch.ignored ?? []].flat(), skipped] } };
    },
  };
}

interface ServedVite {
  readonly vite: ViteDevServer;
  readonly localUrl: string;
  readonly networkUrls: readonly string[];
  readonly resources: readonly HeldResource[];
}

// Middleware mode, because a Vite that owns the HTTP server exits on SIGTERM before the host's teardown runs (#382).
export async function serveVite(args: {
  readonly config: InlineConfig;
  readonly projectDir: string;
  readonly port: number;
  readonly host: string;
  readonly watch: boolean;
  readonly sockets: readonly ClaimedWebSocketPath[];
  readonly release: () => Promise<void> | void;
}): Promise<ServedVite> {
  let vite: ViteDevServer | undefined;
  const httpServer = createHttpServer((req, res) => vite!.middlewares(req, res));
  // An upgraded socket is no connection `closeAllConnections` ends, whoever took it or none did (#979, #1304).
  const upgraded = new Set<Duplex>();
  httpServer.on('upgrade', (_req, socket: Duplex) => {
    upgraded.add(socket);
    socket.once('close', () => upgraded.delete(socket));
  });
  // Read on every upgrade, because a vite.config.ts restart can change the config.
  for (const socket of args.sockets) socket.attach(httpServer, () => vite?.config);
  try {
    vite = await createViteServer({
      ...args.config,
      plugins: [...(args.config.plugins ?? []), args.watch ? skipCheckFoldersPlugin(args.projectDir) : noWatchPlugin()],
      server: { ...args.config.server, middlewareMode: true, hmr: { server: httpServer } },
    });
    await new Promise<void>((listening, reject) => {
      httpServer.once('error', (error: NodeJS.ErrnoException) => reject(new Error(portRefusal(args.port, args.host, error))));
      httpServer.listen(args.port, args.host, listening);
    });
  } catch (error) {
    await vite?.close();
    await args.release();
    throw error;
  }
  const served = vite;
  return {
    vite: served,
    localUrl: `http://localhost:${args.port}`,
    networkUrls: networkUrls(args.host, args.port),
    resources: [
      { name: 'the Vite dev server', close: () => closeViteServer(served) },
      {
        name: 'the HTTP server',
        close: () =>
          new Promise<void>((closed, reject) => {
            httpServer.close((error) => (error ? reject(error) : closed()));
            httpServer.closeAllConnections();
            for (const socket of upgraded) socket.destroy();
          }),
      },
    ],
  };
}

function networkUrls(host: string, port: number): string[] {
  if (host === '127.0.0.1' || host === 'localhost' || host === '::1') return [];
  if (host !== '0.0.0.0' && host !== '::') return [`http://${host}:${port}`];
  return Object.values(networkInterfaces())
    .flatMap((addresses) => addresses ?? [])
    .filter((address) => address.family === 'IPv4' && !address.internal)
    .map((address) => `http://${address.address}:${port}`);
}

// Vite's close() hangs while its dependency optimiser's first run is in flight (#366), so pending pre-bundled transforms finish first.
async function closeViteServer(vite: ViteDevServer): Promise<void> {
  const depsDir = resolve(vite.config.cacheDir, 'deps');
  const waited = new Set<string>();
  for (;;) {
    const inFlight = [...vite.moduleGraph.urlToModuleMap.values()].filter(
      (module) =>
        module.file !== null &&
        isSameOrInside(depsDir, module.file) &&
        module.transformResult === null &&
        !waited.has(module.url),
    );
    if (inFlight.length === 0) break;
    await Promise.allSettled(
      inFlight.map((module) => {
        waited.add(module.url);
        return vite.transformRequest(module.url);
      }),
    );
  }
  await vite.close();
}
