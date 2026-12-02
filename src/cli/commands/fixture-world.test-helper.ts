// TypeScript under src/ so boardsmith typecheck compiles its startWorldDevServer call (#357).
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { INSTALLED_MODULES } from '../../testing/installed-modules.test-helper.js';
import { freePort } from '../lib/free-port.js';
import { hostHoldings, onShutdown, type HostHoldings } from '../dev-host/shutdown.js';
import { loadWorldRuntime, startWorldDevServer } from './dev-world.js';
import { makeCommandBuildDir } from '../lib/command-build-dir.js';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

interface FixtureWorldSpec {
  readonly slug: string;
  readonly displayName: string;
  readonly gameClass: string;
  readonly rules: string;
  readonly boardFile: string;
  readonly board: string;
}

interface ServedFixture {
  readonly hostUrl: string;
  readonly fixture: string;
}

const VITE_CONFIG = `import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [vue()],
  resolve: { dedupe: ['vue'] },
});
`;

function writeWorldFixture(spec: FixtureWorldSpec): string {
  // On macOS the temp root is a symlink, and Vite resolves ids by real path, so a symlinked root loses its files.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `bs-${spec.slug}-`)));
  mkdirSync(join(dir, 'src', 'rules'), { recursive: true });
  mkdirSync(join(dir, 'src', 'ui'), { recursive: true });
  writeFileSync(join(dir, 'src', 'rules', 'index.ts'), spec.rules);
  writeFileSync(join(dir, 'src', 'ui', `${spec.boardFile}.ts`), spec.board);
  writeFileSync(
    join(dir, 'src', 'ui', 'uis.ts'),
    `import { defineGameUIs, defaultUI } from 'boardsmith/ui';\n` +
      `import ${spec.boardFile} from './${spec.boardFile}.js';\n\n` +
      `export default defineGameUIs({ ${spec.gameClass}: defaultUI(${spec.boardFile}) });\n`,
  );
  writeFileSync(join(dir, 'vite.config.ts'), VITE_CONFIG);
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: spec.slug, private: true, type: 'module' }, null, 2),
  );
  writeFileSync(
    join(dir, 'boardsmith.json'),
    JSON.stringify({ name: spec.slug, backend: 'world', displayName: spec.displayName }, null, 2),
  );
  // node_modules/boardsmith links this checkout, as a file: dependency does, so it resolves through package exports.
  mkdirSync(join(dir, 'node_modules'), { recursive: true });
  symlinkSync(REPO, join(dir, 'node_modules', 'boardsmith'), 'dir');
  for (const name of ['vue', 'vite', '@vitejs/plugin-vue']) {
    const at = join(dir, 'node_modules', name);
    mkdirSync(dirname(at), { recursive: true });
    symlinkSync(join(INSTALLED_MODULES, name), at, 'dir');
  }
  return dir;
}

async function startWorldHost(fixture: string, displayName: string, holdings: HostHoldings): Promise<string> {
  const port = await freePort();
  const tempDir = makeCommandBuildDir(fixture, 'dev');
  const rulesPath = join(fixture, 'src', 'rules');
  await startWorldDevServer({
    cwd: fixture,
    uiPath: fixture,
    rulesDir: rulesPath,
    runtime: await holdings.acquire(() => loadWorldRuntime(rulesPath, tempDir), () => []),
    displayName,
    port,
    host: '127.0.0.1',
    holdings,
    openBrowser: false,
    watch: true,
    reloadRules: () => loadWorldRuntime(rulesPath, tempDir),
  });
  // The host reports localhost; a check must reach the interface the port was actually taken on.
  return `http://127.0.0.1:${port}/`;
}

// Hold the fixture first so it closes last: no world lock or Vite writer is left to race the removal (#231).
export async function withFixtureWorld<T>(
  spec: FixtureWorldSpec,
  body: (served: ServedFixture) => Promise<T>,
): Promise<T> {
  const fixture = writeWorldFixture(spec);
  const holdings = hostHoldings();
  holdings.hold([{ name: `the fixture project (${fixture})`, close: () => rmSync(fixture, { recursive: true, force: true }) }]);
  const shutdown = onShutdown(holdings, { say: (line) => console.error(line) });
  try {
    return await body({ hostUrl: await startWorldHost(fixture, spec.displayName, holdings), fixture });
  } finally {
    try {
      await holdings.run();
    } finally {
      shutdown.cancel();
    }
  }
}
