import { describe, it, expect, afterEach, afterAll } from 'vitest';
import {
  mkdirSync,
  writeFileSync,
  symlinkSync,
  rmSync,
  readdirSync,
  readFileSync,
  existsSync,
} from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as viteBuild } from 'vite';
import vue from '@vitejs/plugin-vue';
import { generateScaffoldFiles, tableUiFiles } from './project-scaffold.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BOARDSMITH_ROOT = join(__dirname, '..', '..', '..');
// Inside the repo so Rollup's node_modules walk reaches the repo's node_modules.
const FIXTURE_PARENT = join(BOARDSMITH_ROOT, '.treeshake-test-fixtures');

function readBundleJs(dir: string): string {
  return readBundleFiles(dir, '.js');
}

// Check CSS too: an SFC <style> is a side-effectful import that survives when its JS is shaken out.
function readBundleCss(dir: string): string {
  return readBundleFiles(dir, '.css');
}

function readBundleFiles(dir: string, ext: string): string {
  let content = '';
  function walk(d: string): void {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith(ext)) {
        content += readFileSync(full, 'utf-8');
      }
    }
  }
  walk(dir);
  return content;
}

function writeFixtureFiles(dir: string, board: 'auto' | 'custom'): void {
  const config = {
    name: 'treeshake-test',
    backend: 'table' as const,
    displayName: 'TreeShake Test',
    description: 'Test fixture for tree-shaking verification',
    playerCount: { min: 2, max: 2 },
  };
  const files = [...generateScaffoldFiles(config, dir), ...tableUiFiles(config, ['draw', 'play'])];
  for (const { path: relPath, content } of files) {
    const fullPath = join(dir, relPath);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content, 'utf-8');
  }
  if (board === 'custom') {
    writeFileSync(
      join(dir, 'src/ui/uis.ts'),
      `import { defineGameUIs, defaultUI } from 'boardsmith/ui';
import GameTable from './components/GameTable.vue';

export default defineGameUIs({
  GameTable: defaultUI(GameTable),
});
`,
      'utf-8',
    );
  }
  mkdirSync(join(dir, 'node_modules'), { recursive: true });
  symlinkSync(BOARDSMITH_ROOT, join(dir, 'node_modules', 'boardsmith'), 'dir');
}

async function buildFixtureUi(fixtureDir: string): Promise<string> {
  const outDir = join(fixtureDir, 'dist', 'ui');
  // vitest's NODE_ENV=test would force Vite's dev build; pin production to match `boardsmith build`.
  const prevNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
  await viteBuild({
    configFile: false,
    mode: 'production',
    define: {
      'import.meta.env.DEV': 'false',
      'import.meta.env.PROD': 'true',
      'process.env.NODE_ENV': JSON.stringify('production'),
    },
    root: fixtureDir,
    base: './',
    plugins: [vue()],
    build: {
      outDir,
      copyPublicDir: false,
      emptyOutDir: true,
    },
    logLevel: 'silent',
  });
  return outDir;
  } finally {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
  }
}

describe('tree-shaking bundle proof (real Vite/Rollup build)', () => {
  let fixtureDir = '';

  afterEach(() => {
    if (fixtureDir && existsSync(fixtureDir)) {
      rmSync(fixtureDir, { recursive: true, force: true });
      fixtureDir = '';
    }
  });

  afterAll(() => {
    if (!existsSync(FIXTURE_PARENT)) return;
    try {
      rmSync(FIXTURE_PARENT, { recursive: true, force: true });
    } catch (cause) {
      throw new Error(
        `Could not remove the tree-shaking fixtures at ${FIXTURE_PARENT}. ` +
          'They live inside the repo so Rollup can reach its node_modules, so ' +
          'leaving them behind dirties the working tree. Remove the directory ' +
          'by hand, then re-run.',
        { cause },
      );
    }
  });

  it(
    'SHIP-02 negative case: custom-UI fixture bundle contains no AutoRenderer or AutoUI',
    { timeout: 180_000 },
    async () => {
      const fixId = `custom-${Date.now()}`;
      fixtureDir = join(FIXTURE_PARENT, fixId);
      mkdirSync(fixtureDir, { recursive: true });

      writeFixtureFiles(fixtureDir, 'custom');
      const distUi = await buildFixtureUi(fixtureDir);
      const bundle = readBundleJs(distUi);

      // Assert AutoRenderer, not AutoUI: the GameTable stub's text mentioning AutoUI survives minification.
      expect(bundle, 'AutoRenderer must not appear in custom-UI bundle').not.toContain('AutoRenderer');
      expect(bundle, 'the devtools snapshot reader must not ship').not.toContain('__boardsmithDevtoolsSnapshot');

      const css = readBundleCss(distUi);
      expect(css, 'AutoUI scoped styles must not appear in custom-UI bundle').not.toMatch(/\.auto-ui[\s{[]/);
      expect(css, 'AutoRenderer scoped styles must not appear in custom-UI bundle').not.toContain('.auto-renderer');

      expect(bundle, 'DebugPanel JS must not ship').not.toContain('Ctrl/Cmd+D to toggle');
      expect(css, 'DebugPanel CSS must not ship').not.toContain('.debug-panel');
      expect(
        (readdirSync(distUi, { recursive: true } as never) as unknown as string[]).filter((f) => String(f).includes('Debug')),
        'DebugPanel must not emit a code-split chunk',
      ).toEqual([]);
    },
  );

  it(
    'SHIP-02 registry: a devUI() alternate is absent from the bundle in JS, CSS, and chunks',
    { timeout: 180_000 },
    async () => {
      const fixId = `registry-${Date.now()}`;
      fixtureDir = join(FIXTURE_PARENT, fixId);
      mkdirSync(fixtureDir, { recursive: true });
      writeFixtureFiles(fixtureDir, 'custom');

      writeFileSync(
        join(fixtureDir, 'src/ui/components/RetiredBoard.vue'),
        `<template><div class="retired-board-marker">retired</div></template>
<style scoped>.retired-board-marker { color: #123456; }</style>
`,
        'utf-8',
      );
      writeFileSync(
        join(fixtureDir, 'src/ui/uis.ts'),
        `import { defineGameUIs, defaultUI, devUI } from 'boardsmith/ui';
import GameTable from './components/GameTable.vue';

export default defineGameUIs({
  GameTable: defaultUI(GameTable),
  Retired: devUI(() => import('./components/RetiredBoard.vue')),
});
`,
        'utf-8',
      );

      const distUi = await buildFixtureUi(fixtureDir);
      const bundle = readBundleJs(distUi);
      const css = readBundleCss(distUi);

      expect(bundle, 'devUI component JS must not ship').not.toContain('RetiredBoard');
      expect(css, 'devUI component CSS must not ship').not.toContain('retired-board-marker');
      const chunkNames = readdirSync(distUi, { recursive: true } as never) as unknown as string[];
      expect(
        chunkNames.filter((f) => String(f).includes('RetiredBoard')),
        'devUI component must not emit a code-split chunk',
      ).toEqual([]);

      expect(bundle, 'the defaultUI board must ship').toContain('GameTable');
    },
  );

  it(
    'SHIP-03: a game with no dice ships no three.js, and a game with dice does',
    { timeout: 240_000 },
    async () => {
      const fixId = `nodice-${Date.now()}`;
      fixtureDir = join(FIXTURE_PARENT, fixId);
      mkdirSync(fixtureDir, { recursive: true });
      writeFixtureFiles(fixtureDir, 'custom');

      const distUi = await buildFixtureUi(fixtureDir);
      const names = (readdirSync(distUi, { recursive: true } as never) as unknown as string[]).map(String);
      expect(
        names.filter((f) => f.includes('Die3D')),
        'a game that never imports boardsmith/ui/dice must emit no Die3D chunk',
      ).toEqual([]);
      // WebGLRenderer is a string esbuild keeps and only three.js contains.
      expect(readBundleJs(distUi), 'three.js must not ship to a game with no dice')
        .not.toContain('WebGLRenderer');

      rmSync(fixtureDir, { recursive: true, force: true });

      const diceId = `dice-${Date.now()}`;
      fixtureDir = join(FIXTURE_PARENT, diceId);
      mkdirSync(fixtureDir, { recursive: true });
      writeFixtureFiles(fixtureDir, 'custom');
      writeFileSync(
        join(fixtureDir, 'src/ui/components/GameTable.vue'),
        `<script setup lang="ts">
import { Die3D } from 'boardsmith/ui/dice';
</script>
<template><div><Die3D :sides="6" :value="1" /></div></template>
`,
        'utf-8',
      );
      const diceDist = await buildFixtureUi(fixtureDir);
      const diceNames = (readdirSync(diceDist, { recursive: true } as never) as unknown as string[]).map(String);
      expect(
        diceNames.filter((f) => f.includes('Die3D')).length,
        'a game importing boardsmith/ui/dice must still get its Die3D chunk',
      ).toBeGreaterThan(0);
    },
  );

  it(
    'SHIP-02 positive control: auto-UI fixture bundle contains AutoRenderer',
    { timeout: 180_000 },
    async () => {
      const fixId = `auto-${Date.now()}`;
      fixtureDir = join(FIXTURE_PARENT, fixId);
      mkdirSync(fixtureDir, { recursive: true });

      writeFixtureFiles(fixtureDir, 'auto');
      const distUi = await buildFixtureUi(fixtureDir);
      const bundle = readBundleJs(distUi);

      expect(bundle, 'AutoRenderer must appear in auto-UI bundle').toContain('AutoRenderer');

      const css = readBundleCss(distUi);
      expect(css, 'AutoRenderer styles must appear in auto-UI bundle').toContain('.auto-renderer');
    },
  );
});
