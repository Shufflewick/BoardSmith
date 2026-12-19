import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { nextGameChecks, projectNextGame } from '../lib/next-game.js';
import { buildProject } from './build.js';
import { nextProject } from './next-project.test-helper.js';
import { validateProject } from './validate.js';

// The project bundles boardsmith/next by path; this links the tests to it, loading nothing (#1415).
import.meta.glob(['../../next/*.ts', '../../next/ui/*.{ts,vue}', '../lib/next-scaffold.ts']);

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

const project = nextProject();
const built = await quietly(() => buildProject(project, {}));
const validated = await quietly(() => validateProject(project, 'boardsmith validate'));
const game = await projectNextGame(project, 'test');

describe('the game `boardsmith init --next` writes', () => {
  it('builds rules and a table page, with a manifest the platform reads as the new engine', () => {
    expect(built.thrown).toBeUndefined();
    const manifest = JSON.parse(readFileSync(join(project, 'dist', 'manifest.json'), 'utf8'));
    expect(manifest).toMatchObject({ displayName: 'Stones', backend: 'table', playerCount: { min: 2, max: 2 } });
    expect(manifest.rulesWire).toBeGreaterThan(0);
  });

  it('validates with no displayName in boardsmith.json, which its rules state', () => {
    expect(validated.thrown).toBeUndefined();
    expect(validated.printed).not.toMatch(/displayName/);
  });

  it("passes the engine's checks of every game", () => {
    expect(nextGameChecks(project, game!)[0]).toBe('The manifest derives from the rules.');
  });
});
