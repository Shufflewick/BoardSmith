import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import { folderReleases } from '../../site/folder-releases.js';
import { buildSite } from '../../site/pages.js';
import { siteServer } from '../../site/serve.js';
import { linkGameModules } from '../../testing/installed-modules.test-helper.js';
import { Started, startDev } from '../lib/started-processes.js';
import { REPO_ROOT } from '../spawn-cli.test-helper.js';
import { buildProject } from './build.js';

const INIT_WITHIN_MS = 120_000;

interface ServedTable {
  readonly hostUrl: string;
  readonly fixture: string;
}

type TableFiles = Readonly<Record<string, string>>;

// Runs one of this checkout's scripts to its end. One that never starts has no output, only an error.
function runScript(failure: string, args: readonly string[], options: { cwd?: string; timeout?: number } = {}): void {
  const run = spawnSync(process.execPath, args, { ...options, encoding: 'utf8' });
  if (run.status === 0) return;
  const why = run.error ? run.error.message : `it exited with code ${run.status}`;
  throw new Error(`${failure} (${why}):\n${run.stdout ?? ''}${run.stderr ?? ''}`);
}

function writeFixture(parent: string, name: string, flags: readonly string[], files: TableFiles): string {
  const init = [join(REPO_ROOT, 'bin', 'boardsmith.js'), 'init', name, ...flags];
  runScript(`boardsmith init could not scaffold the ${name}`, init, { cwd: parent, timeout: INIT_WITHIN_MS });
  const dir = join(parent, name);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  linkGameModules(dir);
  return dir;
}

// A @boardsmith/engine/stepped table game as `boardsmith init` scaffolds it, with the files given, served by `boardsmith dev`.
export function withFixtureStepped<T>(body: (served: ServedTable) => Promise<T>, devFlags: readonly string[] = [], files: TableFiles = {}): Promise<T> {
  return withFixtureProject('stepped-fixture', [], files, body, devFlags);
}

export function withFixtureRealtime<T>(body: (served: ServedTable) => Promise<T>, devFlags: readonly string[] = [], files: TableFiles = {}): Promise<T> {
  return withFixtureProject('realtime-fixture', ['--realtime'], files, body, devFlags);
}

async function withFixtureProject<T>(
  name: string,
  flags: readonly string[],
  files: TableFiles,
  body: (served: ServedTable) => Promise<T>,
  devFlags: readonly string[],
): Promise<T> {
  // On macOS the temp root is a symlink, and Vite resolves the project by its real path.
  const parent = realpathSync(mkdtempSync(join(tmpdir(), `bs-${name}-`)));
  const started = new Started();
  try {
    const fixture = writeFixture(parent, name, flags, files);
    const hostUrl = await startDev(started, fixture, devFlags);
    if (typeof hostUrl !== 'string') throw new Error(`${hostUrl.summary}\n${hostUrl.next}`);
    const interrupted = started.interrupted.then((signal) => {
      throw new Error(`The ${name} was interrupted (${signal}).`);
    });
    // A signal after the body has settled must not crash the cleanup as an unhandled rejection.
    interrupted.catch(() => {});
    return await Promise.race([body({ hostUrl: `${hostUrl}/`, fixture }), interrupted]);
  } finally {
    // Every process the fixture started has exited, yet on Windows a system process outside the run can hold the fresh tree for seconds, as with the smoke copy.
    await started.finish(async () => rmSync(parent, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 }));
  }
}

// The pages docs/motion/pages.mjs builds, opened from disk as an author opens them.
export async function withMotionGraphics<T>(body: (served: ServedTable) => Promise<T>): Promise<T> {
  const folder = mkdtempSync(join(tmpdir(), 'bs-motion-graphics-'));
  try {
    runScript('docs/motion/pages.mjs could not build the motion graphics', [join(REPO_ROOT, 'docs', 'motion', 'pages.mjs'), folder]);
    return await body({ hostUrl: pathToFileURL(folder + sep).href, fixture: folder });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

// boardsmith.dev as Cloudflare serves it, with the same security headers.
export async function withSite<T>(body: (served: ServedTable) => Promise<T>): Promise<T> {
  const folder = mkdtempSync(join(tmpdir(), 'bs-site-'));
  const server = siteServer(folder, folderReleases(join(folder, 'no-releases')));
  try {
    await buildSite(REPO_ROOT, folder);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return await body({ hostUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, fixture: folder });
  } finally {
    server.closeAllConnections();
    server.close();
    rmSync(folder, { recursive: true, force: true });
  }
}

// The platform's page in miniature: it frames one of a game's pages with its own query (such as a lesson to start), answers `ready` with the safe area and then each message its own #hash lists, and keeps what the page tells it in `told`.
const hostPage = (game: string): string => `<!doctype html><html><body style="margin:0">
<iframe id="game" sandbox="allow-scripts allow-same-origin" allow="clipboard-write; autoplay" style="display:block;width:100vw;height:100vh;border:0"></iframe>
<script>
window.told = [];
const frame = document.getElementById('game');
const game = new URL(location.pathname + location.search, ${JSON.stringify(game)});
const answers = [{ type: 'safe_area', top: 30, right: 0, bottom: 0, left: 0 }, ...JSON.parse(decodeURIComponent(location.hash.slice(1)) || '[]')];
addEventListener('message', (event) => {
  if (event.source !== frame.contentWindow || event.origin !== game.origin || event.data?.boardsmith === undefined) return;
  told.push(event.data);
  if (event.data.type === 'ready') for (const answer of answers) frame.contentWindow.postMessage({ boardsmith: 1, ...answer }, game.origin);
});
frame.src = game.href;
</script></body></html>`;

const CONTENT_TYPES: Readonly<Record<string, string>> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

// What the platform serves a game's files with: a page may reach only its own address, and a worker, which takes its own file's policy and not its page's, no more.
const gameHeaders = (type: string, host: string): Readonly<Record<string, string>> => ({
  'Content-Type': type,
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Content-Security-Policy':
    type === 'text/html'
      ? `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; form-action 'self'; frame-ancestors 'self' ${host}`
      : "default-src 'none'; script-src 'self'; connect-src 'self'; worker-src 'none'",
});

async function buildSteppedGame(parent: string, name: string, rules: string): Promise<string> {
  const dir = join(parent, name);
  mkdirSync(join(dir, 'src', 'rules'), { recursive: true });
  writeFileSync(join(dir, 'boardsmith.json'), JSON.stringify({ name, backend: 'table', description: 'A built game.' }));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name }));
  writeFileSync(join(dir, 'src', 'rules', 'index.ts'), rules);
  linkGameModules(dir);
  const log = console.log;
  console.log = () => {};
  try {
    await buildProject(dir, {});
  } finally {
    console.log = log;
  }
  return join(dir, 'dist');
}

async function listening(server: Server, host: string): Promise<string> {
  await new Promise<void>((ready) => server.listen(0, host, ready));
  return `http://${host}:${(server.address() as AddressInfo).port}/`;
}

// Each @boardsmith/engine/stepped game, by name, built from its rules, with /<name>/<page> on the host's address framing that built page as the platform does: from another origin and site, since a game has an address of its own.
export async function withBuiltStepped<T>(games: Readonly<Record<string, string>>, body: (served: ServedTable) => Promise<T>): Promise<T> {
  // On macOS the temp root is a symlink, and Vite resolves the project by its real path.
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'bs-built-stepped-')));
  let host = '';
  let game = '';
  const folders = new Map<string, string>();
  const gameServer = createServer((request, response) => {
    const [, name = '', ...rest] = new URL(request.url ?? '/', game).pathname.split('/');
    const file = normalize(rest.join('/'));
    const folder = folders.get(name);
    const type = CONTENT_TYPES[extname(file)] ?? 'application/octet-stream';
    if (folder === undefined || file.startsWith('..')) return void response.writeHead(404).end();
    if (type === 'text/html' && request.headers['sec-fetch-dest'] !== 'iframe') return void response.writeHead(403).end();
    try {
      response.writeHead(200, gameHeaders(type, new URL(host).origin)).end(readFileSync(join(folder, file)));
    } catch {
      response.writeHead(404).end();
    }
  });
  const hostServer = createServer((_request, response) => void response.writeHead(200, { 'Content-Type': 'text/html' }).end(hostPage(game)));
  try {
    for (const [name, rules] of Object.entries(games)) folders.set(name, await buildSteppedGame(parent, name, rules));
    game = await listening(gameServer, '127.0.0.1');
    host = await listening(hostServer, 'localhost');
    return await body({ hostUrl: host, fixture: parent });
  } finally {
    for (const server of [gameServer, hostServer]) if (server.listening) await new Promise((closed) => server.close(closed));
    rmSync(parent, { recursive: true, force: true });
  }
}
