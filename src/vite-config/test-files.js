// A module of its own, importing nothing, so the CLI can read it without loading vite.

export const SIM_MODE = 'sims';

export const SIM_NAME = '*.sim.{test,spec}.?(c|m)[jt]s?(x)';
export const SIM_FILES = `**/${SIM_NAME}`;
export const SIM_FILE = /\.sim\.(test|spec)\.[cm]?[jt]sx?$/;

export const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

// dist/ holds compiled copies of a game's tests, which Vitest 5 no longer leaves out itself.
export const GAME_EXCLUDES = Object.freeze(['.boardsmith/**', '.worktrees/**', '**/tests/browser/**', '**/dist/**']);

// Copied because the CLI does not load vitest; index.test.ts holds it to the installed vitest.
export const VITEST_EXCLUDES = Object.freeze(['**/node_modules/**', '**/.git/**']);
