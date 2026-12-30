import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { tempTree } from '../src/testing/temp-tree.test-helper.ts';
import { browserScripts, runUntilHung } from './browser-harness.mjs';

const SCRIPTS = dirname(fileURLToPath(import.meta.url));

// A hang guard for one script, not a budget: the slowest takes about two minutes.
const HANG_GUARD_MS = 600_000;

const STOP_GRACE_MS = 30_000;

describe('the browser regressions', () => {
  it.each(browserScripts())('%s passes in the browsers it names', async (name) => {
    // The guard is the script's, not the case's: a case vitest times out loses what the script printed (#1645).
    const run = await runUntilHung([join(SCRIPTS, name)], { hung: () => delay(HANG_GUARD_MS, undefined, { ref: false }), stopGraceMs: STOP_GRACE_MS });
    expect(run.hung, `node scripts/${name} was still running after ${HANG_GUARD_MS / 60_000} minutes, so it was stopped. What it printed:\n${run.output}`).toBe(false);
    expect(run.code, `node scripts/${name} failed:\n${run.output}`).toBe(0);
  }, HANG_GUARD_MS + STOP_GRACE_MS + 10_000);

  it('a script run by hand saves nothing in the home folder of whoever ran it (#2256)', () => {
    const home = tempTree('bs-browser-home-');
    const source = `
      import { runBrowserRegression } from './scripts/browser-harness.mjs';
      await runBrowserRegression({ script: 'saves-a-key-browser.mjs', site: true }, async () => {
        const { configFile, saveApiKey } = await import('./src/cli/lib/config.ts');
        saveApiKey('dev', 'spk_from-a-browser-script');
        console.log('saved in ' + configFile());
        return 0;
      });`;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', source], { cwd: join(SCRIPTS, '..'), encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home } });
    expect(run.status, run.stdout + run.stderr).toBe(0);
    expect(existsSync(join(home, '.boardsmith'))).toBe(false);
    const saved = /saved in (.+)/.exec(run.stdout)[1];
    expect(existsSync(saved), `${saved} is still there after the script`).toBe(false);
  }, 120_000);
});
