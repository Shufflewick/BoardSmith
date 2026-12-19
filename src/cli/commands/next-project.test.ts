import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { nextGameChecks, projectNextGame } from '../lib/next-game.js';
import { buildProject } from './build.js';
import { nextProject } from './next-project.test-helper.js';
import { validateProject } from './validate.js';
import { VERIFY_CHECKS } from './verify.js';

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

// A small world on the same scaffold, with "backend": "world": each room is a partition seen by whoever stands in it.
const WORLD_RULES = `import { defineSchema, piece, rulesFor, value, zone } from 'boardsmith/next';

const schema = defineSchema({
  standing: value<Record<string, string>>(),
  rooms: zone(piece({ seenBy: value<number[]>(), exits: value<string[]>() }), { see: 'each' }),
});
const rules = rulesFor(schema);
const seats = () => [1, 2, 3];

const walk = rules
  .move({ label: 'Walk', who: seats })
  .choose('to', ({ state, seat }) => state.rooms[state.standing[seat]!]!.exits)
  .apply(({ draft, seat, picks }) => {
    const from = draft.rooms[draft.standing[seat]!]!;
    from.seenBy = from.seenBy.filter((other) => other !== seat);
    draft.rooms[picks.to]!.seenBy = [...draft.rooms[picks.to]!.seenBy, seat];
    draft.standing[seat] = picks.to;
  });

export const game = rules.world({
  name: 'Two Rooms',
  seats: 3,
  setup: () => ({
    standing: { 1: 'hall', 2: 'hall', 3: 'hall' },
    rooms: { hall: { seenBy: [1, 2, 3], exits: ['yard'] }, yard: { seenBy: [], exits: ['hall'] } },
  }),
  moves: { walk },
});
`;
const WORLD_TEST = `import { describe, expect, it } from 'vitest';
import { world } from 'boardsmith/next/testing';
import { game } from '../src/rules/index.js';

describe('the world', () => {
  it('walks a seat into the yard', () => {
    const played = world(game);
    played.play(1, 'walk', { to: 'yard' });
    expect(played.partitions['standing']).toMatchObject({ 1: 'yard' });
  });
});
`;
const worldProject = nextProject({ 'src/rules/index.ts': WORLD_RULES, 'tests/game.test.ts': WORLD_TEST });
writeFileSync(join(worldProject, 'boardsmith.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(worldProject, 'boardsmith.json'), 'utf8')), backend: 'world' }));
const worldBuilt = await quietly(() => buildProject(worldProject, {}));
const worldValidated = await quietly(() => validateProject(worldProject, 'boardsmith validate'));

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

  it('names rules that do not load, not checks of another engine', async () => {
    const broken = nextProject({ 'src/rules/index.ts': "throw new Error('rules exploded while loading');\nexport const game = {};\n" });
    const { thrown, printed } = await quietly(() => validateProject(broken, 'boardsmith validate'));
    expect(thrown).toBeDefined();
    expect(printed).toContain('rules exploded while loading');
    expect(printed).not.toMatch(/displayName|game\.ts/);
  });

  it("passes verify's build check with a module of its own under src/ui, which an old-engine page would need index.html for", async () => {
    const withHelper = nextProject({ 'src/ui/index.ts': 'export const squares = 9;\n' });
    const outcome = await VERIFY_CHECKS.build({ projectDir: withHelper } as Parameters<typeof VERIFY_CHECKS.build>[0]);
    expect(outcome).toMatchObject({ passed: true });
    expect(outcome.skipped).toBeUndefined();
  });

  it("passes the engine's checks of every game", () => {
    expect(nextGameChecks(project, game!)[0]).toBe('The manifest derives from the rules.');
  });

  it('builds, validates and passes the engine\'s checks as a world when it declares "backend": "world"', async () => {
    expect(worldBuilt.thrown).toBeUndefined();
    expect(JSON.parse(readFileSync(join(worldProject, 'dist', 'manifest.json'), 'utf8'))).toMatchObject({ displayName: 'Two Rooms', backend: 'world', world: { maxPlayers: 3 } });
    expect(worldValidated.thrown).toBeUndefined();
    expect(worldValidated.printed).toContain("boardsmith test     - Run its tests and the engine's checks");
    expect(worldValidated.printed).not.toMatch(/durable local store|Flow steps/);
    const outcome = await VERIFY_CHECKS.build({ projectDir: worldProject } as Parameters<typeof VERIFY_CHECKS.build>[0]);
    expect(outcome).toMatchObject({ passed: true });
    expect(nextGameChecks(worldProject, (await projectNextGame(worldProject, 'test'))!)[1]).toMatch(/^Random moves in a hosted world/);
  });
});
