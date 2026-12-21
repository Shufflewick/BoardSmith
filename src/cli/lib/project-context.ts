import { styleText } from 'node:util';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export type ProjectContext = 'monorepo' | 'standalone';

const LIBRARY_MARKER = join('src', 'stepped');

export function getProjectContext(cwd: string): ProjectContext {
  // boardsmith.json first: a game may keep its own code under src/stepped (#1732).
  if (existsSync(join(cwd, 'boardsmith.json'))) return 'standalone';
  if (existsSync(join(cwd, LIBRARY_MARKER))) return 'monorepo';

  return 'standalone';
}

function isBoardsmithWorkspace(cwd: string): boolean {
  return existsSync(join(cwd, LIBRARY_MARKER)) || existsSync(join(cwd, 'boardsmith.json'));
}

export function requireBoardsmithWorkspace(cwd: string): void {
  if (isBoardsmithWorkspace(cwd)) return;
  console.error(styleText('red', 'Error: not a BoardSmith workspace'));
  console.error(styleText('dim', 'Run this from a game project (has boardsmith.json) or the BoardSmith repo.'));
  process.exit(1);
}
