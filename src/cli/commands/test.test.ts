import { describe, it, expect, vi } from 'vitest';
import { existsSync, promises as fs } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { dirname, join } from 'node:path';
import { CLI_BIN, spawnCli } from '../spawn-cli.test-helper.js';
import { GAME_VITE_CONFIG } from '../lib/test-run-scope.js';
import { steppedScaffoldFiles } from '../lib/stepped-scaffold.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { linkGameModules } from '../../testing/installed-modules.test-helper.js';
import { requestStop } from '../lib/process-tree.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

async function gameProject(files: Record<string, string>): Promise<string> {
  const tree = tempTree('bs-test-cmd-');
  const project = join(tree, 'game');
  const all: Record<string, string> = {
    'boardsmith.json': '{"name":"game","backend":"table"}\n',
    // An ES module package, as `boardsmith init` writes it, so its config can import boardsmith.
    'package.json': '{ "type": "module" }\n',
    'vite.config.ts': GAME_VITE_CONFIG,
    'src/rules/index.ts': steppedScaffoldFiles('Game')[0].content,
    'tests/ok.test.ts': "import { it } from 'vitest';\nit('holds', () => {});\n",
    '.boardsmith/worktrees/x/tests/wip.test.ts':
      "import { it, expect } from 'vitest';\nit('is still being built', () => { expect(1).toBe(2); });\n",
    ...files,
  };
  for (const [path, content] of Object.entries(all)) {
    await fs.mkdir(join(project, path, '..'), { recursive: true });
    await fs.writeFile(join(project, path), content);
  }
  linkGameModules(project);
  return project;
}

describe('boardsmith test', () => {
  it('runs the main checkout\'s tests and not the chunk worktrees\'', async () => {
    const project = await gameProject({});
    const run = await spawnCli(['test'], project);
    expect(run.stdout).toContain('ok.test.ts');
    expect(run.stdout + run.stderr).not.toContain('wip.test.ts');
    expect(run.code).toBe(0);
  });

  it('leaves the sims out, and runs only them under --sims (#1494)', async () => {
    const project = await gameProject({ 'tests/slow.sim.test.ts': "import { it } from 'vitest';\nit('plays', () => {});\n" });
    const plain = await spawnCli(['test'], project);
    const sims = await spawnCli(['test', '--sims'], project);
    expect(plain.stdout).toContain('ok.test.ts');
    expect(plain.stdout).not.toContain('slow.sim.test.ts');
    expect(plain.code).toBe(0);
    expect(sims.stdout).toContain('slow.sim.test.ts');
    expect(sims.stdout).not.toContain('ok.test.ts');
    expect(sims.code).toBe(0);
  });

  it('passes a game with no sims under --sims and says so, but not a file named that is not there (#2266)', async () => {
    const project = await gameProject({});
    const [none, mistyped] = await Promise.all([spawnCli(['test', '--sims'], project), spawnCli(['test', '--sims', 'tests/typo.sim.test.ts'], project)]);
    expect(none.stdout).toContain('This game has no sims (*.sim.test.ts), so there was nothing to run.');
    expect(none.stdout + none.stderr).not.toContain('passed');
    expect(none.code).toBe(0);
    expect(mistyped.stderr).toContain('No test file matched, so nothing ran');
    expect(mistyped.code).toBe(1);
  });

  it('never says a game has no sims when a plain run finds no test in a game whose config lets that pass (#2266)', async () => {
    const project = await gameProject({ 'vite.config.ts': "import { defineGameViteConfig } from '@boardsmith/engine/vite-config';\nexport default defineGameViteConfig({ test: { passWithNoTests: true } });\n" });
    await fs.rm(join(project, 'tests/ok.test.ts'));
    const run = await spawnCli(['test'], project);
    expect(run.stdout).toContain('No test file matched, so no test ran.');
    expect(run.stdout).not.toContain('no sims');
    expect(run.code).toBe(0);
  });

  async function changedGame(files: Record<string, string>, edit: (project: string, git: (...args: string[]) => void) => Promise<void>): Promise<string> {
    const project = await gameProject({ '.gitignore': 'node_modules\n', ...files });
    await fs.rm(join(project, '.boardsmith'), { recursive: true });
    const git = (...args: string[]): void => {
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: project, stdio: 'pipe' });
    };
    git('init', '-q', '-b', 'main');
    git('add', '.');
    git('commit', '-qm', 'start');
    git('checkout', '-qb', 'work');
    await edit(project, git);
    git('add', '-A');
    git('commit', '-qm', 'change');
    return project;
  }

  it('runs under --changed only the unit tests related to the change (#1502)', async () => {
    const project = await changedGame(
      { 'src/rules.ts': 'export const n = 1;\n', 'tests/rules.test.ts': "import { it } from 'vitest';\nimport { n } from '../src/rules.js';\nit('reads', () => { void n; });\n" },
      (project) => fs.writeFile(join(project, 'src/rules.ts'), 'export const n = 2;\n'),
    );
    const run = await spawnCli(['test', '--changed', 'main'], project);
    expect(run.stdout).toContain('rules.test.ts');
    expect(run.stdout).not.toContain('ok.test.ts');
    expect(run.code).toBe(0);
  });

  it('passes under --changed a change that only renames a test into a sim, and says why no unit test applies (#1502)', async () => {
    const project = await changedGame(
      { 'tests/play.test.ts': "import { it } from 'vitest';\nit('plays', () => {});\n" },
      async (_project, git) => git('mv', 'tests/play.test.ts', 'tests/play.sim.test.ts'),
    );
    const run = await spawnCli(['test', '--changed', 'main'], project);
    expect(run.stdout).toContain('No unit test is related to this change since its merge base with main:');
    expect(run.stdout).toContain('  tests/play.sim.test.ts: a sim, which runs only under `boardsmith test --sims`');
    expect(run.stdout).toContain('  tests/play.test.ts: deleted or renamed by this change');
    expect(run.stdout).not.toContain('plays');
    expect(run.code).toBe(0);
  });

  it('passes under --changed a change to files outside src/ and a deleted source file, and says why for each (#1502 review F1, F4)', async () => {
    const project = await changedGame(
      { 'README.md': '# Game\n', 'src/old.ts': 'export const old = 1;\n' },
      async (project, git) => {
        await fs.writeFile(join(project, 'README.md'), '# Game, again\n');
        git('rm', '-q', 'src/old.ts');
      },
    );
    const run = await spawnCli(['test', '--changed', 'main'], project);
    expect(run.stdout).toContain('  README.md: outside src/, so no unit test has to import it');
    expect(run.stdout).toContain('  src/old.ts: deleted or renamed by this change');
    expect(run.code).toBe(0);
  });

  it('passes under --changed a src/ change no unit test imports, such as one guarded by its types alone, and names the file (#1757)', async () => {
    const project = await changedGame(
      { 'src/rules.ts': 'export type Side = string;\n' },
      (project) => fs.writeFile(join(project, 'src/rules.ts'), "export type Side = 'white' | 'black';\n"),
    );
    const run = await spawnCli(['test', '--changed', 'main'], project);
    expect(run.stdout).toContain('No unit test is related to this change since its merge base with main');
    expect(run.stdout).toContain('  src/rules.ts: no unit test imports it, so no test checks it');
    expect(run.code).toBe(0);
  });

  it('fails under --changed when nothing changed since the base, and says so (#1757)', async () => {
    const project = await changedGame({ 'src/rules.ts': 'export const n = 1;\n' }, (project) => fs.writeFile(join(project, 'src/rules.ts'), 'export const n = 2;\n'));
    const run = await spawnCli(['test', '--changed', 'HEAD'], project);
    expect(run.stderr).toContain('Nothing changed since the merge base with HEAD, so there is no change to test.');
    expect(run.code).toBe(1);
  });

  it('refuses a project whose vitest config would collect the chunk worktrees, and says how to fix it', async () => {
    const project = await gameProject({ 'vite.config.ts': 'export default {};\n' });
    const run = await spawnCli(['test'], project);
    expect(run.code).toBe(1);
    expect(run.stderr).toMatch(/vite\.config\.ts does not build its config with defineGameViteConfig/);
    expect(run.stderr).toMatch(/boardsmith-pipeline doctor --fix/);
    expect(run.stdout + run.stderr).not.toContain('wip.test.ts');
  });

  it('refuses a game with no tests/ directory, since a run of nothing would pass (#728)', async () => {
    const project = await gameProject({});
    await fs.rm(join(project, 'tests'), { recursive: true });
    const run = await spawnCli(['test'], project);
    expect(run.code).toBe(1);
    expect(run.stderr).toMatch(/This project has no tests\/ directory, so nothing tests it\./);
  });

  it('runs the browser suite under --browser without type-checking again, since the default run did', async () => {
    // A filter matching no browser regression, so no Chromium starts.
    const run = await spawnCli(['test', '--browser', 'no-such-browser-regression']);
    expect(run.stdout).not.toContain('Type-checking');
    expect(run.stdout + run.stderr).toContain('scripts/browser-regressions.browser-test.mjs');
  });

  it("refuses --sims in BoardSmith's own repository, which has no sims, before the type check (#1494)", async () => {
    const run = await spawnCli(['test', '--sims']);
    expect(run.code).toBe(1);
    expect(run.stderr).toMatch(/--sims runs a game's sims \(\*\.sim\.test\.ts\), and BoardSmith's own repository has none/);
    expect(run.stdout).not.toContain('Type-checking');
  });

  it('refuses --browser in a game project, which has no browser regressions, and names the command that opens it', async () => {
    const project = await gameProject({});
    const run = await spawnCli(['test', '--browser'], project);
    expect(run.code).toBe(1);
    expect(run.stderr).toMatch(/--browser runs BoardSmith's own browser regressions/);
    expect(run.stderr).toMatch(/run `boardsmith dev`/);
    expect(run.stdout).not.toContain('ok.test.ts');
  });
});

const SLOW_TEST = [
  "import { it } from 'vitest';",
  "import { writeFileSync } from 'node:fs';",
  "it('is still running when the run is stopped', async () => {",
  '  const vitest = process.ppid;',
  "  writeFileSync('slow-started', '');",
  '  while (process.ppid === vitest) await new Promise((r) => setTimeout(r, 50));',
  "  process.kill(process.pid, 'SIGKILL');",
  '}, 60_000);',
  '',
].join('\n');

const KILLS_VITEST_TEST = [
  "import { it } from 'vitest';",
  "import { existsSync } from 'node:fs';",
  "it('stops the run', async () => {",
  "  for (let i = 0; i < 600 && !existsSync('slow-started'); i++) await new Promise((r) => setTimeout(r, 50));",
  "  process.kill(process.ppid, 'SIGKILL');",
  "  process.kill(process.pid, 'SIGKILL');",
  '}, 60_000);',
  '',
].join('\n');

describe('boardsmith test reports how a run ended when vitest does not finish it (#429)', () => {

  async function logNamedIn(text: string): Promise<string> {
    const path = /Full output: (\S+)/.exec(text)?.[1];
    expect(path, text).toBeDefined();
    const log = await fs.readFile(path!, 'utf-8');
    await fs.rm(dirname(path!), { recursive: true });
    return log;
  }

  it('names the signal, the files still running, and a log that holds the whole output, when vitest is killed', async () => {
    const project = await gameProject({
      'tests/slow.test.ts': SLOW_TEST,
      'tests/kills-vitest.test.ts': KILLS_VITEST_TEST,
    });

    const run = await spawnCli(['test'], project);

    expect(run.code).toBe(1);
    // On Windows a process killed by another ends with code 1, and its parent cannot tell it was killed.
    expect(run.stderr).toContain(`vitest ${process.platform === 'win32' ? 'exited with code 1' : 'was stopped by SIGKILL'} before it finished, so this run has no result.`);
    expect(run.stderr).toMatch(/Still running when it stopped \(\d\):/);
    expect(run.stderr).toContain('  tests/slow.test.ts');
    expect(run.stderr).toContain('  tests/kills-vitest.test.ts');
    const log = await logNamedIn(run.stderr);
    expect(log).toContain('RUN  v');
    expect(run.stdout).toContain('RUN  v');
  });

  it('names a file whose worker died, which vitest finishes the run without', async () => {
    const project = await gameProject({
      'tests/worker-dies.test.ts':
        "import { it } from 'vitest';\nit('ends its own worker', () => { process.kill(process.pid, 'SIGKILL'); });\n",
    });

    const run = await spawnCli(['test'], project);

    expect(run.code).toBe(1);
    expect(run.stderr).toContain('vitest finished, but 1 test file never reported a result:\n  tests/worker-dies.test.ts');
    expect(await logNamedIn(run.stderr)).toContain(`Worker exited unexpectedly with ${process.platform === 'win32' ? 'exit code 1' : 'signal SIGKILL'}`);
  });

  it("names the failing file of an ordinary failure, keeping only the last failed run's record, in the project (#2095)", async () => {
    const project = await gameProject({
      'tests/fails.test.ts': "import { it, expect } from 'vitest';\nit('fails', () => { expect(1).toBe(2); });\n",
    });
    const records = join(await fs.realpath(project), '.boardsmith');

    await spawnCli(['test'], project);
    const run = await spawnCli(['test'], project);

    expect(run.code).toBe(1);
    expect(run.stderr).toContain('Tests failed in 1 file:\n  tests/fails.test.ts');
    expect(run.stderr).toContain(`Full output: ${join(records, 'last-test-run', 'output.log')}`);
    expect((await fs.readdir(records)).filter((name) => name.includes('test-run'))).toEqual(['last-test-run']);
    expect(await logNamedIn(run.stderr)).toContain('fails.test.ts');
  });

  it('fails a file that passes in one test project and fails in another, whichever finishes first (#2124)', async () => {
    const project = await gameProject({
      'vite.config.ts':
        "import { defineGameViteConfig } from '@boardsmith/engine/vite-config';\n" +
        "export default defineGameViteConfig({ test: { projects: [\n" +
        "  { extends: true, test: { name: 'passes', sequence: { groupOrder: 0 } } },\n" +
        "  { extends: true, test: { name: 'fails', env: { FAIL: '1' }, sequence: { groupOrder: 1 } } },\n" +
        "] } });\n",
      'tests/ok.test.ts': "import { it, expect } from 'vitest';\nit('holds unless told', () => { expect(process.env.FAIL).toBeUndefined(); });\n",
    });

    const run = await spawnCli(['test'], project);

    expect(run.stderr).toContain('Tests failed in 1 file:\n  tests/ok.test.ts');
    expect(run.code).toBe(1);
  });

  it('leaves no record behind when the run is interrupted (#2095)', async () => {
    const project = await gameProject({ 'tests/slow.test.ts': SLOW_TEST });
    const { FORCE_TTY: _workerTty, ...env } = process.env;
    // The IPC channel carries the stop on Windows, where a signal from another process ends the CLI before its handler runs.
    const cli = spawn(process.execPath, [CLI_BIN, 'test'], { cwd: project, env, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const exited = once(cli, 'exit');
    while (!existsSync(join(project, 'slow-started'))) await delay(50);
    requestStop(cli, 'SIGINT');
    await exited;

    expect((await fs.readdir(join(project, '.boardsmith'))).filter((name) => name !== 'worktrees')).toEqual([]);
  });

  it('leaves no record behind when the run passes', async () => {
    const project = await gameProject({});

    const run = await spawnCli(['test'], project);

    expect(run.code).toBe(0);
    expect(run.stdout + run.stderr).not.toContain('Full output:');
    expect((await fs.readdir(join(project, '.boardsmith'))).filter((name) => name.includes('test-run'))).toEqual([]);
  });
});
