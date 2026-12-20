// The in-browser smoke playthrough is left out: it can run for most of an hour, so it runs only on request (#1790).
import { execFile } from 'node:child_process';
import { existsSync, promises as fs, readFileSync } from 'node:fs';
import { join, resolve as pathResolve } from 'node:path';
import { posixRelative } from '../lib/posix-path.js';
import { promisify, styleText } from 'node:util';
import { boardsmithPackageRoot } from '../lib/boardsmith-version.js';
import { chunkBeforeSpec, chunkVerifyBase, commitName, preSpecCodeChanges } from '../lib/chunk-commits.js';
import { gitNames, gitOutput as git, gitSucceeds } from '../lib/git-output.js';
import { captureExecutionContext, executionContextChange } from '../lib/execution-context.js';
import { withCommandBuildDir } from '../lib/command-build-dir.js';
import { projectUiProblem, requireGameProject } from '../lib/game-project.js';
import { chunkMdPath } from '../lib/project-paths.js';
import { gameTestRunProblem } from '../lib/test-run-scope.js';
import { projectEngineChecks, projectNextGame } from '../lib/next-game.js';
import { keepTestRecord, runVitestRecorded } from '../lib/vitest-run.js';
import {
  VERIFY_CHECK_NAMES,
  CHUNK_VERIFY_CHECK_NAMES,
  type VerifyCheckName,
  type VerifyCheckOutcome,
  type VerifyCheckResult,
  type VerifyResult,
  buildVerifyResult,
  checkoutState,
  currentBoardsmithCommit,
  readVerifyResult,
  resultProblem,
  verifiedProblem,
  writeVerifyResult,
} from '../lib/verify-result.js';
import { isChunkCode, isSimFile, isTestFile, parseSpecManifest, undispatchedVerbs } from './test-step-check.js';
import { DISPATCH_FORMS } from './test-step-ast.js';
import { type TypeCheckRun, typeCheckProject, validateProject } from './validate.js';
import { readIfExists } from '../lib/read-if-exists.js';
import { bundleDigest, readDistDir } from '../lib/zip.js';
import { projectDirOption } from '../lib/user-path.js';

const short = (commit: string) => commit.slice(0, 12);

// The merge base, not the ref, so commits main gained after this work started are not counted as this work's.
export async function resolveBase(projectDir: string, ref: string | undefined): Promise<{ ref: string; commit: string }> {
  let name = ref;
  if (name === undefined) {
    for (const candidate of ['main', 'master']) {
      const found = await git(projectDir, ['rev-parse', '--verify', '--quiet', `refs/heads/${candidate}`]).catch(() => '');
      if (found.trim() !== '') {
        name = candidate;
        break;
      }
    }
    if (name === undefined) {
      throw new Error(
        'This repository has no main or master branch to measure the change from. ' +
          'Pass --base <git-ref>: the branch or commit this work started from.',
      );
    }
  }
  try {
    const commit = (await git(projectDir, ['merge-base', `${name}^{commit}`, 'HEAD'])).trim();
    return { ref: name, commit };
  } catch {
    throw new Error(
      `--base ${name} does not name a commit that shares history with HEAD in this repository. ` +
        'Pass the branch or commit this work started from, e.g. --base main.',
    );
  }
}

async function runBase(projectDir: string, options: { base?: string; chunk?: string }): Promise<{ ref: string; commit: string }> {
  if (options.chunk === undefined) return resolveBase(projectDir, options.base);
  if (options.base !== undefined) {
    throw new Error(
      `--chunk ${options.chunk} measures the change from where the chunk's work started, so --base does not apply. ` +
        'Pass one of them.',
    );
  }
  return { ref: `base of chunk-${options.chunk}`, commit: await chunkVerifyBase(projectDir, options.chunk) };
}

interface ChangedSince {
  files: string[];
  code: Map<string, Set<number>>;
}

function hunkLines(line: string): number[] | undefined {
  const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
  if (!hunk) return undefined;
  const start = Number(hunk[1]);
  const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
  return Array.from({ length: count }, (_, i) => start + i);
}

function addedLines(diff: string): Set<number> {
  return new Set(diff.split('\n').flatMap((line) => hunkLines(line) ?? []));
}

export async function changedSince(projectDir: string, baseCommit: string): Promise<ChangedSince> {
  // NUL-separated names are never quoted, so a name with a space, quote or backslash survives (#834).
  const status = (await git(projectDir, ['diff', '--relative', '--name-status', '-z', baseCommit, '--'])).split('\0').filter(Boolean);
  const untracked = await gitNames(projectDir, ['ls-files', '--others', '--exclude-standard']);

  const sources = new Map<string, string[]>();
  for (let i = 0; i < status.length; ) {
    const width = /^[RC]/.test(status[i]) ? 2 : 1;
    const paths = status.slice(i + 1, i + 1 + width);
    sources.set(paths[width - 1], paths);
    i += 1 + width;
  }
  const added = new Map<string, Set<number>>();
  for (const [path, paths] of sources) {
    if (!isChunkCode(path)) continue;
    const diff = await git(projectDir, ['--literal-pathspecs', 'diff', '--relative', '--no-color', '--no-ext-diff', '-U0', baseCommit, '--', ...paths]);
    added.set(path, addedLines(diff));
  }
  for (const path of untracked) {
    const text = await fs.readFile(join(projectDir, path), 'utf-8');
    added.set(path, new Set(text.replace(/\n$/, '').split('\n').map((_, i) => i + 1)));
  }
  const files = [...new Set([...sources.keys(), ...untracked])].sort();
  const code = new Map(
    [...added]
      .filter(([path, lines]) => isChunkCode(path) && lines.size > 0)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  return { files, code };
}

interface VerifyContext {
  projectDir: string;
  base: { ref: string; commit: string };
  chunk?: string;
  changed: ChangedSince;
  log: (line: string) => void;
  typeCheck: () => Promise<TypeCheckRun>;
}

type CheckRunner = (ctx: VerifyContext) => Promise<VerifyCheckOutcome>;

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

interface VitestJsonReport {
  numTotalTests: number;
  numPassedTests: number;
  numFailedTests: number;
  numPendingTests: number;
  numTodoTests: number;
  testResults: Array<{ name: string; status: string }>;
}

function whereTestsFailed(failing: string[], changed: ReadonlySet<string>): string {
  const outside = failing.filter((f) => !changed.has(f));
  const inside = failing.filter((f) => changed.has(f));
  const files = (list: string[]) => `${list.length === 1 ? 'a file' : 'files'} you ${list === outside ? 'did not change' : 'changed'}: ${list.join(', ')}`;
  if (inside.length === 0) return files(outside);
  if (outside.length === 0) return files(inside);
  return `${files(outside)}; and in ${files(inside)}`;
}

async function suiteCannotRun(dir: string): Promise<VerifyCheckOutcome | undefined> {
  const problem = await gameTestRunProblem(dir);
  return problem === undefined ? undefined : { passed: false, summary: problem, next: 'Then run `boardsmith verify` again.' };
}

async function readJsonReport(path: string): Promise<VitestJsonReport | undefined> {
  const text = await readIfExists(path, (p) => fs.readFile(p, 'utf-8'));
  try {
    return text === undefined ? undefined : (JSON.parse(text) as VitestJsonReport);
  } catch {
    return undefined; // A report cut short says no more than none: the verdict comes from vitest's own.
  }
}

function suiteCounts(report: VitestJsonReport): Record<string, number> {
  return {
    files: report.testResults.length,
    tests: report.numTotalTests,
    passed: report.numPassedTests,
    failed: report.numFailedTests,
    skipped: report.numPendingTests + report.numTodoTests,
  };
}

function failedSuite(report: VitestJsonReport, failing: string[], changed: ReadonlySet<string>, suite: string): VerifyCheckOutcome {
  const tests = report.numFailedTests;
  const what = tests > 0 ? `${plural(tests, 'test')} failed` : `${plural(failing.length, 'test file')} could not run`;
  const one = failing.length === 1 && tests <= 1;
  return {
    passed: false,
    summary: `${what} in ${suite}, in ${whereTestsFailed(failing, changed)}.`,
    next: `Run \`boardsmith test\` to see ${one ? 'it' : 'them'}.`,
    counts: suiteCounts(report),
  };
}

function runSuite(dir: string, files: string[]) {
  return withCommandBuildDir(dir, 'verify', async (workDir) => {
    const reportPath = join(workDir, 'test-report.json');
    const recordDir = join(workDir, 'record');
    await fs.mkdir(recordDir);
    const { verdict } = await runVitestRecorded(['--reporter=json', `--outputFile.json=${reportPath}`, ...files], dir, recordDir);
    const report = await readJsonReport(reportPath);
    // When a test file failed, unpassedSuite sends the reader to `boardsmith test` rather than to the log.
    if (verdict !== undefined && !report?.testResults.some((f) => f.status === 'failed')) keepTestRecord(recordDir, dir);
    return { verdict, report };
  });
}

async function unpassedSuite(
  dir: string,
  verdict: string | undefined,
  report: VitestJsonReport | undefined,
  changed: ReadonlySet<string>,
  suite: string,
): Promise<VerifyCheckOutcome> {
  const root = await fs.realpath(dir);
  const failing = (report?.testResults ?? []).filter((f) => f.status === 'failed').map((f) => posixRelative(root, f.name));
  if (report && failing.length > 0) return failedSuite(report, failing, changed, suite);
  return {
    passed: false,
    summary: (verdict ?? 'vitest passed but wrote no report, so the run cannot be counted.').split('\n').join(' '),
    next: 'Run `boardsmith test` to see the whole run.',
    ...(report ? { counts: suiteCounts(report) } : {}),
  };
}

export async function preSpecRefusal(projectDir: string, chunk: string, rerun: string): Promise<VerifyCheckOutcome | undefined> {
  const early = await preSpecCodeChanges(projectDir, chunk);
  if (early.length === 0) return undefined;
  return {
    passed: false,
    summary:
      `Chunk "${chunk}" changed files outside design/ in a step before spec, which writes no game code: ` +
      `${early.map((e) => `${commitName(e.commit)} changed ${e.files.join(', ')}`).join('; ')}.`,
    next:
      'Game code belongs to the step that writes it (spec or build): rewrite those commits, which are not pushed yet, ' +
      'moving their changes outside design/ into the spec or build commit; a new commit on top, a revert included, does not clear this. ' +
      `Then run ${rerun} again.`,
  };
}

export async function chunkTests(projectDir: string, chunk: string, base: string, changed: readonly string[]): Promise<string[] | VerifyCheckOutcome> {
  const files = changed.filter((path) => isTestFile(path) && existsSync(join(projectDir, path)));
  const sims = changed.filter((path) => isSimFile(path) && existsSync(join(projectDir, path)));
  return files.length > 0 ? files : noChunkTests(projectDir, chunk, base, sims);
}

async function noChunkTests(projectDir: string, chunk: string, base: string, sims: readonly string[]): Promise<VerifyCheckOutcome> {
  if (await chunkBeforeSpec(projectDir, chunk)) {
    return {
      passed: true,
      summary: `No test ran: chunk "${chunk}" has only reached the steps before spec (investigate, redteam, ask), and spec writes its tests.`,
    };
  }
  const text = await readIfExists(chunkMdPath(projectDir, chunk), (path) => fs.readFile(path, 'utf-8'));
  const exemption = text === undefined ? undefined : parseSpecManifest(text).exemption;
  if (exemption !== undefined) {
    return {
      passed: true,
      summary:
        `No test ran: chunk "${chunk}" added or changed no test file, and its Spec Manifest marks it exempt ` +
        `("${exemption}"), so typecheck alone is its fast check.`,
    };
  }
  return {
    passed: false,
    summary: `Chunk "${chunk}" added or changed no test file since its base (${short(base)}), so no test of its own ran.`,
    next:
      (sims.length > 0 ? `${sims.join(', ')} ${sims.length === 1 ? 'is a sim' : 'are sims'}, which no fast check runs. ` : '') +
      `Write the chunk's tests (its spec step), or mark a chunk with no new game behavior exempt in its Spec Manifest ` +
      `(build/spec.md "Exemptions"), commit, then run \`boardsmith verify --chunk ${chunk}\` again.`,
  };
}

async function testsCannotRun(ctx: VerifyContext): Promise<VerifyCheckOutcome | undefined> {
  const early = ctx.chunk === undefined ? undefined : await preSpecRefusal(ctx.projectDir, ctx.chunk, `\`boardsmith verify --chunk ${ctx.chunk}\``);
  return early ?? suiteCannotRun(ctx.projectDir);
}

async function testCheck(ctx: VerifyContext): Promise<VerifyCheckOutcome> {
  const cannot = await testsCannotRun(ctx);
  if (cannot) return cannot;
  const files = ctx.chunk === undefined ? [] : await chunkTests(ctx.projectDir, ctx.chunk, ctx.base.commit, ctx.changed.files);
  if (!Array.isArray(files)) return files;
  const suite = ctx.chunk === undefined ? 'the full suite' : "the chunk's tests";
  // Real absolute paths, as vitest names test files, so its filename filter matches only these.
  const root = await fs.realpath(ctx.projectDir);
  const { verdict, report } = await runSuite(ctx.projectDir, files.map((path) => join(root, path)));
  if (verdict !== undefined || !report) return unpassedSuite(ctx.projectDir, verdict, report, new Set(ctx.changed.files), suite);
  const counts = suiteCounts(report);
  if (ctx.chunk !== undefined) return { passed: true, summary: `${plural(counts.passed, 'test')} passed in ${plural(counts.files, 'file')} the chunk added or changed.`, counts };
  const passed = `${plural(counts.passed, 'test')} passed in ${plural(counts.files, 'file')}.`;
  return { ...(await withEngineChecks(ctx.projectDir, passed)), counts };
}

// The full suite of a boardsmith/next game also runs the checks every such game needs.
async function withEngineChecks(projectDir: string, passed: string): Promise<VerifyCheckOutcome> {
  try {
    const engine = await projectEngineChecks(projectDir, 'verify');
    return { passed: true, summary: engine === undefined ? passed : `${passed} The engine's checks of the game passed.` };
  } catch (error) {
    return { passed: false, summary: `The engine's checks of this game failed: ${(error as Error).message}`, next: 'Run `boardsmith test` to see them.' };
  }
}

async function typecheckCheck(ctx: VerifyContext): Promise<VerifyCheckOutcome> {
  const { result, compilerReport } = await ctx.typeCheck();
  if (result.passed) return { passed: true, summary: 'No type errors.' };
  for (const line of compilerReport) console.log(line);
  return { passed: false, summary: `${result.message}.`, next: 'Fix the errors above, then run `boardsmith verify` again.' };
}

// 3. boardsmith build, in a child process so Vite's changes to the environment stay there (#532).
async function buildCheck(ctx: VerifyContext): Promise<VerifyCheckOutcome> {
  const noUi = await noUiOutcome(ctx.projectDir);
  if (noUi) return noUi;
  try {
    await promisify(execFile)(process.execPath, [join(boardsmithPackageRoot(), 'bin', 'boardsmith.js'), 'build'], {
      cwd: ctx.projectDir,
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    const { stdout, stderr, message } = error as { stdout?: string; stderr?: string; message: string };
    console.log(styleText('red', stdout || stderr ? `${stdout ?? ''}${stderr ?? ''}` : message));
    return { passed: false, summary: '`boardsmith build` failed.', next: 'Run `boardsmith build` to see why.' };
  }
  return { passed: true, summary: '`boardsmith build` passed.', bundle: bundleDigest(readDistDir(join(ctx.projectDir, 'dist'))) };
}

async function validateCheck(ctx: VerifyContext): Promise<VerifyCheckOutcome> {
  try {
    await validateProject(ctx.projectDir, 'boardsmith verify', { typeCheck: await ctx.typeCheck() });
    return { passed: true, summary: '`boardsmith validate` passed.' };
  } catch (error) {
    console.log(styleText('red', (error as Error).message));
    return { passed: false, summary: '`boardsmith validate` failed.', next: 'Run `boardsmith validate` to see why.' };
  }
}

async function verbsCheck(ctx: VerifyContext): Promise<VerifyCheckOutcome> {
  const { defined, undispatched } = await undispatchedVerbs(ctx.projectDir);
  if (undispatched.length === 0) {
    return { passed: true, summary: `Every one of the ${plural(defined, 'verb')} the game defines is dispatched through the engine by a test.` };
  }
  return {
    passed: false,
    summary:
      `${undispatched.length} of ${plural(defined, 'verb')} the game defines ${undispatched.length === 1 ? 'is' : 'are'} not dispatched ` +
      `through the engine by any test: ${undispatched.join(', ')}.`,
    next:
      "Calling a rules function directly skips the engine's checks of who may make it and what may be picked. For each, add a test that runs it with " +
      `${DISPATCH_FORMS}, then run \`boardsmith verify\` again.`,
  };
}

// A boardsmith/next game always has a page: build makes it around the game's board, whatever else src/ui holds.
async function noUiOutcome(projectDir: string): Promise<VerifyCheckOutcome | undefined> {
  const config = JSON.parse(readFileSync(join(projectDir, 'boardsmith.json'), 'utf-8')) as { backend?: unknown };
  const ui = projectUiProblem(projectDir, config);
  if (ui === undefined) return undefined;
  if ((await projectNextGame(projectDir, 'verify')) !== undefined) return undefined;
  if (ui.state === 'broken') return { passed: false, summary: ui.problem };
  return {
    passed: true,
    skipped: true,
    summary: 'Skipped: this project has no UI yet (no index.html); run `boardsmith add-ui`.',
  };
}

function skippedClause(result: VerifyResult): string {
  const skipped = result.checks.filter((c) => c.skipped).map((c) => c.name);
  return skipped.length === 0 ? '' : `, except ${skipped.join(' and ')}, skipped because this project has no UI yet`;
}

export const VERIFY_CHECKS: Readonly<Record<VerifyCheckName, CheckRunner>> = Object.freeze({
  test: testCheck,
  typecheck: typecheckCheck,
  build: buildCheck,
  validate: validateCheck,
  verbs: verbsCheck,
});

// validate waits for build because it measures the bundle build writes.
const WAITS_FOR: Partial<Record<VerifyCheckName, VerifyCheckName>> = { validate: 'build' };

async function requireResultIgnored(projectDir: string): Promise<void> {
  const ignored = await gitSucceeds(projectDir, ['check-ignore', '-q', '--no-index', '.boardsmith/verify/result.json']);
  if (!ignored) {
    throw new Error(
      "This project's .gitignore does not leave .boardsmith/ out of git, so the result `boardsmith verify` writes " +
        'there would itself be an uncommitted change. Add `.boardsmith/` to .gitignore (`boardsmith init` writes it), ' +
        'commit, then run `boardsmith verify`.',
    );
  }
}

async function verifiableCommit(projectDir: string): Promise<string> {
  const state = await checkoutState(projectDir);
  if ('problem' in state) throw new Error(state.problem);
  if (!state.clean) {
    throw new Error(
      'The working tree has uncommitted changes, and a `boardsmith verify` result is tied to a commit, so no check was run. ' +
        'Commit your work (`git status` lists the changes), then run `boardsmith verify`.',
    );
  }
  return state.commit;
}

async function recordResult(projectDir: string, result: VerifyResult): Promise<string | undefined> {
  if (!result.cleanTree) {
    const onFile = await readVerifyResult(projectDir, result.commit);
    if (onFile !== undefined && onFile !== 'unreadable' && resultProblem(onFile, result.commit) === undefined) return undefined;
  }
  return writeVerifyResult(projectDir, result);
}

async function runChecks(
  checks: Readonly<Record<VerifyCheckName, CheckRunner>>,
  ctx: VerifyContext,
  names: readonly VerifyCheckName[],
): Promise<VerifyCheckResult[]> {
  console.log(styleText('cyan', `\nboardsmith verify: running ${names.join(', ')} side by side\n`));
  const running = new Map<VerifyCheckName, Promise<VerifyCheckResult>>();
  const run = async (name: VerifyCheckName): Promise<VerifyCheckResult> => {
    const before = WAITS_FOR[name];
    if (before !== undefined) await running.get(before);
    let outcome: VerifyCheckOutcome;
    try {
      outcome = await checks[name](ctx);
    } catch (error) {
      outcome = {
        passed: false,
        summary: `The ${name} check could not run: ${(error as Error).message}`,
        next: 'Fix what it names, then run `boardsmith verify` again.',
      };
    }
    console.log(styleText('cyan', `\nboardsmith verify: ${name} ${outcome.passed ? 'done' : 'failed'}\n`));
    return { name, ...outcome };
  };
  for (const name of names) running.set(name, run(name));
  return Promise.all(names.map((name) => running.get(name)!));
}

export async function runVerify(options: {
  projectDir: string;
  base?: string;
  chunk?: string;
  checks?: Readonly<Record<VerifyCheckName, CheckRunner>>;
  log?: (line: string) => void;
}): Promise<{ result: VerifyResult; path: string | undefined }> {
  const projectDir = pathResolve(options.projectDir);
  requireGameProject(projectDir);
  const head = await verifiableCommit(projectDir);
  await requireResultIgnored(projectDir);
  const base = await runBase(projectDir, options);
  const log = options.log ?? ((line: string) => console.error(styleText('dim', line)));
  const context = await captureExecutionContext(projectDir);
  const boardsmithCommit = await currentBoardsmithCommit();
  let typeCheck: Promise<TypeCheckRun> | undefined;
  const checks = await runChecks(options.checks ?? VERIFY_CHECKS, {
    projectDir,
    typeCheck: () => (typeCheck ??= typeCheckProject(projectDir)),
    base,
    chunk: options.chunk,
    changed: await changedSince(projectDir, base.commit),
    log,
  }, options.chunk === undefined ? VERIFY_CHECK_NAMES : CHUNK_VERIFY_CHECK_NAMES);

  const change = await executionContextChange(projectDir, context);
  if (change !== undefined) {
    throw new Error(
      `What the tests run with changed while \`boardsmith verify\` ran: ${change}. Checks after the change ran against ` +
        'different code, so no result was recorded. Run `boardsmith verify` again in a ' +
        'checkout whose BoardSmith and installed packages stay unchanged until it finishes, such as a separate BoardSmith worktree nothing else edits.',
    );
  }
  const cleanTree = cleanAt(await checkoutState(projectDir), head);
  const result = buildVerifyResult({
    commit: head,
    cleanTree,
    base: { ref: base.ref, commit: base.commit },
    chunk: options.chunk,
    checks,
    boardsmithCommit,
  });
  return { result, path: await recordResult(projectDir, result) };
}

function cleanAt(state: Awaited<ReturnType<typeof checkoutState>>, head: string): boolean {
  return !('problem' in state) && state.clean && state.commit === head;
}

function printVerdict(result: VerifyResult): void {
  if (!result.cleanTree) {
    console.error(
      styleText('red',
        '\nThe working tree changed while the checks ran, so this run does not count for a done claim. ' +
          'Commit or remove the changes (`git status` lists them), then run `boardsmith verify` again.',
      ),
    );
  } else if (result.passed && result.chunk !== null) {
    console.log(
      styleText('green',
        `\nFast checks passed for ${short(result.commit)}: chunk "${result.chunk}"'s tests and typecheck. ` +
          'The full suite, build, validate and verbs checks run at publish (`boardsmith verify`).',
      ),
    );
  } else if (result.passed && skippedClause(result) !== '') {
    console.log(styleText('yellow', `\nPassed for ${short(result.commit)}${skippedClause(result)}.`));
  } else if (result.passed) {
    console.log(styleText('green', `\nEvery check passed for ${short(result.commit)}.`));
  } else {
    const failed = result.checks.filter((c) => !c.passed).map((c) => c.name);
    console.error(styleText('red', `\nFailed: ${failed.join(', ')}. Fix what each names above, commit, and run \`boardsmith verify\` again.`));
  }
}

function printCheck(check: VerifyCheckResult): void {
  const mark = check.skipped ? styleText('yellow', 'skip') : check.passed ? styleText('green', 'pass') : styleText('red', 'FAIL');
  console.log(`  ${mark}  ${check.name.padEnd(10)} ${check.summary}`);
  if (!check.passed && check.next) console.log(`          ${check.next}`);
}

function printResult(result: VerifyResult, path: string | undefined, projectDir: string): void {
  console.log(`\nboardsmith verify for ${short(result.commit)} (changes since ${result.base.ref} at ${short(result.base.commit)})`);
  result.checks.forEach(printCheck);
  console.log(
    path === undefined
      ? `Result: not recorded, because the tree changed while this run checked it; the clean, passing result already on file for ${short(result.commit)} stands.`
      : `Result: ${posixRelative(projectDir, path)}`,
  );
  printVerdict(result);
}

async function checkVerified(projectDir: string, chunk: string | undefined): Promise<void> {
  const problem = await verifiedProblem(projectDir, chunk);
  if (problem !== undefined) {
    console.error(styleText('red', problem));
    process.exitCode = 1;
    return;
  }
  const state = await checkoutState(projectDir);
  const head = 'commit' in state ? short(state.commit) : 'HEAD';
  const onFile = 'commit' in state ? await readVerifyResult(projectDir, state.commit) : undefined;
  const skipped = onFile === undefined || onFile === 'unreadable' ? '' : skippedClause(onFile);
  const ran = chunk === undefined ? '`boardsmith verify`' : `\`boardsmith verify --chunk ${chunk}\` (the chunk's tests and typecheck)`;
  console.log(styleText('green', `${head} passed ${ran} on a clean tree${skipped}.`));
}

export async function verifyCommand(
  options: { base?: string; chunk?: string; check?: boolean; project?: string },
  checks: Readonly<Record<VerifyCheckName, CheckRunner>> = VERIFY_CHECKS,
): Promise<void> {
  const projectDir = projectDirOption(options.project);
  if (options.check) {
    if (options.base !== undefined) {
      throw new Error(
        '--check reads the result on file and runs nothing, so --base does not apply. ' +
          'Run `boardsmith verify --check`, with `--chunk <slug>` for a chunk.',
      );
    }
    await checkVerified(projectDir, options.chunk);
    return;
  }

  const { result, path } = await runVerify({ projectDir, base: options.base, chunk: options.chunk, checks });
  printResult(result, path, projectDir);
  if (!result.passed || !result.cleanTree) process.exitCode = 1;
}
