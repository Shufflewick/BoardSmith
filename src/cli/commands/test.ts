import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { styleText } from 'node:util';
import { getProjectContext } from '../lib/project-context.js';
import { runTool } from '../lib/run-tool.js';
import { keepTestRecord, runVitestRecorded } from '../lib/vitest-run.js';
import { withCommandBuildDir } from '../lib/command-build-dir.js';
import { requireGameProject } from '../lib/game-project.js';
import { gameTestRunProblem } from '../lib/test-run-scope.js';
import { projectEngineChecks } from '../lib/stepped-game.js';
import { runTypecheck } from './typecheck.js';
import { projectGitNames } from '../lib/git-output.js';
import { SIM_FILE, SIM_MODE } from '../../vite-config/test-files.js';

export const BROWSER_SUITE_CONFIG = 'vitest.browser.config.ts';

interface TestOptions {
  watch?: boolean;
  browser?: boolean;
  sims?: boolean;
  coverage?: boolean;
  changed?: string;
}

export async function testCommand(patterns: string[], options: TestOptions): Promise<void> {
  const cwd = process.cwd();
  const context = getProjectContext(cwd);
  refuseChangedWithAnotherSelection(patterns, options);

  if (context === 'standalone') {
    await refuseGameProjectThatCannotRun(cwd, options);
  } else if (options.sims) {
    throw new Error("--sims runs a game's sims (*.sim.test.ts), and BoardSmith's own repository has none. Run it in a game project.");
  } else {
    await typecheckFirst(cwd, options);
  }

  const label = context === 'monorepo' ? 'BoardSmith' : 'game';
  console.log(styleText('cyan', `\nRunning ${label} tests...\n`));

  const args = vitestArgs(patterns, options);

  if (options.watch) {
    process.exit(await runTool('vitest', ['watch', ...args], { cwd }));
  }

  const run = await withCommandBuildDir(cwd, 'test', async (recordDir) => {
    const recorded = await runVitestRecorded(args, cwd, recordDir);
    if (recorded.verdict !== undefined) keepTestRecord(recordDir, cwd);
    return recorded;
  });
  if (run.verdict !== undefined) {
    fail(run.verdict, run.code !== null && run.code !== 0 ? run.code : 1);
  }

  if (context === 'standalone') await runEngineChecks(cwd, patterns, options);
  await reportPassed(cwd, patterns, run.progress.files, options);
}

// A whole run of a @boardsmith/engine/stepped game's tests also runs the checks every such game needs, which ship here rather than in each game.
async function runEngineChecks(cwd: string, patterns: readonly string[], options: TestOptions): Promise<void> {
  if (patterns.length > 0 || options.sims || options.changed !== undefined) return;
  let passed: string[] | undefined;
  try {
    passed = await projectEngineChecks(cwd, 'test');
  } catch (error) {
    fail(`The engine's checks of this game failed: ${(error as Error).message}`, 1);
  }
  for (const line of passed ?? []) console.log(styleText('green', `  ${line}`));
}

async function reportPassed(cwd: string, patterns: readonly string[], files: string[] | undefined, options: TestOptions): Promise<void> {
  if (files?.length === 0 && options.changed !== undefined) {
    explainNoRelatedTests(cwd, await changedFiles(cwd, options.changed), options.changed);
  } else if (files?.length === 0) {
    const noSims = options.sims && patterns.length === 0;
    console.log(styleText('green', noSims ? '\nThis game has no sims (*.sim.test.ts), so there was nothing to run.\n' : '\nNo test file matched, so no test ran.\n'));
  } else {
    console.log(styleText('green', '\nAll tests passed!\n'));
  }
}

function refuseChangedWithAnotherSelection(patterns: string[], options: TestOptions): void {
  if (options.changed !== undefined && (options.sims || options.browser || options.watch || patterns.length > 0)) {
    throw new Error('--changed picks the tests to run from the change, so it cannot be combined with --sims, --browser, --watch or file patterns.');
  }
}

// Mirrors vitest's own --changed list; --no-renames makes a renamed test show as a delete and an add.
async function changedFiles(cwd: string, base: string): Promise<string[]> {
  const lists = await Promise.all([
    projectGitNames(cwd, ['diff', '--name-only', '--no-renames', '--relative', `${base}...HEAD`]),
    projectGitNames(cwd, ['diff', '--name-only', '--no-renames', '--relative', '--cached']),
    projectGitNames(cwd, ['ls-files', '--others', '--modified', '--exclude-standard']),
  ]);
  return [...new Set(lists.flat())];
}

function explainNoRelatedTests(cwd: string, changed: string[], base: string): void {
  if (changed.length === 0) {
    fail(`Nothing changed since the merge base with ${base}, so there is no change to test. Pass the ref the work started from, such as main from a work branch.`, 1);
  }
  const why = (file: string): string => {
    if (!existsSync(join(cwd, file))) return 'deleted or renamed by this change';
    if (SIM_FILE.test(file)) return 'a sim, which runs only under `boardsmith test --sims`';
    if (!file.startsWith('src/')) return 'outside src/, so no unit test has to import it';
    return 'no unit test imports it, so no test checks it';
  };
  console.log(
    styleText(
      'green',
      [`\nNo unit test is related to this change since its merge base with ${base}:`, ...changed.map((file) => `  ${file}: ${why(file)}`), ''].join('\n'),
    ),
  );
}

function vitestArgs(patterns: string[], options: TestOptions): string[] {
  const args: string[] = [];
  if (options.browser) args.push('--config', BROWSER_SUITE_CONFIG);
  if (options.sims) args.push('--mode', SIM_MODE);
  // A file named that is not there still fails.
  if (options.sims && patterns.length === 0) args.push('--passWithNoTests');
  if (options.coverage) args.push('--coverage');
  // passWithNoTests: a run of no test is judged by explainNoRelatedTests, which names the files.
  if (options.changed !== undefined) args.push('--changed', options.changed, '--passWithNoTests');
  return [...args, ...patterns];
}

// --browser skips the type check because the merge runs it after its typecheck check on the same commit.
async function typecheckFirst(cwd: string, options: TestOptions): Promise<void> {
  if (options.browser) return;
  const typecheck = await runTypecheck(cwd);
  if (typecheck !== 0) {
    fail(
      `The type check failed (vue-tsc exited with code ${typecheck}), so no test ran. ` +
        "Its errors are above; run 'boardsmith typecheck' to see them again.",
      typecheck,
    );
  }
}

function fail(verdict: string, code: number): never {
  console.error(styleText('red', `\n${verdict}\n`));
  process.exit(code);
}

async function refuseGameProjectThatCannotRun(cwd: string, options: TestOptions): Promise<void> {
  requireGameProject(cwd);

  if (options.browser) {
    throw new Error(
      "--browser runs BoardSmith's own browser regressions, and a game has none. " +
        'To open this game in a browser, run `boardsmith dev`.',
    );
  }

  const problem = await gameTestRunProblem(cwd);
  if (problem !== undefined) {
    console.error(styleText('red', problem));
    process.exit(1);
  }
}
