import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { steppedGameChecks, projectSteppedGame } from '../lib/stepped-game.js';
import { buildProject } from './build.js';
import { steppedProject } from './stepped-project.test-helper.js';
import { validateCommand, validateProject } from './validate.js';
import { VERIFY_CHECKS } from './verify.js';

// The project bundles @boardsmith/engine/stepped by path; this links the tests to it, loading nothing (#1415).
import.meta.glob(['../../stepped/*.ts', '../../stepped/ui/*.{ts,vue}', '../lib/stepped-scaffold.ts']);

// Each validate type-checks the project and each build runs Vite. A hang guard, not a budget.
vi.setConfig({ testTimeout: 240_000 });

async function quietly(run: () => Promise<unknown>): Promise<{ thrown: unknown; printed: string }> {
  const printed: string[] = [];
  const keep = (line?: unknown) => void printed.push(stripVTControlCharacters(String(line)));
  const log = vi.spyOn(console, 'log').mockImplementation(keep);
  const error = vi.spyOn(console, 'error').mockImplementation(keep);
  const nodeEnv = process.env.NODE_ENV;
  try {
    await run();
    return { thrown: undefined, printed: printed.join('\n') };
  } catch (thrown) {
    return { thrown, printed: printed.join('\n') };
  } finally {
    log.mockRestore();
    error.mockRestore();
    process.env.NODE_ENV = nodeEnv;
  }
}

const project = steppedProject();
const built = await quietly(() => buildProject(project, {}));
const validated = await quietly(() => validateProject(project, 'boardsmith validate'));
const game = await projectSteppedGame(project, 'test');

const worldProject = steppedProject({}, 'world');
const worldBuilt = await quietly(() => buildProject(worldProject, {}));
// The command itself, which adds the next steps for its kind of game.
const cwd = vi.spyOn(process, 'cwd').mockReturnValue(worldProject);
const worldValidated = await quietly(validateCommand);
cwd.mockRestore();

describe('the game `boardsmith init` writes', () => {
  it('builds rules and a table page, with a manifest the platform reads as the new engine', () => {
    expect(built.thrown).toBeUndefined();
    const manifest = JSON.parse(readFileSync(join(project, 'dist', 'boardsmith.json'), 'utf8'));
    expect(manifest).toMatchObject({ displayName: 'Stones', backend: 'table', playerCount: { min: 2, max: 2 } });
    expect(manifest.rulesWire).toBeGreaterThan(0);
  });

  it('validates with no displayName in boardsmith.json, which its rules state', () => {
    expect(validated.thrown).toBeUndefined();
    expect(validated.printed).not.toMatch(/displayName/);
  });

  it('names rules that do not load, not checks of another engine', async () => {
    const broken = steppedProject({ 'src/rules/index.ts': "throw new Error('rules exploded while loading');\nexport const game = {};\n" });
    const { thrown, printed } = await quietly(() => validateProject(broken, 'boardsmith validate'));
    expect(thrown).toBeDefined();
    expect(printed).toContain('rules exploded while loading');
    expect(printed).not.toMatch(/displayName|game\.ts/);
  });

  it("passes verify's build check with a module of its own under src/ui", async () => {
    const withHelper = steppedProject({ 'src/ui/index.ts': 'export const squares = 9;\n' });
    const outcome = await VERIFY_CHECKS.build({ projectDir: withHelper } as Parameters<typeof VERIFY_CHECKS.build>[0]);
    expect(outcome).toMatchObject({ passed: true });
  });

  it("passes the engine's checks of every game", () => {
    expect(steppedGameChecks(project, game!)[0]).toBe('The manifest derives from the rules.');
  });

  it("builds, validates and passes the engine's checks as the world `--world` writes", async () => {
    expect(worldBuilt.thrown).toBeUndefined();
    expect(JSON.parse(readFileSync(join(worldProject, 'dist', 'boardsmith.json'), 'utf8'))).toMatchObject({ displayName: 'Stones', backend: 'world', world: { maxPlayers: 8 } });
    expect(worldValidated.thrown).toBeUndefined();
    expect(worldValidated.printed).toContain("boardsmith test     - Run its tests and the engine's checks");
    expect(worldValidated.printed).not.toMatch(/durable local store|Flow steps/);
    const outcome = await VERIFY_CHECKS.build({ projectDir: worldProject } as Parameters<typeof VERIFY_CHECKS.build>[0]);
    expect(outcome).toMatchObject({ passed: true });
    expect(steppedGameChecks(worldProject, (await projectSteppedGame(worldProject, 'test'))!)[1]).toMatch(/^Random moves in a hosted world/);
  });
});
