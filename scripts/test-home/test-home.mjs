import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

// Each can name a place in the real home, as many of npm's settings can; without it, the program that reads it looks under HOME.
const NAMES_A_PLACE = /^(CODEX_HOME|GIT_CONFIG_(COUNT|GLOBAL|PARAMETERS)|XDG_(CACHE|CONFIG|DATA|STATE)_HOME|npm_config_.*)$/i;

// Where Playwright keeps its browsers when PLAYWRIGHT_BROWSERS_PATH does not say.
export function playwrightBrowsers() {
  const caches = {
    darwin: () => join(homedir(), 'Library', 'Caches'),
    win32: () => process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'),
  }[process.platform] ?? (() => process.env.XDG_CACHE_HOME || join(homedir(), '.cache'));
  return join(caches(), 'ms-playwright');
}

// What git needs from the developer's settings to work in this checkout: the folders it trusts and the files it ignores.
function gitSettings() {
  const read = (...args) => (spawnSync('git', ['config', '--global', '--includes', '--type=path', '--null', ...args], { encoding: 'utf8' }).stdout ?? '').split('\0').slice(0, -1);
  const [excludesFile = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'git', 'ignore')] = read('--get', 'core.excludesFile');
  const settings = [
    // An empty one takes back the trust given above it, so order and empties are kept.
    ...read('--get-all', 'safe.directory').map((folder) => ['safe.directory', folder]),
    // Git refuses to commit for nobody, and tests commit.
    ['user.name', 'BoardSmith Tests'],
    ['user.email', 'tests@example.com'],
  ];
  return { excludesFile, settings };
}

// Lasts until `restore()` or the process exits, and covers every process started meanwhile, since each inherits the variables.
export function useTestHome() {
  const { excludesFile, settings } = gitSettings();
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'bs-test-home-')));
  let before = {};
  const restore = () => {
    process.off('exit', restore);
    setVariables(before);
    rmSync(home, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 });
  };
  // For a run that never gets to restore(): vitest skips the teardowns left once one throws, which is how the guards fail a run.
  process.once('exit', restore);

  try {
    // A copy where git looks unasked, so no test reads the real one.
    mkdirSync(join(home, '.config', 'git'), { recursive: true });
    if (existsSync(excludesFile)) writeFileSync(join(home, '.config', 'git', 'ignore'), readFileSync(excludesFile));
    for (const [name, value] of settings) execFileSync('git', ['config', '--file', join(home, '.gitconfig'), '--add', name, value]);

    const variables = {
      ...Object.fromEntries(Object.keys(process.env).filter((name) => NAMES_A_PLACE.test(name)).map((name) => [name, undefined])),
      HOME: home,
      USERPROFILE: home,
      // npm keeps it beside node, which a version manager keeps in the real home.
      npm_config_prefix: join(home, '.npm-global'),
      PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH || playwrightBrowsers(),
    };
    if (process.platform === 'win32') {
      variables.APPDATA = join(home, 'AppData', 'Roaming');
      variables.LOCALAPPDATA = join(home, 'AppData', 'Local');
      for (const dir of [variables.APPDATA, variables.LOCALAPPDATA]) mkdirSync(dir, { recursive: true });
    }

    before = Object.fromEntries(Object.keys(variables).map((name) => [name, process.env[name]]));
    setVariables(variables);
  } catch (error) {
    restore();
    throw error;
  }
  return { home, restore };
}

function setVariables(variables) {
  for (const [name, value] of Object.entries(variables)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}
