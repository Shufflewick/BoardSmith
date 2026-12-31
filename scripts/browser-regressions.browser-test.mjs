import { describe, it, expect } from 'vitest';
import { readdirSync } from 'node:fs';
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

  // Runs a script that names each folder it removes, and whose body does what `body` says.
  async function runByHand(serves, body, hung) {
    const { env } = fixtureSandbox('bs-browser-home-', { tools: ['git', 'npm'] });
    const source = `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      import { runBrowserRegression } from './scripts/browser-harness.mjs';
      const remove = fs.rmSync;
      fs.rmSync = (path, options) => { console.log('removed ' + path); remove(path, options); };
      syncBuiltinESMExports();
      await runBrowserRegression({ script: 'by-hand-browser.mjs', ${serves}: true }, async () => { ${body} });`;
    // A game's fixture links its packages, which node refuses under the write limit, so only the site's script may write to its home.
    const NODE_OPTIONS = serves === 'site' ? env.NODE_OPTIONS + VITEST_PERMISSIONS : '';
    const run = await runUntilHung(['--input-type=module', '-e', source], { hung, stopGraceMs: STOP_GRACE_MS, env: { ...env, NODE_OPTIONS } });
    return { ...run, leftInHome: readdirSync(env.HOME), leftInTemp: readdirSync(env.TMPDIR).filter((name) => name.startsWith('bs-test-home-')) };
  }

  const SAVE_A_KEY = "const { saveApiKey } = await import('./src/cli/lib/config.ts'); saveApiKey('dev', 'spk_from-a-browser-script');";
  const SAY_READY = "console.log('body ran');";
  const NEVER_END = 'await new Promise((resolve) => setTimeout(resolve, 2 ** 31 - 1));';

  it('a script run by hand keeps out of the real home folder, and deletes its own (#2256)', async () => {
    const run = await runByHand('site', `${SAVE_A_KEY} ${SAY_READY} return 0;`, () => delay(HAND_RUN_MS, undefined, { ref: false }));
    expect(run, run.output).toMatchObject({ hung: false, code: 0, leftInHome: [], leftInTemp: [] });
    expect(run.output).toContain('body ran');
  }, HAND_RUN_MS + STOP_GRACE_MS + 10_000);

  // Windows ends a stopped script at once, running no handler.
  it.skipIf(process.platform === 'win32').each([
    ['site', `${SAVE_A_KEY} ${SAY_READY} ${NEVER_END}`],
    ['realtime', `${SAY_READY} ${NEVER_END}`],
  ])('a script serving the %s fixture deletes its home folder when it is stopped (#2256)', async (serves, body) => {
    const bodyRan = (child) => new Promise((resolve) => child.stdout.on('data', (chunk) => String(chunk).includes('body ran') && resolve()));
    const run = await runByHand(serves, body, (child) => Promise.race([bodyRan(child), delay(HAND_RUN_MS, undefined, { ref: false })]));
    expect(run.output, 'the script was stopped before its body ran').toContain('body ran');
    expect(run, run.output).toMatchObject({ hung: true, leftInHome: [], leftInTemp: [] });
    // A game's host may still write there, so the folder goes after the host has stopped and its game is removed.
    if (serves === 'realtime') expect(run.output).toMatch(/removed .*bs-realtime-fixture-[^]*removed .*bs-test-home-/);
  }, HAND_RUN_MS + STOP_GRACE_MS + 10_000);
});
