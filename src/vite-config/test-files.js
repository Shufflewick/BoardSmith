// A module of its own, importing nothing, so the CLI can read it without loading vite.

export const SIM_MODE = 'sims';

export const SIM_FILES = '**/*.sim.{test,spec}.?(c|m)[jt]s?(x)';
export const UNIT_FILES = '**/!(*.sim.{test,spec}.?(c|m)[jt]s?(x))*.{test,spec}.?(c|m)[jt]s?(x)';
export const SIM_FILE = /\.sim\.(test|spec)\.[cm]?[jt]sx?$/;

export const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

export const GAME_EXCLUDES = Object.freeze(['.boardsmith/**', '.worktrees/**', '**/tests/browser/**']);

// Copied because the CLI does not load vitest; index.test.ts holds it to the installed vitest.
export const VITEST_EXCLUDES = Object.freeze([
  '**/node_modules/**',
  '**/dist/**',
  '**/cypress/**',
  '**/.{idea,git,cache,output,temp}/**',
  '**/{karma,rollup,webpack,vite,vitest,jest,ava,babel,nyc,cypress,tsup,build,eslint,prettier}.config.*',
]);
