import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { useTestHome } from './test-home/test-home.mjs';

const SCRIPTS = dirname(fileURLToPath(import.meta.url));

async function loadChromium() {
  const { playwrightChromium, browserProblem } = await import('../src/cli/commands/smoke.ts');
  const browser = await playwrightChromium(join(SCRIPTS, '..'));
  const problem = browserProblem(browser);
  if (problem) {
    console.error(`${problem.summary}\n  ${problem.next}`);
    process.exit(1);
  }
  const { TOUCH_SCREEN } = await import('../src/testing/realtime-smoke-log.ts');
  return { chromium: browser.chromium, touchScreen: TOUCH_SCREEN };
}

async function loadPlaywrights(engine, script) {
  const { [engine]: browser } = await import('@playwright/test');
  if (!existsSync(browser.executablePath())) {
    console.error(
      `The ${engine} ${script} also runs in is not installed: Playwright looks for it at ${browser.executablePath()}, and nothing is there.\n` +
        `  Run \`npx playwright install ${engine}\` in the BoardSmith checkout, then: node scripts/${script}`,
    );
    process.exit(1);
  }
  return browser;
}

export const browserScripts = () =>
  readdirSync(SCRIPTS)
    .filter((name) => name.endsWith('-browser.mjs'))
    .sort();

export async function runUntilHung(args, { hung, stopGraceMs, env = process.env }) {
  const child = spawn(process.execPath, args, { cwd: join(SCRIPTS, '..'), env });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', (text) => (output += text));
  }
  // 'close', not 'exit': it waits for the output still in the pipes, the last words a stopped script prints.
  const exited = once(child, 'close');
  const ended = await Promise.race([exited, hung(child).then(() => null)]);
  if (ended) return { hung: false, code: ended[0], output };
  child.kill('SIGTERM');
  const killer = setTimeout(() => child.kill('SIGKILL'), stopGraceMs);
  await exited;
  clearTimeout(killer);
  return { hung: true, code: null, output };
}

export function recordRealtimeFrames(page) {
  return recordDevFrames(page, '/__boardsmith/realtime');
}

function recordDevFrames(page, path) {
  const sent = [];
  const received = [];
  page.on('websocket', (ws) => {
    if (new URL(ws.url()).pathname !== path) return;
    ws.on('framesent', ({ payload }) => sent.push(readFrame(String(payload))));
    ws.on('framereceived', ({ payload }) => received.push(readFrame(String(payload))));
  });
  return { sent, received };
}

function readFrame(text) {
  try {
    const frame = JSON.parse(text);
    if (frame !== null && typeof frame === 'object') return frame;
  } catch {
    // Not JSON: kept as text below.
  }
  return { unparsed: text };
}

// A phone keeps Game controls in its menu bar, which the strip's menu button opens (#2084); wider screens show it in the sidebar.
export async function setPhoneMenu(frame, open) {
  const toggle = frame.locator('[data-testid="bs-menu-toggle"]');
  if (!(await toggle.isVisible())) return;
  if ((await toggle.getAttribute('aria-expanded') === 'true') !== open) await toggle.click();
}

// A phone strip whose host draws no control over the frame keeps no corner for one, so its menu button sits at the right edge.
export async function assertMenuAtEdge(frame) {
  const gap = await frame.locator('[data-testid="bs-menu-toggle"]').evaluate((toggle) => toggle.ownerDocument.documentElement.clientWidth - toggle.getBoundingClientRect().right);
  assert(gap <= 7, `the menu button stops ${gap}px short of the screen's right edge`);
}

// Two players may share a long name and be told apart only by the seat at its end (#2271), so where a page draws a name, a long one is drawn whole.
export async function assertLongNameWhole(name) {
  const cut = await name.evaluate((el) => {
    const { textContent } = el;
    el.textContent = 'Maximiliana_Featherstonehaugh_the_Unabridged_and_Never_Hyphenated (seat 2)';
    const { scrollWidth, clientWidth, parentElement } = el;
    const past = el.getBoundingClientRect().right - parentElement.getBoundingClientRect().right;
    el.textContent = textContent;
    return Math.max(scrollWidth - clientWidth, Math.round(past));
  });
  assert(cut <= 0, `${cut}px of a long name is cut off`);
}

const results = [];

let engineName = 'chromium';

let waitingOn = null;
let lastDone = 'nothing yet';

// Imported by the hang test's spawned script.
export async function step(name, body) {
  const outer = waitingOn;
  waitingOn = name;
  try {
    return await body();
  } finally {
    waitingOn = outer;
    lastDone = name;
  }
}

export function sayWhereOnStop() {
  process.once('SIGTERM', () => {
    console.log(waitingOn ? `\nStopped while waiting on: ${waitingOn}` : `\nStopped outside any step, after: ${lastDone}`);
    if (process.listenerCount('SIGTERM') === 0) process.kill(process.pid, 'SIGTERM');
  });
}

export async function check(name, body) {
  try {
    await step(name, body);
    results.push({ name, error: null });
    console.log(`  ok    ${name}`);
  } catch (thrown) {
    const error = thrown instanceof Error ? thrown : new Error(String(thrown));
    results.push({ name, error });
    console.log(`  FAIL  ${name}\n        ${error.message}`);
  }
}

export function assert(condition, message) {
  if (!condition) throw new Error(message);
}

export async function waitUntil(read, accept, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let seen = await read();
  while (!accept(seen) && Date.now() < deadline) {
    await new Promise((settle) => setTimeout(settle, 100));
    seen = await read();
  }
  return seen;
}

// Only running animations: a finished one stays listed a frame, and awaiting it never lets that frame come (#1645).
export function settle(frame) {
  return frame.locator('body').evaluate(async (body) => {
    const running = () => body.ownerDocument.getAnimations()
      .filter((a) => a.playState === 'running' && a.effect.getComputedTiming().endTime !== Infinity);
    while (running().length > 0) await Promise.allSettled(running().map((a) => a.finished));
  });
}

export function summarise(what) {
  const failed = results.filter((result) => result.error);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed in ${engineName} ${what}`);
  return failed.length === 0 ? 0 : 1;
}

async function loadFixtures(script) {
  try {
    await import('tsx');
    const { withBuiltStepped, withFixtureRealtime, withFixtureStepped, withMotionGraphics, withSite } = await import('../src/cli/commands/fixture-table.test-helper.ts');
    const { withCleanupAfter } = await import('../src/cli/lib/command-build-dir.ts');
    return { withCleanupAfter, withFixtureRealtime, withFixtureStepped, withBuiltStepped, withMotionGraphics, withSite };
  } catch (thrown) {
    console.error(
      'BoardSmith\'s packages cannot be found from this checkout, so the fixture game cannot be served.\n' +
        `  ${thrown instanceof Error ? thrown.message : String(thrown)}\n\n` +
        '  Run `npm install` in the BoardSmith checkout (for a worktree, in the main\n' +
        '  checkout it was made from), then:\n\n' +
        `    node scripts/${script}`,
    );
    process.exit(1);
  }
}

// How a run's fixture is served, given the fixture helpers once they load: built @boardsmith/engine/stepped games, a stepped table under `boardsmith dev`, the pages of docs/motion, boardsmith.dev, or the real-time scaffold.
function fixtureServer(run) {
  if (run.builtStepped !== undefined) return (fixtures, drive) => fixtures.withBuiltStepped(run.builtStepped, drive);
  if (run.site) return (fixtures, drive) => fixtures.withSite(drive);
  if (run.motionGraphics) return (fixtures, drive) => fixtures.withMotionGraphics(drive);
  if (run.stepped !== undefined) return (fixtures, drive) => fixtures.withFixtureStepped(drive, [], run.stepped.files);
  const { devFlags, files } = realtimeOptions(run);
  return (fixtures, drive) => fixtures.withFixtureRealtime(drive, devFlags, files);
}

function realtimeOptions(run) {
  const options = run.realtime === true ? {} : run.realtime;
  const { devFlags = [], files = {} } = options ?? {};
  if (options === null || typeof options !== 'object' || files === null || typeof files !== 'object' || !Array.isArray(devFlags)) {
    throw new Error(`${run.script}: \`realtime\` is \`true\` or a configuration with \`devFlags\` and \`files\`, or the run names \`stepped\`, \`builtStepped\`, \`motionGraphics\` or \`site\`.`);
  }
  return { devFlags, files };
}

// Most scripts read the Action Panel, so their player has it ON; Playwright's newPage goes through newContext (#2086).
function withTheActionPanelOn(launch) {
  return async (...args) => {
    const browser = await launch(...args);
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (options) => {
      const context = await newContext(options);
      await context.addInitScript(() => {
        try {
          localStorage.setItem('boardsmith-preference:boardsmith:actionPanel', JSON.stringify('open'));
        } catch {
          // A frame with no storage of its own, such as about:blank, has no panel to turn on.
        }
      });
      return context;
    };
    return browser;
  };
}

export async function runBrowserRegression(run, body) {
  if (run.actionPanel !== undefined && run.actionPanel !== 'never chosen') {
    throw new Error(`${run.script}: \`actionPanel\` is left out, for a player who turned the Action Panel ON, or 'never chosen', not ${JSON.stringify(run.actionPanel)}.`);
  }
  const serve = fixtureServer(run);
  sayWhereOnStop();
  const fixtures = await loadFixtures(run.script);
  const launchers = await launchersFor(run);
  let code = 0;
  const { restore } = useTestHome();
  let served;
  const driveEach = async () => {
    for (const [engine, launch] of Object.entries(launchers)) {
      results.length = 0;
      engineName = engine;
      console.log(`\n${engine}:`);
      const launchAs = run.actionPanel === 'never chosen' ? launch : withTheActionPanelOn(launch);
      served = serve(fixtures, ({ hostUrl, fixture }) => body({ launch: launchAs, engine, hostUrl, fixture }));
      code = Math.max(code, await served);
    }
  };
  // On a signal, a game's fixture stops its host and settles, and the host may write to its home until then. The others never settle.
  const hostStopped = () => ((run.stepped ?? run.realtime) === undefined ? undefined : served?.catch(() => {}));
  await fixtures.withCleanupAfter(restore, driveEach, hostStopped);
  process.exit(code);
}

const ENGINES = {
  chromium: async () => launchChromium.bind(null, await loadChromium()),
  webkit: async (script) => launchWithoutScrollbars.bind(null, await loadPlaywrights('webkit', script)),
  firefox: async (script) => launchWithoutScrollbars.bind(null, await loadPlaywrights('firefox', script)),
};

async function launchersFor(run) {
  const engines = run.engines ?? ['chromium'];
  if (engines.length === 0 || engines.some((engine) => !Object.hasOwn(ENGINES, engine))) {
    throw new Error(`${run.script}: \`engines\` lists 'chromium', 'webkit' and/or 'firefox', not ${JSON.stringify(run.engines)}.`);
  }
  const launchers = {};
  for (const engine of engines) launchers[engine] = await ENGINES[engine](run.script);
  return launchers;
}

// The chromium channel is the full build; a bare launch() wants the headless shell, which may be missing.
async function launchChromium({ chromium, touchScreen }, { classicScrollbars = false } = {}) {
  // Headless hides scrollbars; classicScrollbars keeps the space-taking ones Windows and Linux show.
  const launch = (args) => chromium.launch({ channel: 'chromium', args, ignoreDefaultArgs: classicScrollbars ? ['--hide-scrollbars'] : [] });
  const browser = await launch([]);
  const newContext = browser.newContext.bind(browser);
  const close = browser.close.bind(browser);
  let phones;
  browser.newContext = async (options) => {
    if (!options?.hasTouch) return newContext(options);
    phones ??= launch([touchScreen]);
    return (await phones).newContext(options);
  };
  browser.close = async () => {
    try {
      await (await phones)?.close();
    } finally {
      await close();
    }
  };
  return browser;
}

function launchWithoutScrollbars(browser, { classicScrollbars = false } = {}) {
  if (classicScrollbars) throw new Error(`${browser.name()} cannot show classic scrollbars: run this script in Chromium only.`);
  return browser.launch();
}
