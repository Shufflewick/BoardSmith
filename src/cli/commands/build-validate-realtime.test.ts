import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { REALTIME_PROTOCOL_VERSION } from '../../realtime/protocol.js';
import { PAGE_FORMAT_VERSION } from '../../ui/host/format.js';
import { bundleDigest, readDistDir } from '../lib/zip.js';
import { buildProject } from './build.js';
import { validateProject } from './validate.js';
import { realtimeProject, SHOVE_RULES } from './realtime-project.test-helper.js';

// Each validate type-checks the project and each build runs Vite. A hang guard, not a budget.
vi.setConfig({ testTimeout: 240_000 });

async function quietly(run: () => Promise<void>): Promise<{ thrown: unknown; printed: string }> {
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

function withRules(from: string, to: string): string {
  if (!SHOVE_RULES.includes(from)) throw new Error(`The shove rules no longer contain ${JSON.stringify(from)}, so this test cannot break them there.`);
  return SHOVE_RULES.replace(from, to);
}

const project = realtimeProject();
const firstBuild = await quietly(() => buildProject(project, {}));
const secondBuild = await quietly(() => buildProject(project, {}));
const validated = await quietly(() => validateProject(project, 'boardsmith validate'));
// Each bot walks its pawn down, so validate plays it with a bot at every seat.
const BOT_RULE = "  outcome: () => null,\n  botInput: (state, { seat }) => (state.pawns[seat - 1].y < 7 ? { move: 'down' } : null),";
const botProject = realtimeProject(withRules('  outcome: () => null,', BOT_RULE));
const botBuild = await quietly(() => buildProject(botProject, {}));
const botValidated = await quietly(() => validateProject(botProject, 'boardsmith validate'));

describe('a real-time game through build and validate', () => {
  it('builds twice in a row, the second over the first build\'s output', () => {
    expect(firstBuild.thrown).toBeUndefined();
    expect(secondBuild.thrown).toBeUndefined();
  });

  it('writes a manifest with the real-time backend, the game\'s own seat range and the real-time capabilities', () => {
    const manifest = JSON.parse(readFileSync(join(project, 'dist', 'boardsmith.json'), 'utf-8'));
    expect(manifest).toMatchObject({
      backend: 'realtime',
      playerCount: { min: 1, max: 4 },
      capabilities: { table: false, world: false, undo: false, spectators: true, bots: false, crossSessionState: false, timedSteps: false },
    });
    // A real-time page speaks REALTIME_PROTOCOL_VERSION, never the table and world protocol (#1946, #1999).
    expect(manifest.realtimeProtocol).toBe(REALTIME_PROTOCOL_VERSION);
    expect(manifest.pageFormat).toBe(PAGE_FORMAT_VERSION);
    expect(manifest).not.toHaveProperty('platformProtocol');
    // It has no rules bundle for a host to run, so it makes no claim about one (#2016).
    expect(manifest).not.toHaveProperty('moduleState');
  });

  it('bundles the page with the simulation and no server rules, which verify and publish can hash', () => {
    const files = readDistDir(join(project, 'dist'));
    expect(files.has('index.html')).toBe(true);
    expect(files.has('rules.js')).toBe(false);
    const page = [...files].filter(([path]) => path.endsWith('.js')).map(([, bytes]) => Buffer.from(bytes).toString('utf-8')).join('\n');
    expect(page).toContain('Cannot play this match at');
    expect(bundleDigest(readDistDir(join(project, 'dist')))).toBe(bundleDigest(files));
  });

  it('validates, playing the game twice from one seed', () => {
    expect(validated.thrown).toBeUndefined();
    expect(validated.printed).toMatch(/Real-time smoke check: PASS/);
    expect(validated.printed).toMatch(/Real-time game declaration: PASS/);
  });

  it('publishes bots for a game with botInput, and validates it with a bot at every seat', () => {
    expect(botBuild.thrown).toBeUndefined();
    expect(JSON.parse(readFileSync(join(botProject, 'dist', 'boardsmith.json'), 'utf-8')).capabilities).toMatchObject({ bots: true });
    expect(botValidated.thrown).toBeUndefined();
    expect(botValidated.printed).toMatch(/Real-time smoke check: PASS/);
  });

  it('fails a game whose botInput can give a fraction, as it would its step', async () => {
    const fractional = realtimeProject(withRules('  outcome: () => null,', BOT_RULE.replace('y < 7', 'y / 2 < 3')));
    const result = await quietly(() => validateProject(fractional, 'boardsmith validate'));
    expect(result.thrown).toBeInstanceOf(Error);
    expect(result.printed).toContain('`/` can give a fraction, and real-time game rules use whole numbers only.');
  });

  it('fails a game whose step can give a fraction, naming the whole-number rule', async () => {
    const fractional = realtimeProject(withRules('stun: Math.max(0, pawn.stun - 1),', 'stun: pawn.stun / 2,'));
    const result = await quietly(() => validateProject(fractional, 'boardsmith validate'));
    expect(result.thrown).toBeInstanceOf(Error);
    expect(result.printed).toContain('`/` can give a fraction, and real-time game rules use whole numbers only.');
  });

  it('fails a game whose step reads Math.random', async () => {
    const random = realtimeProject(withRules('const pawns = [...state.pawns];', 'const pawns = Math.random() < 2 ? [...state.pawns] : [];'));
    const result = await quietly(() => validateProject(random, 'boardsmith validate'));
    expect(result.thrown).toBeInstanceOf(Error);
    expect(result.printed).toContain('Math.random() is not allowed in game rules.');
  });
});
