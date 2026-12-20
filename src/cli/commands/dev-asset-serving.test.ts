import { describe, it, expect, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { devProject, endsWithTest, spawnDev } from './dev-project.test-helper.js';
import { freePort } from '../lib/free-port.js';

// Each run bundles the rules and starts Vite. A hang guard, not a budget.
vi.setConfig({ testTimeout: 120_000 });

async function servedProject(): Promise<string> {
  const cwd = await devProject();
  mkdirSync(join(cwd, 'public', 'cards'), { recursive: true });
  writeFileSync(join(cwd, 'public', 'cards', 'doom-core.png'), 'not-really-a-png');
  const port = await freePort();
  const run = spawnDev(cwd, port);
  endsWithTest(run.child);
  const ready = await new Promise<boolean>((resolve) => {
    run.child.stdout.on('data', () => {
      if (run.output().includes('Ready!')) resolve(true);
    });
    run.child.on('exit', () => resolve(false));
  });
  expect(ready, run.output()).toBe(true);
  return `http://127.0.0.1:${port}`;
}

describe('boardsmith dev asset serving (issue 134)', () => {
  it('serves public/ assets beside the table page, and answers anything else with a 404 that is not the page', async () => {
    const origin = await servedProject();

    const asset = await fetch(new URL('cards/doom-core.png', `${origin}/index.html`));
    expect(asset.status).toBe(200);
    expect(await asset.text()).toBe('not-really-a-png');

    const missing = await fetch(`${origin}/cards/does-not-exist.png`);
    expect(missing.status).toBe(404);
    expect(missing.headers.get('content-type') ?? '').not.toContain('text/html');
    expect(await missing.text()).toContain('public/');

    expect((await fetch(`${origin}/not-a-route`)).status).toBe(404);
  });
});
