import { readFileSync, realpathSync, renameSync, rmSync, existsSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { posixRelative, toPosix } from './posix-path.js';
import { runToolLogged } from './run-tool.js';
import type { TestModuleState } from 'vitest/node';
import { TEST_PROGRESS_FILE_ENV, type TestProgressEvent } from './test-progress-reporter.js';

// vitest prints its summary last, so a killed run names nothing; the log and progress file let it say how it ended (#429).

interface VitestEnd {
  code: number | null;
  signal: NodeJS.Signals | null;
}

export interface TestProgress {
  files: string[] | undefined;
  started: Set<string>;
  done: Map<string, TestModuleState>;
  finished: boolean;
}

interface RecordedVitestRun extends VitestEnd {
  progress: TestProgress;
  // Undefined when the run passed. Otherwise it names the log as keepTestRecord leaves it.
  verdict: string | undefined;
}

function lastTestRunDir(cwd: string): string {
  return join(cwd, '.boardsmith', 'last-test-run');
}

function progressReporterPath(): string {
  const extension = extname(fileURLToPath(import.meta.url));
  return fileURLToPath(new URL(`./test-progress-reporter${extension}`, import.meta.url));
}

export function readTestProgress(text: string): TestProgress {
  const progress: TestProgress = { files: undefined, started: new Set(), done: new Map(), finished: false };
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    let event: TestProgressEvent;
    try {
      event = JSON.parse(line) as TestProgressEvent;
    } catch {
      continue;
    }
    switch (event.event) {
      case 'paths':
        progress.files = event.files;
        break;
      case 'started':
        progress.started.add(event.file);
        break;
      case 'done':
        progress.done.set(event.file, event.state);
        break;
      case 'finished':
        progress.finished = true;
        break;
    }
  }
  return progress;
}

// recordDir is the caller's own run folder, which removes it unless keepTestRecord moved it, also when the run is stopped.
export async function runVitestRecorded(args: string[], cwd: string, recordDir: string): Promise<RecordedVitestRun> {
  const progressPath = join(recordDir, 'progress.jsonl');
  const env: NodeJS.ProcessEnv = { ...process.env, [TEST_PROGRESS_FILE_ENV]: progressPath };
  // The output reaches the terminal through a pipe now; keep vitest's colours when a person is watching.
  if (process.stdout.isTTY && env.FORCE_COLOR === undefined) env.FORCE_COLOR = '1';

  const end = await runToolLogged(
    'vitest',
    ['run', '--reporter=default', `--reporter=${progressReporterPath()}`, ...args],
    { cwd, env, logPath: join(recordDir, 'output.log') },
  );
  const progress = readTestProgress(existsSync(progressPath) ? readFileSync(progressPath, 'utf-8') : '');
  const verdict = testRunVerdict(end, progress, { cwd, logPath: join(lastTestRunDir(cwd), 'output.log') });
  return { ...end, progress, verdict };
}

// Only the last failed run is kept, so failed runs never pile up (#2095).
export function keepTestRecord(recordDir: string, cwd: string): void {
  const lastRun = lastTestRunDir(cwd);
  for (;;) {
    rmSync(lastRun, { recursive: true, force: true });
    try {
      renameSync(recordDir, lastRun);
      return;
    } catch (error) {
      // Another run kept its record between the two calls; replace that one.
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOTEMPTY' && code !== 'EEXIST') throw error;
    }
  }
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

type Show = (file: string) => string;

function unfinishedRun(how: string, end: VitestEnd, progress: TestProgress, files: string[], show: Show): string[] {
  const running = files.filter((f) => progress.started.has(f) && !progress.done.has(f));
  const neverStarted = files.filter((f) => !progress.started.has(f)).length;
  const lines = [`vitest ${how} before it finished, so this run has no result.`];
  if (end.signal === 'SIGKILL') {
    lines.push(
      'SIGKILL comes from outside vitest: most often another process on this machine killing by name ' +
        '(`pkill -f vitest` stops every vitest run in every checkout), otherwise the system running out of memory.',
    );
  }
  if (running.length > 0) lines.push(`Still running when it stopped (${running.length}):`, ...running.map(show));
  if (neverStarted > 0) lines.push(`Never started: ${neverStarted} of ${plural(files.length, 'test file', 'test files')}.`);
  return lines;
}

function finishedRun(end: VitestEnd, progress: TestProgress, files: string[], show: Show): string[] | undefined {
  const unreported = files.filter((f) => !progress.done.has(f));
  if (unreported.length > 0) {
    return [
      `vitest finished, but ${plural(unreported.length, 'test file', 'test files')} never reported a result:`,
      ...unreported.map(show),
      'A file stops without a result when the worker process running it exited, so its tests did not all run.',
    ];
  }
  const failed = files.filter((f) => progress.done.get(f) === 'failed');
  if (failed.length > 0) return [`Tests failed in ${plural(failed.length, 'file', 'files')}:`, ...failed.map(show)];
  if (end.code !== 0 && files.length === 0) {
    return [
      `No test file matched, so nothing ran, and vitest exited with code ${end.code}.`,
      'Check the file names you gave, or look for an error of its own in the output.',
    ];
  }
  if (end.code !== 0) {
    return [
      `Every test file passed, but vitest exited with code ${end.code}: it reported errors outside any test.`,
      'Look for "Unhandled Errors", or "Startup Error" for an error from a globalSetup file, in the output.',
    ];
  }
  return undefined;
}

export function testRunVerdict(
  end: VitestEnd,
  progress: TestProgress,
  where: { cwd: string; logPath: string },
): string | undefined {
  const root = existsSync(where.cwd) ? realpathSync(where.cwd) : where.cwd;
  const show: Show = (file) => `  ${posixRelative(root, file) || toPosix(file)}`;
  const how = end.signal !== null ? `was stopped by ${end.signal}` : `exited with code ${end.code}`;

  let lines: string[] | undefined;
  if (progress.files === undefined) {
    lines = [
      `vitest ${how} before it started any test file, so this run has no result.`,
      'Its own error is in the output above, if it printed one.',
    ];
  } else if (!progress.finished || end.signal !== null) {
    lines = unfinishedRun(how, end, progress, progress.files, show);
  } else {
    lines = finishedRun(end, progress, progress.files, show);
  }
  return lines === undefined ? undefined : [...lines, `Full output: ${where.logPath}`].join('\n');
}
