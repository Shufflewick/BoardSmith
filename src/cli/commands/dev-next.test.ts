import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import open from 'open';
import { describe, expect, it, vi } from 'vitest';
import { hall } from '../../next/examples/hall.js';
import type { GameRules } from '../../next/index.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { hostHoldings } from '../dev-host/shutdown.js';
import { freePort } from '../lib/free-port.js';
import { startNextDevServer } from './dev-next.js';

vi.mock('open', () => ({ default: vi.fn(async () => undefined) }));

// The dev host bundles these by path; this links the test to them, loading nothing (#1415).
import.meta.glob(['../../next/*.ts', '../../next/examples/*.ts', '../../next/ui/*.{ts,vue}', '../dev-host/next-*.ts']);

// Bundling the rules under full-suite load can pass Vitest's default. A hang guard, not a budget.
vi.setConfig({ testTimeout: 90_000 });

const repo = fileURLToPath(new URL('../../..', import.meta.url));

describe('boardsmith dev on a boardsmith/next world', () => {
  it('opens one tab, not one for each of the 40 seats the world holds', async () => {
    const cwd = tempTree('boardsmith-dev-next-');
    mkdirSync(join(cwd, 'src', 'rules'), { recursive: true });
    writeFileSync(join(cwd, 'src', 'rules', 'index.ts'), `export { hall as game } from ${JSON.stringify(fileURLToPath(new URL('../../next/examples/hall.ts', import.meta.url)))};\n`);
    symlinkSync(join(repo, 'node_modules'), join(cwd, 'node_modules'));
    const holdings = hostHoldings();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await startNextDevServer({ cwd, rulesPath: join(cwd, 'src', 'rules'), game: hall as unknown as GameRules<unknown>, seats: 40, port: await freePort(), host: '127.0.0.1', holdings, openBrowser: true, watch: false });
      expect(vi.mocked(open)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(open).mock.calls[0]![0]).toMatch(/\/\?seat=1$/);
    } finally {
      log.mockRestore();
      await holdings.run();
    }
  });
});
