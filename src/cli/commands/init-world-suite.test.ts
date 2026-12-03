import { describe, expect, it, vi } from 'vitest';

import { generateWorldTestTs } from '../lib/world-scaffold.js';
import { spawnCli } from '../spawn-cli.test-helper.js';
import { smokeProject } from './smoke-project.test-helper.js';

vi.setConfig({ testTimeout: 180_000 });

describe('boardsmith init --world — the scaffolded suite (#456)', () => {
  it('type-checks clean and passes its own world test', async () => {
    const dir = await smokeProject(true);

    const typecheck = await spawnCli(['typecheck'], dir);
    expect(typecheck.stdout + typecheck.stderr).not.toMatch(/error TS/);
    expect(typecheck.code).toBe(0);

    const test = await spawnCli(['test', 'tests/world.test.ts'], dir);
    expect(test.stdout + test.stderr).not.toMatch(/×|FAIL/);
    expect(test.stdout).toMatch(/Tests\s+(\d+) passed \(\1\)/);
    expect(test.code).toBe(0);
  });

  it("stamps a clock dispatch with its event owner's activity, as a host does", () => {
    // The runner takes any stamp, so only reading the text catches a scaffold that hands the clock null.
    const text = generateWorldTestTs('Demo');
    const catchUp = text.slice(text.indexOf('catches a parked world up'));
    expect(catchUp.slice(0, catchUp.indexOf('expect('))).toMatch(/'alice',\s*\)/);
    expect(text).not.toMatch(/activity: player === null \? null/);
  });
});
