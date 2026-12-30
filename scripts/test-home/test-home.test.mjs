import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tempTree } from '../../src/testing/temp-tree.test-helper.ts';
import vitestConfig from '../../vitest.config.ts';
import browserConfig from '../../vitest.browser.config.ts';
import { playwrightBrowsers } from './test-home.mjs';
// Imported so `--changed` runs this file when the code its nested runs load changes.
import '../../src/cli/lib/config.ts';

import.meta.glob(['./*.mjs', '!./*.test.mjs', '/bin/boardsmith.js', '/src/cli/commands/publish.ts']);

const REPO = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const GLOBAL_SETUP = 'scripts/test-home/global-setup.mjs';
const REFUSAL = 'scripts/test-home/refuse-real-home.mjs';
const SAVED = JSON.stringify({ apiKeys: { dev: 'spk_the-developers-own-key' } });

// A home folder standing in for the developer's, with a key saved in it.
function standInHome() {
  const home = tempTree('bs-stand-in-home-');
  mkdirSync(join(home, '.boardsmith'));
  writeFileSync(join(home, '.boardsmith', 'config.json'), SAVED);
  return home;
}

function runVitest(home, { globalSetup, body }) {
  const root = tempTree('bs-test-home-run-');
  symlinkSync(join(REPO, 'node_modules'), join(root, 'node_modules'), 'junction');
  writeFileSync(join(root, 'package.json'), '{ "private": true }\n');
  writeFileSync(
    join(root, 'vitest.config.mjs'),
    `export default { test: { include: ['*.test.mjs'], globalSetup: ${JSON.stringify(globalSetup)}, ` +
      `setupFiles: [${JSON.stringify(join(REPO, REFUSAL))}] } };\n`,
  );
  writeFileSync(join(root, 'saves.test.mjs'), body);
  const run = spawnSync(process.execPath, [join(REPO, 'node_modules', 'vitest', 'vitest.mjs'), 'run'], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      NO_COLOR: '1',
      HOME: home,
      USERPROFILE: home,
      CODEX_HOME: join(home, '.codex'),
      XDG_CONFIG_HOME: join(home, '.config'),
      NPM_CONFIG_CACHE: join(home, '.npm'),
      npm_config_userconfig: join(home, '.npmrc'),
    },
  });
  return { root, status: run.status, output: run.stdout + run.stderr };
}

const IMPORTS = [
  "import { expect, it } from 'vitest';",
  "import { execFileSync, spawnSync } from 'node:child_process';",
  "import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';",
  "import { homedir } from 'node:os';",
  "import { join } from 'node:path';",
  `import { saveApiKey } from ${JSON.stringify(pathToFileURL(join(REPO, 'src', 'cli', 'lib', 'config.ts')).href)};`,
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
  `  const run = spawnSync(process.execPath, [${JSON.stringify(join(REPO, 'bin', 'boardsmith.js'))}, 'publish', '--dev', '--preview', '--api-key', 'spk_from-the-cli'], { cwd: 'game', encoding: 'utf8' });`,
  "  expect(run.stdout, run.stdout + run.stderr).toContain('API key saved for dev.');",
  "  expect(saved()).toBe('spk_from-the-cli');",
  '});',
  "it('keeps npm in the same folder, and lets git commit', () => {",
  "  const npm = (name) => execFileSync('npm', ['config', 'get', name], { encoding: 'utf8', shell: process.platform === 'win32' }).trim();",
  "  expect(npm('cache')).toContain(homedir());",
  "  expect(npm('userconfig')).toContain(homedir());",
  "  mkdirSync('repo');",
  "  execFileSync('git', ['init', '-q'], { cwd: 'repo' });",
  "  execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'x'], { cwd: 'repo' });",
  '});',
  "it('says where home was', () => writeFileSync('home.txt', homedir()));",
].join('\n');

describe('no test can write to the real home folder (#2256)', () => {
  it('saves keys, from the test and from a CLI process, in a home folder the run makes and deletes', () => {
    const home = standInHome();
    const run = runVitest(home, { globalSetup: [join(REPO, GLOBAL_SETUP)], body: SAVES_KEYS });

    expect(readFileSync(join(home, '.boardsmith', 'config.json'), 'utf8')).toBe(SAVED);
    // Not the whole folder: vitest keeps a token of its own there, written before any setup runs.
    expect(readdirSync(home).filter((name) => /^\.(npm|codex|gitconfig)/.test(name))).toEqual([]);
    expect(run.status, run.output).toBe(0);
    const used = readFileSync(join(run.root, 'home.txt'), 'utf8');
    expect(used).not.toBe(home);
    expect(existsSync(used), `${used} is still there after the run`).toBe(false);
  }, 120_000);

  it('runs no test when the config leaves the global setup out', () => {
    const home = standInHome();
    const run = runVitest(home, { globalSetup: [], body: SAVES_KEYS });

    expect(readFileSync(join(home, '.boardsmith', 'config.json'), 'utf8')).toBe(SAVED);
    expect(run.status, run.output).not.toBe(0);
    expect(run.output).toContain(GLOBAL_SETUP);
    expect(existsSync(join(run.root, 'home.txt'))).toBe(false);
  }, 120_000);

  it.each([
    ['vitest.config.ts', vitestConfig],
    ['vitest.browser.config.ts', browserConfig],
  ])('%s makes the home folder and refuses to run without it', (_, { test }) => {
    expect(test.globalSetup[0]).toBe(GLOBAL_SETUP);
    expect(test.setupFiles[0]).toBe(REFUSAL);
  });

  it("finds Playwright's browsers where Playwright does", () => {
    const { PLAYWRIGHT_BROWSERS_PATH: _, ...env } = process.env;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', "import { chromium } from '@playwright/test'; console.log(chromium.executablePath());"], { cwd: REPO, encoding: 'utf8', env });
    expect(run.stdout, run.stderr).toContain(playwrightBrowsers());
  });
});
