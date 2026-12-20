// A sim, so it runs only on request (#1790); it never downloads a browser, and a missing one fails the check, never skips it.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, promises as fs, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { styleText } from 'node:util';
import { build } from 'esbuild';
import { boardsmithPackageRoot } from '../lib/boardsmith-version.js';
import { Started, startDev, tail } from '../lib/started-processes.js';
import { gitNames } from '../lib/git-output.js';
import { requireProjectUi } from '../lib/game-project.js';
import type { VerifyCheckOutcome } from '../lib/verify-result.js';
import { SMOKE_ANNOTATION, SMOKE_SEEDS_ENV, SMOKE_SPEC_PATH, smokeSummary, type SmokeDeal, type SmokeRecord } from '../../testing/browser-smoke-verdict.js';
import { parsePositiveWholeNumber } from '../../utils/positive-whole-number.js';
import { parseGameOptionFlags } from './dev.js';
import { readIfExists } from '../lib/read-if-exists.js';
import { logLines } from '../lib/child-output.js';
import { projectDirOption } from '../lib/user-path.js';
import { resolveRealtimeMode } from '../lib/world-project.js';
import { REALTIME_SMOKE_ANNOTATION, realtimeSmokeSummary, type RealtimeSmokeRecord } from '../../testing/realtime-smoke-log.js';

const SMOKE_DIR = join('.boardsmith', 'smoke');

const WALK_START_LIMIT_MS = 600_000;

const INSTALL_BROWSER = '`boardsmith install-browser`';

function playwrightTestDir(): string {
  const require = createRequire(join(boardsmithPackageRoot(), 'package.json'));
  return dirname(require.resolve('@playwright/test/package.json'));
}

interface PlaywrightChromium {
  version: string;
  executable: string;
  chromium: typeof import('@playwright/test').chromium;
}

export async function playwrightChromium(): Promise<PlaywrightChromium> {
  const dir = playwrightTestDir();
  const { version } = JSON.parse(await fs.readFile(join(dir, 'package.json'), 'utf-8')) as { version: string };
  // Dynamic import: Playwright is loaded only by a command that drives a browser.
  const { chromium } = (await import(pathToFileURL(join(dir, 'index.mjs')).href)) as typeof import('@playwright/test');
  return { version, executable: chromium.executablePath(), chromium };
}

export function browserProblem(browser: { version: string; executable: string }): VerifyCheckOutcome | undefined {
  if (existsSync(browser.executable)) return undefined;
  return {
    passed: false,
    summary:
      `The Chromium BoardSmith's browser checks run in is not installed: Playwright ${browser.version} looks for Chromium at ` +
      `${browser.executable}, and nothing is there.`,
    next: `Run ${INSTALL_BROWSER} (a one-time download of about 150 MB), then run the check again.`,
  };
}

export async function installBrowserCommand(): Promise<void> {
  const cli = join(playwrightTestDir(), 'cli.js');
  const child = spawn(process.execPath, [cli, 'install', 'chromium', '--no-shell'], { stdio: 'inherit' });
  const [code] = (await once(child, 'exit')) as [number | null];
  if (code !== 0) {
    throw new Error(
      `Playwright could not install Chromium (exit code ${code}). Its output above says why; ` +
        `fix that (usually the network), then run ${INSTALL_BROWSER} again.`,
    );
  }
  console.log(styleText('green', 'Chromium is installed. `boardsmith smoke` can run now.'));
}

async function freshCopyDir(projectDir: string): Promise<string> {
  const parent = join(projectDir, SMOKE_DIR);
  await fs.mkdir(parent, { recursive: true });
  return fs.mkdtemp(join(parent, 'run-'));
}

// A copy, so the run starts from genesis and nothing it writes touches the designer's own dev state; modules resolve from the project above.
async function copyProject(projectDir: string, copy: string): Promise<void> {
  const listed = await gitNames(projectDir, ['ls-files', '--cached', '--others', '--exclude-standard']).catch(() => {
    throw new Error(
      `The smoke check copies the files git tracks, and ${projectDir} is not a git repository. ` +
        'Run `git init`, commit the game, then run it again.',
    );
  });
  for (const path of new Set(listed)) {
    const from = join(projectDir, path);
    const stat = await readIfExists(from, fs.lstat);
    if (stat === undefined) continue;
    const to = join(copy, path);
    await fs.mkdir(dirname(to), { recursive: true });
    try {
      if (stat.isSymbolicLink()) await fs.symlink(await fs.readlink(from), to);
      else await fs.copyFile(from, to, fs.constants.COPYFILE_FICLONE);
    } catch (error) {
      // A file can vanish after the lstat too (Vite deletes its config bundle); only that is skipped.
      if ((await readIfExists(from, fs.lstat)) !== undefined) throw error;
    }
  }
}

// Every process the run started has exited by now, yet on Windows a system process outside the run, such as a file scanner, can hold the fresh copy for seconds (#2103).
const REMOVE_RETRIES = { maxRetries: 15, retryDelay: 200 };

async function removeCopy(projectDir: string, copy: string): Promise<void> {
  await fs.rm(copy, { recursive: true, force: true, ...REMOVE_RETRIES });
  await fs.rmdir(join(projectDir, SMOKE_DIR)).catch(() => undefined);
}

async function bundleSpec(copy: string, work: string): Promise<string | VerifyCheckOutcome> {
  const entry = pathToFileURL(join(playwrightTestDir(), 'index.mjs')).href;
  try {
    await build({
      entryPoints: [join(copy, SMOKE_SPEC_PATH)],
      outfile: join(work, 'smoke.spec.mjs'),
      absWorkingDir: copy,
      bundle: true,
      platform: 'node',
      format: 'esm',
      logLevel: 'silent',
      plugins: [
        {
          name: 'boardsmith-playwright',
          setup(bundle) {
            bundle.onResolve({ filter: /^@playwright\/test$/ }, () => ({ path: entry, external: true }));
          },
        },
      ],
    });
    return join(work, 'smoke.spec.mjs');
  } catch (error) {
    return {
      passed: false,
      summary: `${SMOKE_SPEC_PATH} could not be bundled: ${(error as Error).message.split('\n').slice(0, 4).join(' ')}`,
      next: `Fix it (\`boardsmith typecheck\` shows type errors), then run the check again.`,
    };
  }
}

// Caps only calls that take a time limit; the walk bounds its own waits more tightly (#464, #618).
const ACTION_LIMIT_MS = 15_000;

const NAVIGATION_LIMIT_MS = 90_000;

export function playwrightConfig(work: string, baseURL: string): string {
  const config = {
    testDir: work,
    testMatch: 'smoke.spec.mjs',
    outputDir: join(work, 'results'),
    timeout: WALK_START_LIMIT_MS,
    workers: 1,
    retries: 0,
    reporter: [['list'], ['json', { outputFile: join(work, 'report.json') }]],
    use: {
      baseURL,
      channel: 'chromium',
      headless: true,
      actionTimeout: ACTION_LIMIT_MS,
      navigationTimeout: NAVIGATION_LIMIT_MS,
      trace: 'off',
      screenshot: 'off',
      video: 'off',
    },
  };
  return `export default ${JSON.stringify(config, null, 2)};\n`;
}

interface PlaywrightReport {
  suites: PlaywrightSuite[];
  errors?: Array<{ message?: string }>;
}
interface PlaywrightSuite {
  suites?: PlaywrightSuite[];
  specs?: Array<{ tests: PlaywrightTest[] }>;
}
interface PlaywrightTest {
  annotations?: Array<{ type: string; description?: string }>;
  results: Array<{ status: string; errors?: Array<{ message?: string }> }>;
}

const plainText = (text: string) => text.replace(/\u001b\[[0-9;]*m/g, '');

function whatItSaid(message: string): string {
  const lines = plainText(message).split('\n');
  const end = lines.findIndex((line) => /^\s*(>\s*)?\d+ \|/.test(line) || /^\s+at /.test(line));
  return (end === -1 ? lines : lines.slice(0, end)).join('\n').replace(/^Error: /, '').trim();
}

function firstTest(suites: PlaywrightSuite[]): PlaywrightTest | undefined {
  for (const suite of suites) {
    const test: PlaywrightTest | undefined = suite.specs?.[0]?.tests[0] ?? firstTest(suite.suites ?? []);
    if (test) return test;
  }
  return undefined;
}

const NO_REALTIME_CHECK: VerifyCheckOutcome = {
  passed: false,
  summary: `${SMOKE_SPEC_PATH} passed without playing the game: it has no \`defineRealtimeSmokeTest\` call, so nothing pressed a control.`,
  next: `Make it the one call \`defineRealtimeSmokeTest({ game: realtimeGame, controls: [...] })\` from 'boardsmith/testing/browser', then run the check again.`,
};

function passedRealtimeTest(test: PlaywrightTest): VerifyCheckOutcome {
  const recorded = test.annotations?.find((a) => a.type === REALTIME_SMOKE_ANNOTATION)?.description;
  if (recorded === undefined) return NO_REALTIME_CHECK;
  const record = JSON.parse(recorded) as RealtimeSmokeRecord;
  return { passed: true, summary: realtimeSmokeSummary(record), counts: { controls: record.controls.length } };
}

function passedTest(test: PlaywrightTest, realtime: boolean): VerifyCheckOutcome {
  if (realtime) return passedRealtimeTest(test);
  const recorded = test.annotations?.find((a) => a.type === SMOKE_ANNOTATION)?.description;
  if (recorded === undefined) {
    return {
      passed: false,
      summary: `${SMOKE_SPEC_PATH} passed without walking the game: it has no \`defineSmokeTest\` call, so nothing took an action.`,
      next: `Make it the one call \`defineSmokeTest({ actions: [...] })\` from 'boardsmith/testing/browser', then run the check again.`,
    };
  }
  const record = JSON.parse(recorded) as SmokeRecord;
  return { passed: true, summary: smokeSummary(record), counts: { actions: record.taken.length, controls: record.controls } };
}

function failedWalk(said: string[], code: number | null, output: string): VerifyCheckOutcome {
  return {
    passed: false,
    summary: said.length > 0 ? said.join(' ').replace(/\s*\n\s*/g, ' ') : `Playwright exited with code ${code}: ${tail(plainText(output), 6)}`,
    next: 'Fix what it names, then run `boardsmith smoke` again.',
  };
}

function saidByTheRun(report: PlaywrightReport, test: PlaywrightTest | undefined): string[] {
  const errors = [...(test?.results[0]?.errors ?? []), ...(report.errors ?? [])];
  return errors.map((e) => whatItSaid(e.message ?? '')).filter(Boolean);
}

function verdict(report: PlaywrightReport | undefined, code: number | null, output: string, realtime: boolean): VerifyCheckOutcome {
  if (report === undefined) return failedWalk([], code, output);
  const test = firstTest(report.suites);
  if (test !== undefined && code === 0 && test.results[0]?.status === 'passed') return passedTest(test, realtime);
  return failedWalk(saidByTheRun(report, test), code, output);
}

async function runWalk(
  started: Started,
  copy: string,
  work: string,
  baseURL: string,
  log: (line: string) => void,
  seeds: readonly SmokeDeal[] | undefined,
  realtime: boolean,
): Promise<VerifyCheckOutcome> {
  const configPath = join(work, 'playwright.config.mjs');
  await fs.writeFile(configPath, playwrightConfig(work, baseURL));
  // The walk reads its seeds only from this variable, so a run with none must not inherit another run's.
  const env = {
    [SMOKE_SEEDS_ENV]: seeds === undefined ? undefined : JSON.stringify(seeds),
    // Playwright keys its transform cache by file path and never evicts it, so each run's copy holds its own (#2095).
    PWTEST_CACHE_DIR: join(work, 'playwright-cache'),
  };
  // Its own group: Playwright's runner dies at once on SIGTERM while its workers ignore it and go on writing into the copy (#1648).
  const walk = started.spawn([join(playwrightTestDir(), 'cli.js'), 'test', '--config', configPath], copy, env, { ownGroup: true });
  logLines(walk.child.stdout!, log);
  const [code] = (await once(walk.child, 'exit')) as [number | null];
  return verdict(await readPlaywrightReport(join(work, 'report.json')), code, walk.output(), realtime);
}

export async function readPlaywrightReport(path: string): Promise<PlaywrightReport | undefined> {
  const text = await readIfExists(path, (file) => fs.readFile(file, 'utf-8'));
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as PlaywrightReport;
  } catch {
    // A walk cut short can leave its report half-written; the run's own output then says what happened.
    return undefined;
  }
}

function specMissing(projectDir: string, realtime: boolean): VerifyCheckOutcome | undefined {
  if (existsSync(join(projectDir, SMOKE_SPEC_PATH))) return undefined;
  const call = realtime
    ? `import { defineRealtimeSmokeTest } from 'boardsmith/testing/browser'; defineRealtimeSmokeTest({ game: realtimeGame, controls: [/* every control a player has */] });`
    : `import { defineSmokeTest } from 'boardsmith/testing/browser'; defineSmokeTest({ actions: [/* every action a player can take */] });`;
  return {
    passed: false,
    summary: `This project has no ${SMOKE_SPEC_PATH}, so nothing opens the game in a browser.`,
    next: `Write it (a new \`boardsmith init\` project has one): \`${call}\`, then run \`boardsmith smoke\` again.`,
  };
}

function isRealtimeProject(projectDir: string): boolean {
  const config = join(projectDir, 'boardsmith.json');
  return existsSync(config) && resolveRealtimeMode(JSON.parse(readFileSync(config, 'utf-8')) as { backend?: unknown });
}

interface SmokeRun {
  outcome: VerifyCheckOutcome;
  pids: number[];
}

export async function runSmoke(options: { projectDir: string; log: (line: string) => void; seeds?: readonly SmokeDeal[] }): Promise<SmokeRun> {
  const { projectDir, log } = options;
  const realtime = isRealtimeProject(projectDir);
  const cannot = specMissing(projectDir, realtime) ?? browserProblem(await playwrightChromium());
  if (cannot) return { outcome: cannot, pids: [] };

  const copy = await freshCopyDir(projectDir);
  const started = new Started();
  try {
    await copyProject(projectDir, copy);
    const work = join(copy, '.smoke');
    await fs.mkdir(work, { recursive: true });
    const spec = await bundleSpec(copy, work);
    if (typeof spec !== 'string') return { outcome: spec, pids: started.pids };
    const baseURL = await startDev(started, copy, realtime ? ['--no-watch'] : ['--bot-level', 'easy', '--no-watch']);
    if (typeof baseURL !== 'string') return { outcome: baseURL, pids: started.pids };
    log(`boardsmith dev is serving a fresh copy of the game at ${baseURL}`);
    return { outcome: await runWalk(started, copy, work, baseURL, log, options.seeds, realtime), pids: started.pids };
  } finally {
    await started.finish(() => removeCopy(projectDir, copy));
  }
}

interface SmokeFlags {
  project?: string;
  seed?: string[];
  players?: string;
  gameOption?: string[];
  steps?: string;
}

const DEAL_FLAGS = [
  ['players', '--players', 'how many players sit at'],
  ['gameOption', '--game-option', 'the game options of'],
  ['steps', '--steps', 'how many steps the walk takes on'],
] as const;

export function chosenDeals(flags: Omit<SmokeFlags, 'project'>): SmokeDeal[] | undefined {
  const named = DEAL_FLAGS.find(([key]) => flags[key] !== undefined);
  if (flags.seed === undefined) {
    if (named === undefined) return undefined;
    const [, flag, sets] = named;
    throw new Error(
      `\`${flag}\` sets ${sets} the deals \`--seed\` names, and no \`--seed\` was given. ` +
        `Add \`--seed <seeds...>\`, or leave out \`${flag}\` to walk the spec's own deals.`,
    );
  }
  if (named === undefined) return [...flags.seed];
  const count = flags.players === undefined ? {} : { players: parsePositiveWholeNumber('--players', flags.players) };
  const options = flags.gameOption === undefined ? {} : { gameOptions: parseGameOptionFlags(flags.gameOption) };
  const steps = flags.steps === undefined ? {} : { steps: parsePositiveWholeNumber('--steps', flags.steps) };
  return flags.seed.map((seed) => ({ seed, ...count, ...options, ...steps }));
}

export async function smokeCommand(options: SmokeFlags): Promise<void> {
  const projectDir = projectDirOption(options.project);
  const configPath = join(projectDir, 'boardsmith.json');
  if (!existsSync(configPath)) {
    throw new Error(`boardsmith smoke runs a game project, and ${projectDir} has no boardsmith.json. Run it in the game's directory, or pass --project <dir>.`);
  }
  const config = JSON.parse(readFileSync(configPath, 'utf-8')) as { backend?: unknown };
  requireProjectUi(projectDir, config);
  if (resolveRealtimeMode(config) && [options.seed, options.players, options.gameOption, options.steps].some((flag) => flag !== undefined)) {
    throw new Error(
      '`--seed`, `--players`, `--game-option` and `--steps` choose the deals of a table game, and this is a real-time game, ' +
        'which `boardsmith dev` seeds itself. Run `boardsmith smoke` without them.',
    );
  }
  const seeds = chosenDeals(options);
  const { outcome } = await runSmoke({ projectDir, log: (line) => console.error(styleText('dim', line)), seeds });
  if (outcome.passed) {
    console.log(styleText('green', outcome.summary));
    return;
  }
  console.error(styleText('red', outcome.summary));
  if (outcome.next) console.error(outcome.next);
  process.exitCode = 1;
}
