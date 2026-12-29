import { execFile } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { buildProject } from './build.js';
import { realtimeProject } from './realtime-project.test-helper.js';
import { CLI_BIN } from '../spawn-cli.test-helper.js';

// The builds read these by path, and the CLI loads its command tree; this links them, loading nothing (#1415).
import.meta.glob(['/src/{cli,ui}/**/*.{ts,vue}', '!**/*.test.ts']);

function game(): string {
  const dir = realtimeProject();
  writeFileSync(join(dir, 'src/ui/Panel.vue'), '<template>\n  <!-- the panel comment -->\n  <div class="panel">actions</div>\n</template>\n');
  writeFileSync(join(dir, 'src/ui/index.ts'), "import { defineUi } from '@boardsmith/engine/ui';\nimport Panel from './Panel.vue';\nexport default defineUi({ board: Panel });\n");
  return dir;
}

const bundle = (dir: string) => {
  const assets = join(dir, 'dist', 'assets');
  return readdirSync(assets).filter((file) => file.endsWith('.js')).map((file) => readFileSync(join(assets, file), 'utf-8')).join('\n');
};

// In this process Vue's development compiler is already loaded (NODE_ENV is `test`).
const shipped = game();
const log = vi.spyOn(console, 'log').mockImplementation(() => {});
await buildProject(shipped, {});
log.mockRestore();

const plain = game();
const { NODE_ENV: _unset, ...env } = process.env;
await promisify(execFile)(process.execPath, [CLI_BIN, 'build'], { cwd: plain, env });

describe('boardsmith build', () => {
  it("drops template comments, so a component whose template starts with one keeps a parent's attributes", () => {
    expect(bundle(shipped)).toContain('actions');
    expect(bundle(shipped).includes('the panel comment')).toBe(false);
  });

  it("compiles with Vue's production compiler, which drops template comments, when NODE_ENV is unset", () => {
    expect(bundle(plain)).toContain('actions');
    expect(bundle(plain).includes('the panel comment')).toBe(false);
  });
});
