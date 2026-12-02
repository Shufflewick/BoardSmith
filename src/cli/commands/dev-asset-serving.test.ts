import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer, type ViteDevServer } from 'vite';
import { boardsmithDevHostPlugin, GAME_IFRAME_PATH } from './dev.js';
import type { DevHostConfig } from '../dev-host/config-types.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const devHostDir = resolve(__dirname, '..', 'dev-host');
// The plugin serves the dev host page by path; this links these tests to it, loading nothing (#1416).
import.meta.glob('../dev-host/host.html');

const devConfig = {
  gameType: 'fixture',
  displayName: 'Fixture',
  minPlayers: 2,
  maxPlayers: 2,
  playerCount: 2,
  botSeats: [],
  botLevel: 'medium',
  gameOptions: [],
  playerOptions: [],
  presets: [],
  colorPalette: [],
  gameUrl: GAME_IFRAME_PATH,
  teachingDisabled: false,
} as unknown as DevHostConfig;

describe('boardsmith dev asset serving (issue 134)', () => {
  let projectDir: string;
  let server: ViteDevServer;
  let origin: string;

  beforeAll(async () => {
    projectDir = tempTree('boardsmith-dev-assets-');
    mkdirSync(join(projectDir, 'public', 'cards'), { recursive: true });
    mkdirSync(join(projectDir, 'src', 'rules'), { recursive: true });
    writeFileSync(join(projectDir, 'public', 'cards', 'doom-core.png'), 'not-really-a-png');
    writeFileSync(
      join(projectDir, 'index.html'),
      '<html><body><div id="app">game shell</div></body></html>',
    );
    writeFileSync(
      join(projectDir, 'src', 'rules', 'index.ts'),
      'export const gameDefinition = {};\n',
    );

    server = await createViteServer({
      root: projectDir,
      logLevel: 'silent',
      // No pre-bundling: the optimizer's esbuild process keeps the server from closing at teardown.
      optimizeDeps: { noDiscovery: true, include: [] },
      server: {
        port: 0,
        host: '127.0.0.1',
        open: false,
        // No HMR: a live ws server keeps the http server from closing at teardown.
        hmr: false,
        fs: { allow: [projectDir, resolve(devHostDir, '..', '..', '..')] },
      },
      plugins: [
        boardsmithDevHostPlugin({
          devHostDir,
          uiPath: projectDir,
          devConfig,
        }),
      ],
    });
    await server.listen();
    const url = server.resolvedUrls?.local[0];
    if (!url) throw new Error('Vite dev server reported no local URL');
    origin = new URL(url).origin;
  }, 30_000);

  afterAll(async () => {
    await server?.close();
  }, 30_000);

  it('never answers a missing asset request with HTML', async () => {
    const res = await fetch(`${origin}/cards/does-not-exist.png`);
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type') ?? '').not.toContain('text/html');
    expect(await res.text()).toContain('public/');
  });

  it('resolves a relative asset reference from the board iframe to the public dir', async () => {
    const assetUrl = new URL('cards/doom-core.png', `${origin}${GAME_IFRAME_PATH}`);
    expect(assetUrl.pathname).toBe('/cards/doom-core.png');

    const res = await fetch(assetUrl);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type') ?? '').not.toContain('text/html');
    expect(await res.text()).toBe('not-really-a-png');
  });

  it('serves the dev-host page at the root', async () => {
    const res = await fetch(`${origin}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type') ?? '').toContain('text/html');
    expect(await res.text()).toContain('BoardSmith Dev');
  });

  it('serves the game UI document at the board iframe path', async () => {
    const res = await fetch(`${origin}${GAME_IFRAME_PATH}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type') ?? '').toContain('text/html');
    expect(await res.text()).toContain('game shell');
  });

  it('404s an unknown route instead of silently serving the game shell', async () => {
    const res = await fetch(`${origin}/not-a-route`);
    expect(res.status).toBe(404);
  });
});
