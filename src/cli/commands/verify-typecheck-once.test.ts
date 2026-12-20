// The run happens while the file is collected, where no test timeout applies (#363).
import { promises as fs, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { INSTALLED_MODULES } from '../../testing/installed-modules.test-helper.js';
import { commitAll, initRepo, writeFiles as write } from '../lib/verify-result.test-helper.js';
import { VERIFY_CHECKS, runVerify } from './verify.js';

// vue-tsc runs as node <its package's bin script> (#2098), so the count sits in a stand-in package whose script runs the real one.
async function countingModules(dir: string, callLog: string): Promise<void> {
  const modules = join(dir, 'node_modules');
  await fs.mkdir(join(modules, 'vue-tsc'), { recursive: true });
  for (const entry of await fs.readdir(INSTALLED_MODULES)) {
    if (entry !== 'vue-tsc') await fs.symlink(join(INSTALLED_MODULES, entry), join(modules, entry));
  }
  const real = realpathSync(join(INSTALLED_MODULES, 'vue-tsc', 'bin', 'vue-tsc.js'));
  await write(join(modules, 'vue-tsc'), {
    'package.json': JSON.stringify({ name: 'vue-tsc', bin: { 'vue-tsc': './count.cjs' } }),
    'count.cjs': `require('node:fs').appendFileSync(${JSON.stringify(callLog)}, 'run\\n');\nrequire(${JSON.stringify(real)});\n`,
  });
}

const tree = tempTree('bs-verify-typecheck-once-');
const project = join(tree, 'game');
const callLog = join(tree, 'vue-tsc-runs.log');
await fs.mkdir(project, { recursive: true });
await write(project, {
  '.gitignore': '.boardsmith/\nnode_modules\n.vite/\n',
  'boardsmith.json': JSON.stringify({ name: 'fixture', backend: 'table' }),
  'package.json': JSON.stringify({ name: 'fixture', version: '1.0.0' }),
  'tsconfig.json': JSON.stringify({
    compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', noEmit: true, skipLibCheck: true },
    include: ['src'],
  }),
  'src/rules.ts': 'export const seats = 2;\n',
});
await countingModules(project, callLog);
initRepo(project);
commitAll(project, 'base');

const standIn = async () => ({ passed: true, summary: 'stood in for by the fixture' });
const log = vi.spyOn(console, 'log').mockImplementation(() => {});
const error = vi.spyOn(console, 'error').mockImplementation(() => {});
const { result } = await runVerify({
  projectDir: project,
  base: 'HEAD',
  checks: { ...VERIFY_CHECKS, test: standIn },
  log: () => {},
});
log.mockRestore();
error.mockRestore();
const vueTscRuns = (await fs.readFile(callLog, 'utf-8').catch(() => '')).split('\n').filter(Boolean).length;

describe('boardsmith verify type-checks once (#532)', () => {
  it('starts vue-tsc exactly once for typecheck, build and validate together', () => {
    expect(result.checks.find((c) => c.name === 'typecheck')?.passed).toBe(true);
    expect(vueTscRuns).toBe(1);
  });
});
