import { describe, it, expect, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { devProject, spawnDev } from './dev-project.test-helper.js';
import { freePort } from '../lib/free-port.js';
import { commandBuildDirs } from '../lib/command-build-dirs.test-helper.js';

// Each run bundles the rules. A hang guard, not a budget.
vi.setConfig({ testTimeout: 120_000 });

describe('boardsmith dev that fails during startup (#543)', () => {
  it('removes its build directory when the rules do not load', async () => {
    const cwd = await devProject();
    writeFileSync(join(cwd, 'src', 'rules', 'index.ts'), 'export const game = ;\n');

    const ended = await spawnDev(cwd, await freePort()).ended;

    expect(ended.stuck, ended.output).toBe(false);
    expect(ended.code, ended.output).toBe(1);
    expect(ended.output).toContain("Failed to load this game's rules");
    expect(commandBuildDirs(cwd, 'dev'), `the build directory was left behind:\n${ended.output}`).toEqual([]);
  });

  // Rules run in a worker, which a node flag refused in workers must not stop (#885).
  it('names the line the rules threw at while loading, under node flags a designer may run it with', async () => {
    const cwd = await devProject();
    writeFileSync(join(cwd, 'src', 'rules', 'index.ts'), "throw new Error('rules exploded while loading');\nexport const game = {};\n");

    const nodeFlags = ['--max-old-space-size=4096', '--unhandled-rejections=none'];
    const ended = await spawnDev(cwd, await freePort(), [], nodeFlags).ended;

    expect(ended.stuck, ended.output).toBe(false);
    expect(ended.code, ended.output).toBe(1);
    expect(ended.output).toContain("Failed to load this game's rules: rules exploded while loading");
    expect(ended.output).toMatch(/src[\\/]rules[\\/]index\.ts:1:\d+/);
  });

  it("refuses a firstTurnTip the table page could not show as one line, as build does (#2168)", async () => {
    const cwd = await devProject();
    const config = join(cwd, 'boardsmith.json');
    writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, 'utf8')), firstTurnTip: 'Take a stone.\nThen pass.' }));

    const ended = await spawnDev(cwd, await freePort()).ended;

    expect(ended.stuck, ended.output).toBe(false);
    expect(ended.code, ended.output).toBe(1);
    expect(ended.output).toContain('boardsmith.json "firstTurnTip" must be a single sentence on one line (no line breaks).');
  });

  it('refuses a colorPalette with too few colours to give each seat its own, as build does (#2174)', async () => {
    const cwd = await devProject();
    const config = join(cwd, 'boardsmith.json');
    writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, 'utf8')), colorPalette: [{ id: 'red', label: 'Red', hex: '#b5544e' }] }));

    const ended = await spawnDev(cwd, await freePort()).ended;

    expect(ended.stuck, ended.output).toBe(false);
    expect(ended.code, ended.output).toBe(1);
    expect(ended.output).toContain('boardsmith.json "colorPalette" has 1 colour, but the game seats up to');
  });

  it('refuses a colorPalette for a world, which seats players as they arrive, as build does (#2174)', async () => {
    const cwd = await devProject();
    const config = join(cwd, 'boardsmith.json');
    writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, 'utf8')), backend: 'world', colorPalette: [{ id: 'red', label: 'Red', hex: '#b5544e' }] }));
    writeFileSync(
      join(cwd, 'src', 'rules', 'index.ts'),
      "import { defineSchema, worldRulesFor, value } from '@boardsmith/engine/stepped';\nconst rules = worldRulesFor(defineSchema({ waves: value<number>() }));\nexport const game = rules.world({ name: 'Porch', seats: 2, setup: () => ({ waves: 0 }), moves: { wave: rules.move({ label: 'Wave', who: () => [1, 2] }).apply(({ draft }) => { draft.waves += 1; }) } });\n",
    );

    const ended = await spawnDev(cwd, await freePort()).ended;

    expect(ended.stuck, ended.output).toBe(false);
    expect(ended.code, ended.output).toBe(1);
    expect(ended.output).toContain('boardsmith.json "colorPalette" is for a table game, whose lobby lets each player choose a seat colour; a world has no such choice.');
  });

  it('refuses a colorPalette for a real-time game, whose page never receives a choice, as build does (#2174)', async () => {
    const cwd = await devProject({ realtime: true });
    const config = join(cwd, 'boardsmith.json');
    writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, 'utf8')), colorPalette: [{ id: 'red', label: 'Red', hex: '#b5544e' }] }));

    const ended = await spawnDev(cwd, await freePort()).ended;

    expect(ended.stuck, ended.output).toBe(false);
    expect(ended.code, ended.output).toBe(1);
    expect(ended.output).toContain('boardsmith.json "colorPalette" is for a table game, whose lobby lets each player choose a seat colour; a real-time game has no such choice.');
  });

  it('removes its build directory when --players is outside the game’s seat range', async () => {
    const cwd = await devProject();

    const ended = await spawnDev(cwd, await freePort(), ['--players', '99']).ended;

    expect(ended.stuck, ended.output).toBe(false);
    expect(ended.code, ended.output).toBe(1);
    expect(ended.output).toContain('--players');
    expect(commandBuildDirs(cwd, 'dev'), `the build directory was left behind:\n${ended.output}`).toEqual([]);
  });
});
