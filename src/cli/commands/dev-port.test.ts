import { describe, it, expect, vi } from 'vitest';
import { createServer, type AddressInfo, type Server } from 'node:net';

import { devProject, EXIT_WITHIN_MS, spawnDev } from './dev-project.test-helper.js';

// Bundling the rules under full-suite load can pass Vitest's default. A hang guard, not a budget.
vi.setConfig({ testTimeout: 90_000 });

async function holdPort(): Promise<{ port: number; release: () => Promise<void> }> {
  const server: Server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    release: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function expectRefused(cwd: string): Promise<void> {
  const held = await holdPort();
  try {
    const run = await spawnDev(cwd, held.port).ended;
    expect(run.stuck, `boardsmith dev was still running after ${EXIT_WITHIN_MS}ms:\n${run.output}`).toBe(false);
    expect(run.code).not.toBe(0);
    expect(run.output).toContain(`Port ${held.port} is already in use`);
    expect(run.output).toContain('--port <number>');
  } finally {
    await held.release();
  }
}

describe('boardsmith dev on a taken port (#345)', () => {
  it('refuses and exits', async () => {
    await expectRefused(await devProject());
  });
});
