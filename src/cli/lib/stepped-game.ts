import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkGame, checkHostedWorld, playLesson, replay, type Recording } from '../../stepped/testing.js';
import type { GameRules } from '../../stepped/index.js';
import { deriveSteppedManifest } from '../commands/build.js';
import { loadSteppedGame } from '../commands/game-runtime.js';
import { MAX_STATE_BYTES } from './bundle-limits.js';
import { withCommandBuildDir, type BuildingCommand } from './command-build-dir.js';
import { requireGameProjectManifests, requireRulesIndex, resolveRulesDir } from './game-project.js';
import { resolveRealtimeMode } from './realtime-mode.js';
import { getProjectContext } from './project-context.js';

export const RECORDINGS_DIR = join('tests', 'recordings');

// The project's game, read from its rules; undefined for a real-time game, which has none.
export async function projectSteppedGame(cwd: string, command: BuildingCommand): Promise<GameRules<unknown> | undefined> {
  const { config } = requireGameProjectManifests(cwd);
  return resolveRealtimeMode(config) ? undefined : configuredSteppedGame(cwd, config, command);
}

export async function configuredSteppedGame(cwd: string, config: { paths?: { rules?: string } }, command: BuildingCommand): Promise<GameRules<unknown>> {
  return withCommandBuildDir(cwd, command, (tempDir) => steppedGameIn(cwd, config, tempDir));
}

// For a caller that owns tempDir's removal, as dev does through its holdings.
export async function steppedGameIn(cwd: string, config: { paths?: { rules?: string } }, tempDir: string): Promise<GameRules<unknown>> {
  const rulesPath = resolveRulesDir(cwd, config);
  requireRulesIndex(rulesPath);
  return loadSteppedGame(rulesPath, tempDir, getProjectContext(cwd));
}

function recordings(cwd: string): string[] {
  try {
    return readdirSync(join(cwd, RECORDINGS_DIR)).filter((file) => file.endsWith('.json')).sort();
  } catch {
    return [];
  }
}

// The checks every @boardsmith/engine/stepped game needs ship here and run from `boardsmith test`, so no game copies them.
export function steppedGameChecks(cwd: string, game: GameRules<unknown>): string[] {
  deriveSteppedManifest(requireGameProjectManifests(cwd).config, game);
  const played = game.world === true ? worldPlayed(game) : gamesPlayed(game);
  const replayed = recordings(cwd).map((file) => {
    const path = join(RECORDINGS_DIR, file);
    try {
      replay(game, JSON.parse(readFileSync(join(cwd, path), 'utf8')) as Recording);
    } catch (error) {
      throw new Error(`${path}: ${(error as Error).message}`);
    }
    return path;
  });
  return [
    'The manifest derives from the rules.',
    played,
    replayed.length === 0 ? `No recorded games in ${RECORDINGS_DIR}/.` : `Replayed ${replayed.join(', ')}.`,
    ...(game.tutorial === undefined ? [] : [lessonsPlayed(game, game.tutorial.lessons.map(({ id }) => id))]),
  ];
}

function gamesPlayed(game: GameRules<unknown>): string {
  const { positions, largestState } = checkGame(game, { maxStateBytes: MAX_STATE_BYTES });
  return `Random games reached ${positions} positions with no hidden information leaked; the largest state was ${largestState} of ${MAX_STATE_BYTES} bytes.`;
}

function worldPlayed(game: GameRules<unknown>): string {
  const { positions } = checkHostedWorld(game);
  return `Random moves in a hosted world reached ${positions} positions, each loading only what it reached, with no hidden information leaked.`;
}

function lessonsPlayed(game: GameRules<unknown>, lessons: readonly string[]): string {
  for (const id of lessons) playLesson(game, id);
  return lessons.length === 1 ? 'The tutorial’s lesson starts and plays through its steps.' : `The tutorial’s ${lessons.length} lessons start and play through their steps.`;
}

export async function projectEngineChecks(cwd: string, command: BuildingCommand): Promise<string[] | undefined> {
  const game = await projectSteppedGame(cwd, command);
  return game === undefined ? undefined : steppedGameChecks(cwd, game);
}
