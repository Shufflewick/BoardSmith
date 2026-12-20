import { execFile } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { buildProject } from './build.js';
import { realtimeProject } from './realtime-project.test-helper.js';
import { CLI_BIN } from '../spawn-cli.test-helper.js';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../..');
// The builds read these by path, and the CLI loads its command tree; this links them, loading nothing (#1415).
import.meta.glob(['/src/vite-config/index.js', '/src/cli/**/*.ts', '!**/*.test.ts']);

// A real-time game's page and vite config are its own, so the comment must be dropped by the config it brings.
function game(viteConfig: string): string {
  const dir = realtimeProject();
  const files: Record<string, string> = {
    'index.html': '<!doctype html><html><body><div id="app"></div><script type="module" src="/src/main.ts"></script></body></html>\n',
    'vite.config.mjs': viteConfig,
    'src/Panel.vue': '<template>\n  <!-- the panel comment -->\n  <div class="panel">actions</div>\n</template>\n',
    'src/main.ts': "import { createApp, h } from 'vue';\nimport Panel from './Panel.vue';\ncreateApp({ render: () => h(Panel, { 'data-testid': 'bs-action-panel' }) }).mount('#app');\n",
  };
  for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
  return dir;
}

const bundle = (dir: string) => {
  const assets = join(dir, 'dist', 'ui', 'assets');
  return readdirSync(assets).filter((file) => file.endsWith('.js')).map((file) => readFileSync(join(assets, file), 'utf-8')).join('\n');
};

// In this process Vue's development compiler is already loaded (NODE_ENV is `test`).
const shipped = game(`import { defineGameViteConfig } from ${JSON.stringify(pathToFileURL(join(repo, 'src', 'vite-config', 'index.js')).href)};\nexport default defineGameViteConfig();\n`);
const log = vi.spyOn(console, 'log').mockImplementation(() => {});
await buildProject(shipped, {});
log.mockRestore();

const plain = game("import vue from '@vitejs/plugin-vue';\nexport default { plugins: [vue()] };\n");
const { NODE_ENV: _unset, ...env } = process.env;
await promisify(execFile)(process.execPath, [CLI_BIN, 'build'], { cwd: plain, env });

describe('boardsmith build', () => {
  it("drops template comments under defineGameViteConfig, so a component whose template starts with one keeps a parent's attributes", () => {
    expect(bundle(shipped)).toContain('actions');
    expect(bundle(shipped).includes('the panel comment')).toBe(false);
  });

  it("compiles with Vue's production compiler, which drops template comments, when NODE_ENV is unset", () => {
    expect(bundle(plain)).toContain('actions');
    expect(bundle(plain).includes('the panel comment')).toBe(false);
  });
});
