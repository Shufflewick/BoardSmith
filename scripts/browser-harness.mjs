import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPTS = dirname(fileURLToPath(import.meta.url));

async function loadChromium() {
  const { playwrightChromium, browserProblem } = await import('../src/cli/commands/smoke.ts');
  const browser = await playwrightChromium();
  const problem = browserProblem(browser);
  if (problem) {
    console.error(`${problem.summary}\n  ${problem.next}`);
    process.exit(1);
  }
  return browser.chromium;
}

async function loadWebkit(script) {
  const { webkit } = await import('@playwright/test');
  if (!existsSync(webkit.executablePath())) {
    console.error(
      `The WebKit ${script} also runs in is not installed: Playwright looks for it at ${webkit.executablePath()}, and nothing is there.\n` +
        `  Run \`npx playwright install webkit\` in the BoardSmith checkout, then: node scripts/${script}`,
    );
    process.exit(1);
  }
  return webkit;
}

export const browserScripts = () =>
  readdirSync(SCRIPTS)
    .filter((name) => name.endsWith('-browser.mjs'))
    .sort();

export async function runUntilHung(args, { hung, stopGraceMs }) {
  const child = spawn(process.execPath, args, { cwd: join(SCRIPTS, '..') });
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

export const surfaceOf = (page) => page.frameLocator('.world-dev__frame');

export function recordWorldFrames(page) {
  return recordDevFrames(page, '/__boardsmith/world');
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

export async function waitForAction(page, name) {
  await surfaceOf(page).locator(`[data-bs-action="${name}"]`).waitFor({ timeout: 30_000 });
}

export async function openTableSample(page, hostUrl) {
  await page.goto(hostUrl);
  await page.locator('.dev-host__frame').waitFor({ timeout: 60_000 });
  const frame = page.frameLocator('.dev-host__frame');
  await frame.locator('[data-testid="bs-actionbar"] .choice-btn').first().waitFor({ timeout: 60_000 });
  return frame;
}

// A phone keeps Game controls in its menu bar, which the strip's menu button opens (#2084); wider screens show it in the sidebar.
export async function setPhoneMenu(frame, open) {
  const toggle = frame.locator('[data-testid="bs-menu-toggle"]');
  if (!(await toggle.isVisible())) return;
  if ((await toggle.getAttribute('aria-expanded') === 'true') !== open) await toggle.click();
}

// Zooms the board from Game controls, and leaves the phone menu shut again.
export async function zoomBoard(frame, level) {
  await setPhoneMenu(frame, true);
  await frame.getByRole('button', { name: 'Game controls' }).click();
  await frame.getByRole('slider', { name: 'Zoom' }).fill(String(level));
  await frame.getByRole('slider', { name: 'Zoom' }).press('Escape');
  await setPhoneMenu(frame, false);
}

// One page for every size, because a page in a fresh context is a second, unseated player.
export async function onTablePage(browser, hostUrl, viewport, body) {
  const page = await browser.newPage({ viewport });
  await body(page, await openTableSample(page, hostUrl));
}

export async function onDesktopTable(launch, hostUrl, body) {
  const browser = await launch();
  try {
    await onTablePage(browser, hostUrl, { width: 1440, height: 900 }, body);
  } finally {
    await browser.close();
  }
}

export async function textsAt(page, locator, viewport, expected) {
  await page.setViewportSize(viewport);
  await locator.filter({ hasText: expected }).first().waitFor({ timeout: 10_000 });
  return locator.allTextContents();
}

export function playTableSampleToTheEnd(frame) {
  return frame.locator('body').evaluate(async (body) => {
    const doc = body.ownerDocument;
    for (let step = 0; step < 2000; step++) {
      if (doc.querySelector('.game-over-card')) return true;
      doc.querySelector('[data-testid="bs-actionbar"] .choice-btn')?.click();
      await new Promise((settle) => setTimeout(settle, 100));
    }
    return false;
  });
}

export async function onFreshPage(browser, hostUrl, contextOptions, ready, body) {
  const context = await browser.newContext(contextOptions);
  try {
    const page = await context.newPage();
    await page.goto(hostUrl);
    await ready(page);
    await body(page, surfaceOf(page));
  } finally {
    await context.close();
  }
}

export async function onEachPhone(browser, hostUrl, ready, body) {
  let player;
  for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
    const phone = { viewport, hasTouch: true, isMobile: true, reducedMotion: 'reduce', storageState: player };
    await onFreshPage(browser, hostUrl, phone, ready, async (page) => {
      player ??= await page.context().storageState();
      await body(page, `${viewport.width}x${viewport.height}`);
    });
  }
  return player;
}

export function barGeometry(surface, selectors = []) {
  return surface.locator('[data-testid="bs-actionbar"]').evaluate((bar, selectors) => {
    const region = document.querySelector('.boardregion');
    const regionStyle = getComputedStyle(region);
    const frame = bar.parentElement;
    const lineOf = (cap) => {
      const probe = frame.appendChild(document.createElement('div'));
      probe.style.height = `var(${cap})`;
      const line = frame.getBoundingClientRect().bottom - probe.getBoundingClientRect().height;
      probe.remove();
      return Math.round(line);
    };
    const box = bar.getBoundingClientRect();
    const outside = selectors.filter((selector) => {
      const el = bar.querySelector(selector);
      if (!el) return true;
      const r = el.getBoundingClientRect();
      return r.top < box.top - 1 || r.bottom > box.bottom + 1 || r.bottom > window.innerHeight + 1;
    });
    const clipped = selectors.filter((selector) => {
      const el = bar.querySelector(selector);
      return el !== null && el.scrollWidth > el.clientWidth + 1;
    });
    return {
      strip: lineOf('--bsg-panel-max'),
      menuStrip: lineOf('--bsg-panel-menu-max'),
      regionHeight: region.clientHeight - parseFloat(regionStyle.paddingTop) - parseFloat(regionStyle.paddingBottom),
      top: Math.round(box.top),
      height: Math.round(box.height),
      scrolls: bar.scrollHeight > bar.clientHeight + 1,
      outside,
      clipped,
    };
  }, selectors);
}

// A string, not a function: a fixture board compiles in a throwaway project that cannot import from here.
export const VIEW_FIELD_READER = `type Node = { attributes?: Record<string, unknown>; children?: Node[] };

/** The first node in the projected view that carries the field, or undefined. */
const findAttr = (node: Node | undefined, key: string): unknown => {
  if (!node) return undefined;
  const own = node.attributes?.[key];
  if (own !== undefined) return own;
  for (const child of node.children ?? []) {
    const found = findAttr(child, key);
    if (found !== undefined) return found;
  }
  return undefined;
};`;

const results = [];

let engineName = 'chromium';

let waitingOn = null;
let lastDone = 'nothing yet';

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

export async function knownFailure(name, { issue, because }, body) {
  await check(`${name} (fails until ${issue})`, async () => {
    try {
      await body();
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown);
      if (message.includes(because)) return console.log(`        as expected: ${message}`);
      throw new Error(`it failed, but not because ${because}: ${message}`);
    }
    throw new Error(`it passes now, so ${issue} has fixed it: make it a plain check().`);
  });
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

export function tapSizes(frame, targets) {
  return frame.locator('body').evaluate((body, targets) => {
    const doc = body.ownerDocument;
    const scrolls = (el) => ({ down: el.scrollHeight - el.clientHeight, sideways: el.scrollWidth - el.clientWidth });
    const measured = {};
    for (const [name, { selector }] of Object.entries(targets)) {
      const sides = [...doc.querySelectorAll(selector)].map((el) => {
        const box = el.getBoundingClientRect();
        return Math.min(box.width, box.height);
      });
      measured[name] = { count: sides.length, smallest: Math.min(...sides), largest: Math.max(...sides) };
    }
    return { targets: measured, region: scrolls(doc.querySelector('.boardregion')), page: scrolls(doc.scrollingElement) };
  }, targets);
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
    const { withFixtureWorld } = await import('../src/cli/commands/fixture-world.test-helper.ts');
    const { withBuiltNextTutorials, withFixtureRealtime, withFixtureTable } = await import('../src/cli/commands/fixture-table.test-helper.ts');
    return { withFixtureWorld, withFixtureTable, withFixtureRealtime, withBuiltNextTutorials };
  } catch (thrown) {
    console.error(
      'BoardSmith\'s packages cannot be found from this checkout, so the fixture world cannot be served.\n' +
        `  ${thrown instanceof Error ? thrown.message : String(thrown)}\n\n` +
        '  Run `npm install` in the BoardSmith checkout (for a worktree, in the main\n' +
        '  checkout it was made from), then:\n\n' +
        `    node scripts/${script}`,
    );
    process.exit(1);
  }
}

// How a run's fixture is served, given the fixture helpers once they load: built boardsmith/next tutorials, a real-time scaffold, a table or a world.
function fixtureServer(run) {
  if (run.nextTutorials !== undefined) return (fixtures, drive) => fixtures.withBuiltNextTutorials(run.nextTutorials, drive);
  return run.realtime === undefined ? tableOrWorldServer(run) : realtimeServer(run);
}

function validFixtureOverrides(files, devFlags) {
  return files !== null && typeof files === 'object' && Array.isArray(devFlags);
}

function realtimeServer(run) {
  const options = run.realtime === true ? {} : run.realtime;
  const { devFlags = [], files = {} } = options ?? {};
  if (options === null || typeof options !== 'object' || !validFixtureOverrides(files, devFlags) || run.table !== undefined || run.fixture !== undefined) {
    throw new Error(`${run.script}: \`realtime\` is \`true\` or a configuration with \`devFlags\` and \`files\`, and serves the real-time scaffold alone.`);
  }
  return (fixtures, drive) => fixtures.withFixtureRealtime(drive, devFlags, files);
}

function tableOrWorldServer(run) {
  const { files: table, devFlags } = run.table === true ? { files: {}, devFlags: [] } : { devFlags: [], ...run.table };
  if (run.table !== undefined && !validFixtureOverrides(table, devFlags)) {
    throw new Error(`${run.script}: \`table\` is \`true\` or \`{ files: { <path in the project>: <text> } }\`, optionally with \`devFlags: [<boardsmith dev flag>]\`, not ${JSON.stringify(run.table)}.`);
  }
  return table ? (fixtures, drive) => fixtures.withFixtureTable(drive, table, devFlags) : (fixtures, drive) => fixtures.withFixtureWorld(run.fixture, drive);
}

// Most scripts read the Action Panel, so their player has turned it ON (#2086). A script about turning it on and off
// passes \`actionPanel: 'never chosen'\`, and its player starts where a new player does.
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
    browser.newPage = async (options) => {
      const context = await browser.newContext(options);
      const page = await context.newPage();
      page.once('close', () => void context.close());
      return page;
    };
    return browser;
  };
}

// Turns the Action Panel ON from Actions, as a player does: in the sidebar's footer, or in the menu on a phone.
export async function turnTheActionPanelOn(surface) {
  const actions = surface.locator('[aria-controls="bs-actionbar"][aria-expanded="false"]:not([inert] *)');
  if (!(await actions.isVisible())) await surface.locator('[data-testid="bs-menu-toggle"]').click();
  await actions.click();
  await surface.locator('#bs-actionbar').waitFor();
}

export async function runBrowserRegression(run, body) {
  if (run.actionPanel !== undefined && run.actionPanel !== 'never chosen') {
    throw new Error(`${run.script}: \`actionPanel\` is left out, for a player who turned the Action Panel ON, or 'never chosen', not ${JSON.stringify(run.actionPanel)}.`);
  }
  const serve = fixtureServer(run);
  sayWhereOnStop();
  const fixtures = await loadFixtures(run.script);
  let code = 0;
  for (const [engine, launch] of Object.entries(await launchersFor(run))) {
    results.length = 0;
    engineName = engine;
    console.log(`\n${engine}:`);
    const launchAs = run.actionPanel === 'never chosen' ? launch : withTheActionPanelOn(launch);
    code = Math.max(code, await serve(fixtures, ({ hostUrl, fixture }) => body({ launch: launchAs, engine, hostUrl, fixture })));
  }
  process.exit(code);
}

const ENGINES = {
  chromium: async () => launchChromium.bind(null, await loadChromium()),
  webkit: async (script) => launchWebkit.bind(null, await loadWebkit(script)),
};

async function launchersFor(run) {
  const engines = run.engines ?? ['chromium'];
  if (engines.length === 0 || engines.some((engine) => !Object.hasOwn(ENGINES, engine))) {
    throw new Error(`${run.script}: \`engines\` lists 'chromium' and/or 'webkit', not ${JSON.stringify(run.engines)}.`);
  }
  const launchers = {};
  for (const engine of engines) launchers[engine] = await ENGINES[engine](run.script);
  return launchers;
}

// The chromium channel is the full build; a bare launch() wants the headless shell, which may be missing.
function launchChromium(chromium, { classicScrollbars = false } = {}) {
  // Headless hides scrollbars; classicScrollbars keeps the space-taking ones Windows and Linux show.
  return chromium.launch({ channel: 'chromium', ignoreDefaultArgs: classicScrollbars ? ['--hide-scrollbars'] : [] });
}

function launchWebkit(webkit, { classicScrollbars = false } = {}) {
  if (classicScrollbars) throw new Error('WebKit cannot show classic scrollbars: run this script in Chromium only.');
  return webkit.launch();
}
