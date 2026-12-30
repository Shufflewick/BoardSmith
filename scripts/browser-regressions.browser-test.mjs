import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { VITEST_PERMISSIONS, fixtureSandbox } from '../src/testing/fixture-sandbox.test-helper.ts';
import { browserScripts, runUntilHung } from './browser-harness.mjs';

const SCRIPTS = dirname(fileURLToPath(import.meta.url));

// A hang guard for one script, not a budget: the slowest takes about two minutes.
const HANG_GUARD_MS = 600_000;

const STOP_GRACE_MS = 30_000;

// A hang guard: a hand-run script here launches no browser and takes seconds.
const HAND_RUN_MS = 120_000;

describe('the browser regressions', () => {
  it.each(browserScripts())('%s passes in the browsers it names', async (name) => {
    // The guard is the script's, not the case's: a case vitest times out loses what the script printed (#1645).
    const run = await runUntilHung([join(SCRIPTS, name)], { hung: () => delay(HANG_GUARD_MS, undefined, { ref: false }), stopGraceMs: STOP_GRACE_MS });
    expect(run.hung, `node scripts/${name} was still running after ${HANG_GUARD_MS / 60_000} minutes, so it was stopped. What it printed:\n${run.output}`).toBe(false);
    expect(run.code, `node scripts/${name} failed:\n${run.output}`).toBe(0);
  }, HANG_GUARD_MS + STOP_GRACE_MS + 10_000);

  // Windows ends a stopped script at once, running no handler.
  it.each(process.platform === 'win32' ? ['ends'] : ['ends', 'is stopped'])('a script run by hand keeps out of the real home folder, and deletes its own when it %s (#2256)', async (how) => {
    const { env } = fixtureSandbox('bs-browser-home-');
    const source = `
      import { runBrowserRegression } from './scripts/browser-harness.mjs';
      await runBrowserRegression({ script: 'saves-a-key-browser.mjs', site: true }, async () => {
        const { configFile, saveApiKey } = await import('./src/cli/lib/config.ts');
        saveApiKey('dev', 'spk_from-a-browser-script');
        console.log('saved in ' + configFile());
        ${how === 'ends' ? 'return 0;' : 'await new Promise((resolve) => setTimeout(resolve, 2 ** 31 - 1));'}
      });`;
    const savedThenWaits = (child) => new Promise((resolve) => child.stdout.on('data', (chunk) => how === 'is stopped' && String(chunk).includes('saved in') && resolve()));
    const run = await runUntilHung(['--input-type=module', '-e', source], {
      hung: (child) => Promise.race([savedThenWaits(child), delay(HAND_RUN_MS, undefined, { ref: false })]),
      stopGraceMs: STOP_GRACE_MS,
      env: { ...env, NODE_OPTIONS: env.NODE_OPTIONS + VITEST_PERMISSIONS },
    });
    expect(run, run.output).toMatchObject(how === 'ends' ? { hung: false, code: 0 } : { hung: true });
    const saved = /saved in (.+)/.exec(run.output)[1];
    expect(readdirSync(env.HOME)).toEqual([]);
    expect(existsSync(dirname(dirname(saved))), `${saved} is still there after the script`).toBe(false);
  }, HAND_RUN_MS + STOP_GRACE_MS + 10_000);
});
