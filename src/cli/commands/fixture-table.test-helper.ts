import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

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
  const init = [join(REPO_ROOT, 'bin', 'boardsmith.js'), 'init', name, '--without-rulebook', ...flags];
  runScript(`boardsmith init could not scaffold the ${name}`, init, { cwd: parent, timeout: INIT_WITHIN_MS });
  const dir = join(parent, name);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  linkGameModules(dir);
  return dir;
}

// A boardsmith/stepped table game as `boardsmith init` scaffolds it, with the files given, served by `boardsmith dev`.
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

// The platform's tutorial page in miniature: it frames tutorial.html with its own query (a lesson to start), sends the safe area once the page is ready, and keeps what the page tells it in `told`.
const TUTORIAL_HOST_PAGE = `<!doctype html><html><body style="margin:0">
<iframe id="tutorial" style="width:100vw;height:100vh;border:0"></iframe>
<script>
window.told = [];
const frame = document.getElementById('tutorial');
frame.src = 'tutorial.html' + location.search;
addEventListener('message', (event) => {
  if (event.source !== frame.contentWindow || event.data?.source !== 'shufflewick-game') return;
  told.push(event.data.type);
  if (event.data.type === 'game_ready') frame.contentWindow.postMessage({ source: 'shufflewick', type: 'safe_area', top: 30, right: 0, bottom: 0, left: 0 }, '*');
});
</script></body></html>`;

const CONTENT_TYPES: Readonly<Record<string, string>> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

async function buildSteppedGame(parent: string, name: string, rules: string): Promise<string> {
  const dir = join(parent, name);
  mkdirSync(join(dir, 'src', 'rules'), { recursive: true });
  writeFileSync(join(dir, 'boardsmith.json'), JSON.stringify({ name, backend: 'table', description: 'A tutorial.' }));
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
  return join(dir, 'dist', 'ui');
}

// Each boardsmith/stepped game, by name, built from its rules and its built pages served at /<name>/, with /<name>/host.html framing its tutorial.html as the platform does.
export async function withBuiltSteppedTutorials<T>(games: Readonly<Record<string, string>>, body: (served: ServedTable) => Promise<T>): Promise<T> {
  // On macOS the temp root is a symlink, and Vite resolves the project by its real path.
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'bs-stepped-tutorials-')));
  try {
    const pages = new Map<string, string>();
    for (const [name, rules] of Object.entries(games)) pages.set(name, await buildSteppedGame(parent, name, rules));
    const server = createServer((request, response) => {
      const [, name = '', ...rest] = new URL(request.url ?? '/', 'http://localhost').pathname.split('/');
      const file = normalize(rest.join('/'));
      const folder = pages.get(name);
      if (folder === undefined || file.startsWith('..')) return void response.writeHead(404).end();
      try {
        const served = file === 'host.html' ? TUTORIAL_HOST_PAGE : readFileSync(join(folder, file));
        // The platform's policy lets a page start only a worker from its own origin, never a blob: or data: one.
        response.writeHead(200, { 'Content-Type': CONTENT_TYPES[extname(file)] ?? 'application/octet-stream', 'Content-Security-Policy': "worker-src 'self'" }).end(served);
      } catch {
        response.writeHead(404).end();
      }
    });
    await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
    try {
      return await body({ hostUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, fixture: parent });
    } finally {
      await new Promise((closed) => server.close(closed));
    }
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}
