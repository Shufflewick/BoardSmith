import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

// Each can name a place in the real home; without it, the program that reads it looks under HOME.
const NAMES_A_PLACE = /^(CODEX_HOME|GIT_CONFIG_GLOBAL|XDG_(CACHE|CONFIG|DATA|STATE)_HOME|npm_config_(cache|userconfig))$/i;

// Where Playwright keeps its browsers when PLAYWRIGHT_BROWSERS_PATH does not say.
export function playwrightBrowsers() {
  const caches = {
    darwin: () => join(homedir(), 'Library', 'Caches'),
    win32: () => process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'),
  }[process.platform] ?? (() => process.env.XDG_CACHE_HOME || join(homedir(), '.cache'));
  return join(caches(), 'ms-playwright');
}

/** Points this process, and every process it starts, at an empty home folder of its own until `restore()`. */
export function useTestHome() {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'bs-test-home-')));
  const variables = {
    HOME: home,
    USERPROFILE: home,
    PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH || playwrightBrowsers(),
  };
  for (const name of Object.keys(process.env)) if (NAMES_A_PLACE.test(name)) variables[name] = undefined;
  if (process.platform === 'win32') {
    variables.APPDATA = join(home, 'AppData', 'Roaming');
    variables.LOCALAPPDATA = join(home, 'AppData', 'Local');
    for (const dir of [variables.APPDATA, variables.LOCALAPPDATA]) mkdirSync(dir, { recursive: true });
  }
  // Git refuses to commit for nobody, and tests commit.
  writeFileSync(join(home, '.gitconfig'), '[user]\n\tname = BoardSmith Tests\n\temail = tests@example.com\n');

  const before = Object.fromEntries(Object.keys(variables).map((name) => [name, process.env[name]]));
  setVariables(variables);
  return {
    home,
    restore() {
      setVariables(before);
      rmSync(home, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 });
    },
  };
}

function setVariables(variables) {
  for (const [name, value] of Object.entries(variables)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}
