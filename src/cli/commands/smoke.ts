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
import { requireProjectUi, SMOKE_SPEC_PATH } from '../lib/game-project.js';
import type { VerifyCheckOutcome } from '../lib/verify-result.js';
import { readIfExists } from '../lib/read-if-exists.js';
import { logLines } from '../lib/child-output.js';
import { projectDirOption } from '../lib/user-path.js';
import { resolveRealtimeMode } from '../lib/realtime-mode.js';
import { REALTIME_SMOKE_ANNOTATION, realtimeSmokeSummary, type RealtimeSmokeRecord } from '../../testing/realtime-smoke-log.js';

const SMOKE_DIR = join('.boardsmith', 'smoke');

const WALK_START_LIMIT_MS = 600_000;

const INSTALL_BROWSER = '`boardsmith install-browser`';

const readManifest = (path: string) => JSON.parse(readFileSync(path, 'utf-8')) as { version: string; peerDependencies?: Record<string, string> };

function projectPlaywright(projectDir: string): { dir: string; version: string } {
  let manifest: string;
  try {
    manifest = createRequire(join(projectDir, 'package.json')).resolve('@playwright/test/package.json');
  } catch {
    throw new Error(
      `BoardSmith's browser commands run the project's own Playwright, and ${projectDir} has none installed.\n` +
        'Install it with: npm install -D @playwright/test',
    );
  }
  const { version } = readManifest(manifest);
  const oldest = readManifest(join(boardsmithPackageRoot(), 'package.json')).peerDependencies!['@playwright/test'].replace('>=', '');
  if (version.localeCompare(oldest, 'en', { numeric: true }) < 0) {
    throw new Error(
      `${projectDir} has Playwright ${version}, and BoardSmith's browser commands need ${oldest} or newer.\n` +
        'Upgrade it with: npm install -D @playwright/test@latest',
    );
  }
  return { dir: dirname(manifest), version };
}

interface PlaywrightChromium {
  dir: string;
  version: string;
  executable: string;
  chromium: typeof import('@playwright/test').chromium;
}

export async function playwrightChromium(projectDir: string): Promise<PlaywrightChromium> {
  const { dir, version } = projectPlaywright(projectDir);
  // Dynamic import: Playwright is loaded only by a command that drives a browser.
  const { chromium } = (await import(pathToFileURL(join(dir, 'index.mjs')).href)) as typeof import('@playwright/test');
  return { dir, version, executable: chromium.executablePath(), chromium };
}

export function browserProblem(browser: { version: string; executable: string }): VerifyCheckOutcome | undefined {
  if (existsSync(browser.executable)) return undefined;
  return {
    passed: false,
    summary:
      `The Chromium BoardSmith's browser checks run in is not installed: Playwright ${browser.version} looks for Chromium at ` +
      `${browser.executable}, and nothing is there.`,
    next: `Run ${INSTALL_BROWSER} in the project's folder (a one-time download of about 150 MB), then run the check again.`,
  };
}

export async function installBrowserCommand(): Promise<void> {
  const cli = join(projectPlaywright(process.cwd()).dir, 'cli.js');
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

async function bundleSpec(copy: string, work: string, playwrightDir: string): Promise<string | VerifyCheckOutcome> {
  const entry = pathToFileURL(join(playwrightDir, 'index.mjs')).href;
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
  next: `Make it the one call \`defineRealtimeSmokeTest({ game: realtimeGame, controls: [...] })\` from '@boardsmith/engine/testing/browser', then run the check again.`,
};

function passedTest(test: PlaywrightTest): VerifyCheckOutcome {
  const recorded = test.annotations?.find((a) => a.type === REALTIME_SMOKE_ANNOTATION)?.description;
  if (recorded === undefined) return NO_REALTIME_CHECK;
  const record = JSON.parse(recorded) as RealtimeSmokeRecord;
  return { passed: true, summary: realtimeSmokeSummary(record), counts: { controls: record.controls.length } };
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

function verdict(report: PlaywrightReport | undefined, code: number | null, output: string): VerifyCheckOutcome {
  if (report === undefined) return failedWalk([], code, output);
  const test = firstTest(report.suites);
  if (test !== undefined && code === 0 && test.results[0]?.status === 'passed') return passedTest(test);
  return failedWalk(saidByTheRun(report, test), code, output);
}

async function runWalk(
  started: Started,
  copy: string,
  work: string,
  playwrightDir: string,
  baseURL: string,
  log: (line: string) => void,
): Promise<VerifyCheckOutcome> {
  const configPath = join(work, 'playwright.config.mjs');
  await fs.writeFile(configPath, playwrightConfig(work, baseURL));
  // Playwright keys its transform cache by file path and never evicts it, so each run's copy holds its own (#2095).
  const env = { PWTEST_CACHE_DIR: join(work, 'playwright-cache') };
  // Its own group: Playwright's runner dies at once on SIGTERM while its workers ignore it and go on writing into the copy (#1648).
  const walk = started.spawn([join(playwrightDir, 'cli.js'), 'test', '--config', configPath], copy, env, { ownGroup: true });
  logLines(walk.child.stdout!, log);
  const [code] = (await once(walk.child, 'exit')) as [number | null];
  return verdict(await readPlaywrightReport(join(work, 'report.json')), code, walk.output());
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

function specMissing(projectDir: string): VerifyCheckOutcome | undefined {
  if (existsSync(join(projectDir, SMOKE_SPEC_PATH))) return undefined;
  return {
    passed: false,
    summary: `This project has no ${SMOKE_SPEC_PATH}, so nothing opens the game in a browser.`,
    next: `Write it (a new \`boardsmith init --realtime\` project has one): \`import { defineRealtimeSmokeTest } from '@boardsmith/engine/testing/browser'; defineRealtimeSmokeTest({ game: realtimeGame, controls: [/* every control a player has */] });\`, then run \`boardsmith smoke\` again.`,
  };
}

interface SmokeRun {
  outcome: VerifyCheckOutcome;
  pids: number[];
}

export async function runSmoke(options: { projectDir: string; log: (line: string) => void }): Promise<SmokeRun> {
  const { projectDir, log } = options;
  const missing = specMissing(projectDir);
  if (missing) return { outcome: missing, pids: [] };
  const playwright = await playwrightChromium(projectDir);
  const cannot = browserProblem(playwright);
  if (cannot) return { outcome: cannot, pids: [] };

  const copy = await freshCopyDir(projectDir);
  const started = new Started();
  try {
    await copyProject(projectDir, copy);
    const work = join(copy, '.smoke');
    await fs.mkdir(work, { recursive: true });
    const spec = await bundleSpec(copy, work, playwright.dir);
    if (typeof spec !== 'string') return { outcome: spec, pids: started.pids };
    const baseURL = await startDev(started, copy, ['--no-watch']);
    if (typeof baseURL !== 'string') return { outcome: baseURL, pids: started.pids };
    log(`boardsmith dev is serving a fresh copy of the game at ${baseURL}`);
    return { outcome: await runWalk(started, copy, work, playwright.dir, baseURL, log), pids: started.pids };
  } finally {
    await started.finish(() => removeCopy(projectDir, copy));
  }
}

export async function smokeCommand(options: { project?: string }): Promise<void> {
  const projectDir = projectDirOption(options.project);
  const configPath = join(projectDir, 'boardsmith.json');
  if (!existsSync(configPath)) {
    throw new Error(`boardsmith smoke runs a game project, and ${projectDir} has no boardsmith.json. Run it in the game's directory, or pass --project <dir>.`);
  }
  const config = JSON.parse(readFileSync(configPath, 'utf-8')) as { backend?: unknown };
  if (!resolveRealtimeMode(config)) {
    throw new Error('boardsmith smoke plays a real-time game in two browser pages, and this project is not one. A table or world game is checked by `boardsmith test`.');
  }
  requireProjectUi(projectDir, config);
  const { outcome } = await runSmoke({ projectDir, log: (line) => console.error(styleText('dim', line)) });
  if (outcome.passed) {
    console.log(styleText('green', outcome.summary));
    return;
  }
  console.error(styleText('red', outcome.summary));
  if (outcome.next) console.error(outcome.next);
  process.exitCode = 1;
}
