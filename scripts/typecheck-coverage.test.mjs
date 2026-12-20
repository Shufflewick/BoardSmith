import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Resolved as Node resolves it: in a worktree that is the main checkout's install, not ./node_modules (#344).
import { VUE_TSC } from '../src/contract/vue-tsc-run.test-helper.ts';
import { trackedFiles } from './tracked-files.test-helper.mjs';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function lines(command, args) {
  const result = spawnSync(command, args, { cwd: PROJECT_ROOT, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed:\n${result.stdout}${result.stderr}`);
  }
  return result.stdout.split(/\r?\n/).filter(Boolean);
}

describe('boardsmith typecheck covers the whole package (#312)', () => {
  it('compiles every tracked .ts and .vue file under src/ and docs/', () => {
    const tracked = trackedFiles(['src/**.ts', 'src/**.vue', 'docs/**.ts']);
    const compiled = new Set(
      lines(process.execPath, [VUE_TSC, '-p', 'tsconfig.json', '--listFilesOnly']).map((file) =>
        // git names tracked files with /, on Windows too.
        path.relative(PROJECT_ROOT, file).split(path.sep).join('/'),
      ),
    );

    const missing = tracked.filter((file) => !compiled.has(file));

    expect(tracked.length).toBeGreaterThan(900);
    expect(
      missing,
      `boardsmith typecheck does not compile these files, so a type error in them would pass the gate. ` +
        `Widen "include" in tsconfig.json:\n${missing.join('\n')}`,
    ).toEqual([]);
  }, 60_000);
});
