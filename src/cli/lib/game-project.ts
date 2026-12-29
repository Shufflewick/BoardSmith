import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveUserPath } from './user-path.js';
import { resolveRealtimeMode } from './realtime-mode.js';
import type { PlatformTarget } from './publish-api.js';

export interface PlatformIds {
  gameId?: string;
  publisherId?: string;
}

export interface GameProjectConfig {
  name?: string;
  displayName?: string;
  platforms?: Partial<Record<PlatformTarget, PlatformIds>>;
  publisher?: string;
  backend?: unknown;
  paths?: {
    rules?: string;
  };
  [key: string]: unknown;
}

interface GameProjectPackage {
  name?: string;
  version?: string;
  [key: string]: unknown;
}

// Throws rather than exits (#532), so a command run inside another (verify runs validate and build) stops there too.
export function requireGameProject(cwd: string): string {
  const configPath = join(cwd, 'boardsmith.json');
  if (!existsSync(configPath)) {
    throw new Error(
      `${cwd} has no boardsmith.json, so it is not a BoardSmith game project. Run this in the game's directory.`,
    );
  }
  return configPath;
}

export function requireGameProjectManifests(cwd: string): {
  configPath: string;
  config: GameProjectConfig;
  pkg: GameProjectPackage;
} {
  const configPath = requireGameProject(cwd);
  const config: GameProjectConfig = JSON.parse(readFileSync(configPath, 'utf-8'));

  const pkgPath = join(cwd, 'package.json');
  if (!existsSync(pkgPath)) {
    throw new Error(
      'package.json not found.\n' +
        'A BoardSmith game states its version in package.json; a real-time game\'s build reads it from there.',
    );
  }
  const pkg: GameProjectPackage = JSON.parse(readFileSync(pkgPath, 'utf-8'));

  return { configPath, config, pkg };
}

export function resolveRulesDir(cwd: string, config: { paths?: { rules?: string } }): string {
  return config.paths?.rules
    ? resolveUserPath(cwd, config.paths.rules)
    : join(cwd, 'src', 'rules');
}

export function requireRulesIndex(rulesPath: string): string {
  const rulesIndexPath = join(rulesPath, 'index.ts');
  if (!existsSync(rulesIndexPath)) {
    throw new Error(
      `Rules not found at ${rulesIndexPath}.\n` +
        `Make sure ${rulesIndexPath} exists and exports the game, or point "paths.rules" in ` +
        'boardsmith.json at the directory that holds your rules.',
    );
  }
  return rulesIndexPath;
}

// The page a build ships and dev serves, which BoardSmith generates.
export const UI_ENTRY = 'index.html';

// Where a game of any kind default-exports its defineUi, which only a real-time game must have.
export const UI_FILE = 'src/ui/index.ts';

// The browser smoke test `boardsmith smoke` runs for a real-time game.
export const SMOKE_SPEC_PATH = 'tests/browser/smoke.spec.ts';

// A table or world game's page works with no UI of the game's own; a real-time game's needs its board, controls and input.
export function projectUiProblem(cwd: string, config: { backend?: unknown }): string | undefined {
  if (!resolveRealtimeMode(config) || existsSync(join(cwd, UI_FILE))) return undefined;
  return `A real-time game defines its board, controls and input in ${join(cwd, UI_FILE)}, which does not exist. Create it with \`export default defineUi<typeof realtimeGame>({ board, controls, input });\`.`;
}

export function requireProjectUi(cwd: string, config: { backend?: unknown }): void {
  const problem = projectUiProblem(cwd, config);
  if (problem !== undefined) throw new Error(problem);
}
