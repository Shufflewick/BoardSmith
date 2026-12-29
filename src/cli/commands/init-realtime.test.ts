import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { spawnCli } from '../spawn-cli.test-helper.js';
import { freePort } from '../lib/free-port.js';
import { smokeProject } from './smoke-project.test-helper.js';
import { endsWithTest, spawnDev } from './dev-project.test-helper.js';
import { smokeIn } from './smoke-walk.test-helper.js';

vi.setConfig({ testTimeout: 300_000 });

const project = await smokeProject({}, { realtime: true });
const typecheck = await spawnCli(['typecheck'], project);
const lint = await spawnCli(['lint'], project);
const test = await spawnCli(['test'], project);
const build = await spawnCli(['build'], project);
const validate = await spawnCli(['validate'], project);

describe('boardsmith init --realtime (#1922)', () => {
  it('declares the real-time backend, exports realtimeGame from the rules entry and defines its UI for it', () => {
    expect(JSON.parse(readFileSync(join(project, 'boardsmith.json'), 'utf-8')).backend).toBe('realtime');
    expect(readFileSync(join(project, 'src/rules/index.ts'), 'utf-8')).toMatch(/export const realtimeGame: RealtimeGame</);
    expect(readFileSync(join(project, 'src/ui/index.ts'), 'utf-8')).toMatch(/export default defineUi<typeof realtimeGame>\(\{ board: PaintBoard, controls: CONTROLS,/);
  });

  it('places its touch controls by useHandedness, so the controls menu offers the choice of hand (#1951)', () => {
    expect(readFileSync(join(project, 'src/ui/TouchControls.vue'), 'utf-8')).toMatch(/= useHandedness\(\);/);
  });

  it('type-checks, lints, and passes its own input-log test', () => {
    expect(typecheck.stdout + typecheck.stderr).not.toMatch(/error TS/);
    expect(typecheck.code).toBe(0);
    expect(lint.stdout + lint.stderr).toMatch(/Lint passed/);
    expect(lint.code).toBe(0);
    expect(test.stdout + test.stderr).not.toMatch(/×|FAIL/);
    expect(test.stdout).toMatch(/Tests\s+(\d+) passed \(\1\)/);
    expect(test.code).toBe(0);
  });

  it('builds and passes boardsmith validate', () => {
    expect(build.stdout + build.stderr).toMatch(/Build complete/);
    expect(build.code).toBe(0);
    expect(validate.stdout + validate.stderr).not.toMatch(/: FAIL/);
    expect(validate.code).toBe(0);
  });

  it('serves under boardsmith dev', async () => {
    const dev = spawnDev(project, await freePort());
    endsWithTest(dev.child);
    await vi.waitFor(() => expect(dev.output()).toContain('Ready! Press Ctrl+C to stop.'), { timeout: 120_000, interval: 200 });
    dev.child.kill('SIGTERM');
    await dev.ended;
  });

  it('passes boardsmith smoke: keys, touch controls and Action Panel buttons on one page change the state both pages hold, the other page in a host\'s frame (#1928)', async () => {
    const { outcome } = await smokeIn(project);
    expect(outcome.summary).toContain('seat 2 on a desktop, in a host\'s frame');
    expect(outcome.summary).toMatch(/Each of 9 controls .*\[data-bs-control="paint"\], \[data-bs-control="right"\], \[data-bs-control="down"\], \[data-bs-control="up"\], \[data-bs-control="left"\]\.$/);
    expect(outcome.passed).toBe(true);
  });
});
