import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';

import { runSmoke } from './smoke.js';
import { isRunning } from './smoke-project.test-helper.js';

// The walk loads these in Chromium by path; this links the smoke tests to them, loading nothing (#1415, #1416).
import.meta.glob(['../dev-host/host.html', '../dev-host/realtime-host-main.ts']);

export const quiet = () => {};

export async function smokeIn(dir: string) {
  const said: string[] = [];
  const { outcome, pids } = await runSmoke({ projectDir: dir, log: (line) => said.push(line) });
  expect(pids.filter(isRunning)).toEqual([]);
  expect(existsSync(join(dir, '.boardsmith', 'smoke'))).toBe(false);
  return { outcome, pids, said, steps: said.filter((line) => /^smoke( step \d+)?: /.test(line)) };
}
