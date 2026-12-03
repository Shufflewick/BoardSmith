import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveUserPath } from './user-path.js';
import { resolveRealtimeMode, resolveWorldMode } from './world-project.js';
import { SMOKE_SPEC_PATH } from '../../testing/browser-smoke-verdict.js';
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
    ui?: string;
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
        'A BoardSmith game states its version in package.json, and the build reads it from there.',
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
        `Make sure ${rulesIndexPath} exists and exports gameDefinition, or point "paths.rules" in ` +
        'boardsmith.json at the directory that holds your rules.',
    );
  }
  return rulesIndexPath;
}

export const TABLE_UI_ENTRY = 'index.html';

// index.html must stay first: tableUiState reads files[0] to tell present from broken.
export const TABLE_UI_PATHS = [
  TABLE_UI_ENTRY,
  'src/main.ts',
  'src/ui/index.ts',
  'src/ui/uis.ts',
  'src/ui/App.vue',
  'src/ui/components/GameTable.vue',
  'tests/a11y.example.test.ts',
  SMOKE_SPEC_PATH,
] as const;

export type TableUiState = { state: 'none' } | { state: 'present' | 'broken'; files: string[] };

export function tableUiState(cwd: string): TableUiState {
  const files = TABLE_UI_PATHS.filter((path) => existsSync(join(cwd, path)));
  if (files.length === 0) return { state: 'none' };
  return { state: files[0] === TABLE_UI_ENTRY ? 'present' : 'broken', files };
}

// dev, build and validate all read a real-time game's page from here, and its imports reach the rules entry's realtimeGame.
export function realtimePagePath(cwd: string, config: { paths?: { ui?: string } }): string {
  return join(config.paths?.ui ? resolveUserPath(cwd, config.paths.ui) : cwd, TABLE_UI_ENTRY);
}

export function projectUiProblem(
  cwd: string,
  config: { backend?: unknown; paths?: { ui?: string } },
): { state: 'none' | 'broken'; problem: string } | undefined {
  if (resolveWorldMode(config)) return undefined;
  if (resolveRealtimeMode(config)) {
    const page = realtimePagePath(cwd, config);
    if (existsSync(page)) return undefined;
    return {
      state: 'broken',
      problem: `A real-time game's page is ${page}, which does not exist. Create it, or point "paths.ui" in boardsmith.json at the directory that holds its index.html.`,
    };
  }
  const ui = tableUiState(cwd);
  if (ui.state === 'none') return { state: 'none', problem: 'This project has no UI yet. Run `boardsmith add-ui`.' };
  if (ui.state === 'present') return undefined;
  return {
    state: 'broken',
    problem:
      `${TABLE_UI_ENTRY} is missing, but this project has UI files (${ui.files.join(', ')}); ` +
      `restore ${TABLE_UI_ENTRY}, or remove them and run \`boardsmith add-ui\`.`,
  };
}

export function requireProjectUi(cwd: string, config: { backend?: unknown; paths?: { ui?: string } }): void {
  const ui = projectUiProblem(cwd, config);
  if (ui !== undefined) throw new Error(ui.problem);
}
