import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkGame, playTutorial, replay, type Recording } from '../../next/testing.js';
import type { GameRules } from '../../next/index.js';
import { deriveNextManifest } from '../commands/build.js';
import { loadNextGame } from '../commands/game-runtime.js';
import { MAX_STATE_BYTES } from './bundle-limits.js';
import { withCommandBuildDir, type BuildingCommand } from './command-build-dir.js';
import { projectUiProblem, requireGameProjectManifests, requireProjectUi, resolveRulesDir } from './game-project.js';
import { getProjectContext } from './project-context.js';

export const RECORDINGS_DIR = join('tests', 'recordings');

// The project's game when it is written with boardsmith/next, read from its rules; undefined for any other game, or rules not there to read, which build and validate refuse.
export async function projectNextGame(cwd: string, command: BuildingCommand): Promise<GameRules<unknown> | undefined> {
  return configuredNextGame(cwd, requireGameProjectManifests(cwd).config, command);
}

export async function configuredNextGame(cwd: string, config: { backend?: unknown; paths?: { rules?: string } }, command: BuildingCommand): Promise<GameRules<unknown> | undefined> {
  const rulesPath = resolveRulesDir(cwd, config);
  if (config.backend !== 'table' || !existsSync(join(rulesPath, 'index.ts'))) return undefined;
  return withCommandBuildDir(cwd, command, (tempDir) => loadNextGame(rulesPath, tempDir, getProjectContext(cwd)));
}

// requireProjectUi, except for a boardsmith/next game, whose page build makes around its board.
export async function requireProjectPage(cwd: string, config: { backend?: unknown; paths?: { rules?: string; ui?: string } }, command: BuildingCommand): Promise<void> {
  if (projectUiProblem(cwd, config) === undefined) return;
  if ((await configuredNextGame(cwd, config, command)) === undefined) requireProjectUi(cwd, config);
}

function recordings(cwd: string): string[] {
  try {
    return readdirSync(join(cwd, RECORDINGS_DIR)).filter((file) => file.endsWith('.json')).sort();
  } catch {
    return [];
  }
}

// The checks every boardsmith/next game needs ship here and run from `boardsmith test`, so no game copies them.
export function nextGameChecks(cwd: string, game: GameRules<unknown>): string[] {
  const { config, pkg } = requireGameProjectManifests(cwd);
  deriveNextManifest(config, pkg, game);
  const { positions, largestState } = checkGame(game, { maxStateBytes: MAX_STATE_BYTES });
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
    `Random games reached ${positions} positions with no hidden information leaked; the largest state was ${largestState} of ${MAX_STATE_BYTES} bytes.`,
    replayed.length === 0 ? `No recorded games in ${RECORDINGS_DIR}/.` : `Replayed ${replayed.join(', ')}.`,
    ...(game.tutorial === undefined ? [] : [tutorialPlayed(game, game.tutorial.steps.length)]),
  ];
}

function tutorialPlayed(game: GameRules<unknown>, steps: number): string {
  playTutorial(game);
  return `The tutorial plays through its ${steps} step${steps === 1 ? '' : 's'}.`;
}

export async function projectEngineChecks(cwd: string, command: BuildingCommand): Promise<string[] | undefined> {
  const game = await projectNextGame(cwd, command);
  return game === undefined ? undefined : nextGameChecks(cwd, game);
}
