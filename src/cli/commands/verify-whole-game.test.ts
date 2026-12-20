import { describe, expect, it, vi } from 'vitest';

import { join } from 'node:path';
import { bundleDigest, readDistDir } from '../lib/zip.js';
import { commitAll, git, writeFiles as write } from '../lib/verify-result.test-helper.js';
import { spawnCli } from '../spawn-cli.test-helper.js';
import { smokeProject } from './smoke-project.test-helper.js';
import { check, verifyAsAUser } from './verify-cli.test-helper.js';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 });

async function scaffoldedTableOnBranch(): Promise<string> {
  const dir = await smokeProject();
  git(dir, 'checkout', '-q', '-b', 'fee');
  await write(dir, {
    'src/rules/fee.ts': 'export function fee(price: number): number {\n  return price * 2;\n}\n',
    'tests/fee.test.ts':
      "import { it, expect } from 'vitest';\nimport { fee } from '../src/rules/fee.js';\n" +
      "it('the fee is twice the price', () => { expect(fee(3)).toBe(6); });\n",
  });
  commitAll(dir, 'add the fee');
  return dir;
}

describe('boardsmith verify on a whole game, as a user runs it', () => {
  it('passes all five real checks on the scaffolded table, and --check then accepts the commit', async () => {
    const dir = await scaffoldedTableOnBranch();
    const { run, result } = await verifyAsAUser(dir);
    expect(result.checks.map((c) => [c.name, c.passed, c.summary])).toEqual([
      ['test', true, expect.stringMatching(/^\d+ tests passed in \d+ files\. The engine's checks of the game passed\.$/)],
      ['typecheck', true, 'No type errors.'],
      ['build', true, '`boardsmith build` passed.'],
      ['validate', true, '`boardsmith validate` passed.'],
      ['verbs', true, 'Every one of the 1 verb the game defines is dispatched through the engine by a test.'],
    ]);
    expect(check(result, 'build').bundle).toBe(bundleDigest(readDistDir(join(dir, 'dist'))));
    expect(run.stdout).toMatch(/Every check passed for /);
    expect(run.code).toBe(0);
    expect(git(dir, 'status', '--porcelain')).toBe('');
    expect((await spawnCli(['verify', '--check', '--project', dir])).code).toBe(0);
  });

  it('stops a verify run whose checks stall, with what it started, and names the checks that had not reported (#1779)', async () => {
    const dir = await smokeProject({
      'tests/hang.test.ts': "import { it } from 'vitest';\nit('never settles', () => new Promise<void>(() => {}), 0);\n",
    });
    await expect(verifyAsAUser(dir, [], { stallAfterMs: 1_000 })).rejects.toThrow(/was still running its checks .*Checks that had not reported: [^\n]*\btest\b/s);
  });
});
