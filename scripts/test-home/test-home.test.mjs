import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { VITEST_PERMISSIONS, fixtureSandbox } from '../../src/testing/fixture-sandbox.test-helper.ts';
import vitestConfig from '../../vitest.config.ts';
import browserConfig from '../../vitest.browser.config.ts';
import { playwrightBrowsers } from './test-home.mjs';
// Imported so `--changed` runs this file when the code its nested runs load changes.
import '../../src/cli/lib/config.ts';
import '../../src/cli/commands/role-agent-files.ts';

import.meta.glob(['./*.mjs', '!./*.test.mjs', '/bin/boardsmith.js', '/src/cli/commands/publish.ts']);

const REPO = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const GLOBAL_SETUP = 'scripts/test-home/global-setup.mjs';
const REFUSAL = 'scripts/test-home/refuse-real-home.mjs';
const SAVED = JSON.stringify({ apiKeys: { dev: 'spk_the-developers-own-key' } });

// spawnSync holds up vitest's own time limits, so each run carries one, under the 240 seconds its test has.
const HANG_GUARD = { timeout: 180_000, killSignal: 'SIGKILL' };

// Runs a test file from a home folder standing in for the developer's, with a key saved in it.
function runVitest({ globalSetup, body, extraEnv = {}, starter = [join(REPO, 'node_modules', 'vitest', 'vitest.mjs'), 'run'] }) {
  const { root, env } = fixtureSandbox('bs-test-home-run-', { tools: ['git', 'npm'] });
  const home = env.HOME;
  const project = join(root, 'project');
  mkdirSync(join(home, '.boardsmith'));
  mkdirSync(join(home, '.config', 'git'), { recursive: true });
  mkdirSync(project);
  writeFileSync(join(home, '.boardsmith', 'config.json'), SAVED);
  writeFileSync(join(home, '.config', 'git', 'ignore'), 'ignored-everywhere\n');
  writeFileSync(join(home, '.gitconfig'), '[user]\n\tname = The Developer\n[safe]\n\tdirectory = *\n\tdirectory =\n\tdirectory = /a/shared/checkout\n');
  symlinkSync(join(REPO, 'node_modules'), join(project, 'node_modules'), 'junction');
  writeFileSync(join(project, 'package.json'), '{ "private": true }\n');
  writeFileSync(
    join(project, 'vitest.config.mjs'),
    `export default { test: { include: ['*.test.mjs'], testTimeout: 60_000, globalSetup: ${JSON.stringify(globalSetup)}, ` +
      `setupFiles: [${JSON.stringify(join(REPO, REFUSAL))}] } };\n`,
  );
  writeFileSync(join(project, 'saves.test.mjs'), body);
  const run = spawnSync(process.execPath, starter, {
    ...HANG_GUARD,
    cwd: project,
    encoding: 'utf8',
    env: {
      ...env,
      NODE_OPTIONS: env.NODE_OPTIONS + VITEST_PERMISSIONS,
      NO_COLOR: '1',
      CODEX_HOME: join(home, '.codex'),
      XDG_CONFIG_HOME: join(home, '.config'),
      NPM_CONFIG_CACHE: join(home, '.npm'),
      NPM_CONFIG_PREFIX: join(home, '.npm-global'),
      npm_config_userconfig: join(home, '.npmrc'),
      npm_config_pack_destination: home,
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'core.excludesFile',
      GIT_CONFIG_VALUE_0: join(home, '.config', 'git', 'ignore'),
      ...extraEnv,
    },
  });
  if (run.error) throw new Error(`The nested run did not finish: ${run.error.message}\n${run.stdout}${run.stderr}`);
  return {
    status: run.status,
    output: run.stdout + run.stderr,
    savedKey: readFileSync(join(home, '.boardsmith', 'config.json'), 'utf8'),
    // Not the whole folder: vitest keeps a token of its own there, written before any setup runs.
    leftInHome: readdirSync(home).filter((name) => /^\.(npm|codex)/.test(name)),
    leftInTemp: readdirSync(join(root, 'tmp')).filter((name) => name.startsWith('bs-test-home-')),
    ran: existsSync(join(project, 'ran.txt')),
  };
}

const IMPORTS = [
  "import { expect, it } from 'vitest';",
  "import { execFileSync, spawnSync } from 'node:child_process';",
  "import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';",
  "import { homedir } from 'node:os';",
  "import { basename, join } from 'node:path';",
  `import { saveApiKey } from ${JSON.stringify(pathToFileURL(join(REPO, 'src', 'cli', 'lib', 'config.ts')).href)};`,
  `import { userHomeTarget } from ${JSON.stringify(pathToFileURL(join(REPO, 'src', 'cli', 'commands', 'role-agent-files.ts')).href)};`,
  // Each stops itself: the outer guard kills vitest, not what its tests started.
  "const GUARD = { encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' };",
  "const saved = () => JSON.parse(readFileSync(join(homedir(), '.boardsmith', 'config.json'), 'utf8')).apiKeys.dev;",
];

const SAVES_KEYS = [
  ...IMPORTS,
  "it('saves a key in the test process', () => {",
  "  saveApiKey('dev', 'spk_from-a-test');",
  "  expect(saved()).toBe('spk_from-a-test');",
  '});',
  "it('saves a key through a CLI process', () => {",
  "  mkdirSync('game/src/ui', { recursive: true });",
  "  writeFileSync('game/package.json', JSON.stringify({ name: 'game', version: '1.0.0', type: 'module' }));",
  "  writeFileSync('game/boardsmith.json', JSON.stringify({ name: 'game', displayName: 'Game', publisher: 'acme' }));",
  // It saves the key, then stops at a game it cannot build, so it reaches no platform.
  `  const run = spawnSync(process.execPath, [${JSON.stringify(join(REPO, 'bin', 'boardsmith.js'))}, 'publish', '--dev', '--preview', '--api-key', 'spk_from-the-cli'], { ...GUARD, cwd: 'game' });`,
  "  expect(run.stdout, run.stdout + run.stderr).toContain('API key saved for dev.');",
  "  expect(saved()).toBe('spk_from-the-cli');",
  '});',
  "it('keeps Codex and other programs in the same folder', () => {",
  "  expect(userHomeTarget().codexHome).toBe(join(homedir(), '.codex'));",
  "  expect(process.env.XDG_CONFIG_HOME).toBeUndefined();",
  '});',
  "it('keeps npm in the same folder, and lets git commit', () => {",
  "  const npm = (name) => execFileSync('npm', ['config', 'get', name], { ...GUARD, shell: process.platform === 'win32' }).trim();",
  "  for (const name of ['cache', 'globalconfig', 'prefix', 'userconfig']) expect(npm(name), name).toContain(homedir());",
  "  expect(npm('pack-destination')).toBe('.');",
  "  mkdirSync('repo');",
  "  execFileSync('git', ['init', '-q'], { ...GUARD, cwd: 'repo' });",
  "  execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'x'], { ...GUARD, cwd: 'repo' });",
  '});',
  "it('keeps what the developer told git to trust and ignore', () => {",
  "  const git = (...args) => execFileSync('git', args, { ...GUARD, cwd: 'repo' }).trim();",
  "  expect(git('config', '--get-all', 'safe.directory')).toBe(['*', '', '/a/shared/checkout'].join(String.fromCharCode(10)));",
  "  writeFileSync('repo/ignored-everywhere', '');",
  "  expect(git('status', '--porcelain')).toBe('');",
  "  expect(git('check-ignore', '-v', 'ignored-everywhere'), 'git read the real home').toContain(basename(homedir()));",
  '});',
  "it('ran', () => writeFileSync('ran.txt', ''));",
].join('\n');

// Runs vitest in a process that goes on after it, and then says which home folders are left.
const GOES_ON = ['--input-type=module', '-e', `
  import { readdirSync } from 'node:fs';
  import { tmpdir } from 'node:os';
  import { startVitest } from 'vitest/node';
  const vitest = await startVitest('test', [], { watch: false }).catch((error) => console.log(String(error)));
  await vitest?.close();
  console.log('left behind: ' + JSON.stringify(readdirSync(tmpdir()).filter((name) => name.startsWith('bs-test-home-'))));`];

describe('no test can write to the real home folder (#2256)', () => {
  it('saves keys, from the test and from a CLI process, in a home folder the run makes and deletes', () => {
    const run = runVitest({ globalSetup: [join(REPO, GLOBAL_SETUP)], body: SAVES_KEYS });

    expect(run.savedKey).toBe(SAVED);
    expect(run.status, run.output).toBe(0);
    expect(run.leftInHome).toEqual([]);
    expect(run.leftInTemp).toEqual([]);
  }, 240_000);

  it('deletes the home folder when another global setup fails the run as it ends', () => {
    const failing = `data:text/javascript,${encodeURIComponent("export const teardown = () => { throw new Error('a guard failed the run'); };")}`;
    const run = runVitest({ globalSetup: [join(REPO, GLOBAL_SETUP), failing], body: SAVES_KEYS });

    expect(run.output).toContain('a guard failed the run');
    expect(run.leftInTemp).toEqual([]);
  }, 240_000);

  it('deletes the home folder when git cannot write its settings there', () => {
    const run = runVitest({ globalSetup: [join(REPO, GLOBAL_SETUP)], body: SAVES_KEYS, extraEnv: { GIT_CONFIG_COUNT: 'not a number' }, starter: GOES_ON });

    expect(run.output).toContain('GIT_CONFIG_COUNT');
    expect(run.ran).toBe(false);
    expect(run.output).toContain('left behind: []');
  }, 240_000);

  it('deletes the home folder when vitest closes and the process goes on, as a watch run restarting does', () => {
    const run = runVitest({ globalSetup: [join(REPO, GLOBAL_SETUP)], body: SAVES_KEYS, starter: GOES_ON });

    expect(run.ran, run.output).toBe(true);
    expect(run.output).toContain('left behind: []');
  }, 240_000);

  it('runs no test when the config leaves the global setup out', () => {
    const run = runVitest({ globalSetup: [], body: SAVES_KEYS });

    expect(run.savedKey).toBe(SAVED);
    expect(run.status, run.output).not.toBe(0);
    expect(run.output).toContain(GLOBAL_SETUP);
    expect(run.ran).toBe(false);
  }, 240_000);

  it.each([
    ['vitest.config.ts', vitestConfig],
    ['vitest.browser.config.ts', browserConfig],
  ])('%s makes the home folder and refuses to run without it', (_, { test }) => {
    expect(test.globalSetup[0]).toBe(GLOBAL_SETUP);
    expect(test.setupFiles[0]).toBe(REFUSAL);
  });

  it("finds Playwright's browsers where Playwright does", () => {
    const { PLAYWRIGHT_BROWSERS_PATH: _, ...env } = process.env;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', "import { chromium } from '@playwright/test'; console.log(chromium.executablePath());"], { ...HANG_GUARD, cwd: REPO, encoding: 'utf8', env });
    expect(run.stdout, run.stderr).toContain(playwrightBrowsers());
  }, 240_000);
});
