import { describe, it, expect, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { devProject, spawnDev } from './dev-project.test-helper.js';
import { freePort } from '../lib/free-port.js';
import { commandBuildDirs } from '../lib/command-build-dirs.test-helper.js';

// Each run bundles the rules. A hang guard, not a budget.
vi.setConfig({ testTimeout: 120_000 });

describe('boardsmith dev that fails during startup (#543)', () => {
  it('removes its build directory when the rules do not load', async () => {
    const cwd = await devProject(false);
    writeFileSync(join(cwd, 'src', 'rules', 'index.ts'), 'export const gameDefinition = ;\n');

    const ended = await spawnDev(cwd, await freePort()).ended;

    expect(ended.stuck, ended.output).toBe(false);
    expect(ended.code, ended.output).toBe(1);
    expect(ended.output).toContain("Failed to load this game's rules");
    expect(commandBuildDirs(cwd, 'dev'), `the build directory was left behind:\n${ended.output}`).toEqual([]);
  });

  // Rules run in a worker, which a node flag refused in workers must not stop (#885).
  it('names the line the rules threw at while loading, under node flags a designer may run it with', async () => {
    const cwd = await devProject(false);
    writeFileSync(join(cwd, 'src', 'rules', 'index.ts'), "throw new Error('rules exploded while loading');\nexport const gameDefinition = {};\n");

    const nodeFlags = ['--max-old-space-size=4096', '--unhandled-rejections=none'];
    const ended = await spawnDev(cwd, await freePort(), [], nodeFlags).ended;

    expect(ended.stuck, ended.output).toBe(false);
    expect(ended.code, ended.output).toBe(1);
    expect(ended.output).toContain("Failed to load this game's rules: rules exploded while loading");
    expect(ended.output).toMatch(/src[\\/]rules[\\/]index\.ts:1:\d+/);
  });

  it('removes its build directory when --players is outside the game’s seat range', async () => {
    const cwd = await devProject(false);

    const ended = await spawnDev(cwd, await freePort(), ['--players', '99']).ended;

    expect(ended.stuck, ended.output).toBe(false);
    expect(ended.code, ended.output).toBe(1);
    expect(ended.output).toContain('--players');
    expect(commandBuildDirs(cwd, 'dev'), `the build directory was left behind:\n${ended.output}`).toEqual([]);
  });
});
