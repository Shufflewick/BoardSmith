import { test, type Browser, type BrowserContext, type LaunchOptions, type Locator, type Page } from '@playwright/test';

import type { InputValue, RealtimeGame } from '../realtime/game.js';
import { REALTIME_RELAY_PATH } from '../realtime/protocol.js';
import { posted } from '../ui/host/format.js';
import {
  PHONE_SIZE,
  REALTIME_SMOKE_ANNOTATION,
  RealtimePageLog,
  TOUCH_SCREEN,
  changedTheState,
  controlName,
  controlProblem,
  matchEnded,
  touchControlMissing,
  type RealtimeSmokeControl,
  type RealtimeSmokeRecord,
} from './realtime-smoke-log.js';

export type { RealtimeSmokeControl } from './realtime-smoke-log.js';

const ranOut = (error: unknown) => error instanceof Error && error.name === 'TimeoutError';

export interface RealtimeSmokeTestOptions<State, Input extends InputValue> {
  /** The game's `realtimeGame`, which the check plays headless to tell what each control changed. */
  readonly game: RealtimeGame<State, Input>;
  /**
   * Every control a player has, pressed in this order on seat 1's page, each again until it changes the state. Order
   * them so each can: paint before moving onto a painted cell, say.
   */
  readonly controls: readonly RealtimeSmokeControl[];
}

// The relay reads inputs between its steps, so an input it took late lands a step or two late, well inside this margin.
const SETTLE_STEPS = 20;

// Enough to outlast a briefing, or a wait to come back into play, when a game takes no input.
const MOST_PRESSES = 20;

// Only stops a page that never answers; every wait ends as soon as what it waits for happens.
const HUNG_MS = 60_000;

const PHONE = { viewport: PHONE_SIZE, hasTouch: true, isMobile: true } as const;
const DESKTOP = { viewport: { width: 1280, height: 800 } } as const;
const PANEL_OFF = '.game-shell__game.action-panel-off';

// A DOM click leaves focus off the control, so a later Space reaches the game (#1981, #2086).
async function turnTheActionPanelOn(page: Page): Promise<void> {
  const actions = page.locator('[aria-controls="bs-actionbar"][aria-expanded="false"]:not([inert] *)');
  if ((await actions.count()) === 0) {
    await page.locator('[data-testid="bs-menu-toggle"]').evaluate((menu: HTMLElement) => menu.click(), undefined, { timeout: HUNG_MS });
  }
  await actions.first().evaluate((toggle: HTMLElement) => toggle.click(), undefined, { timeout: HUNG_MS });
}

// Every frame, since a host's page frames the game's.
async function noticeOn(page: Page): Promise<string> {
  const notices = await Promise.all(page.frames().map((frame) => frame.locator('.realtime-shell__notice--stopped, [data-testid="bs-realtime-status"]').allTextContents()));
  return notices.flat().filter((notice) => notice !== '').join(' ');
}

class Watch {
  private readonly waiters = new Set<() => void>();
  readonly problems: string[] = [];
  private fail: (problems: Error) => void = () => {};
  readonly failed = new Promise<never>((_resolve, reject) => (this.fail = reject));

  constructor() {
    this.failed.catch(() => undefined);
  }

  notify(): void {
    if (this.problems.length > 0) this.fail(new Error(this.problems.join(' ')));
    for (const waiter of [...this.waiters]) waiter();
  }

  until(done: () => boolean, what: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const check = () => {
        if (this.problems.length > 0) settle(() => reject(new Error(this.problems.join(' '))));
        else if (done()) settle(resolve);
      };
      const settle = (end: () => void) => {
        clearTimeout(timer);
        this.waiters.delete(check);
        end();
      };
      const timer = setTimeout(() => settle(() => reject(new Error(`Waited ${HUNG_MS / 1000}s for ${what}, and it never happened.`))), HUNG_MS);
      this.waiters.add(check);
      check();
    });
  }
}

function watchThePage(page: Page, log: RealtimePageLog, watch: Watch): void {
  const noted = (problem: string) => {
    watch.problems.push(`${log.name}: ${problem}`);
    watch.notify();
  };
  const read = (run: () => void) => {
    try {
      run();
    } catch (error) {
      noted(`it and the relay exchanged a message the protocol does not allow: ${(error as Error).message}`);
    }
    if (log.problems.length > 0) noted(log.problems.splice(0).join(' '));
    watch.notify();
  };
  page.on('pageerror', (error) => noted(`an uncaught error in the page: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') noted(`a console error: ${message.text()}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400) noted(`${response.request().method()} ${new URL(response.url()).pathname} was answered ${response.status()}.`);
  });
  page.on('websocket', (socket) => {
    if (new URL(socket.url()).pathname !== REALTIME_RELAY_PATH) return;
    socket.on('framereceived', (frame) => read(() => log.heard(String(frame.payload))));
    socket.on('framesent', (frame) => read(() => log.said(String(frame.payload))));
    socket.on('close', async () => {
      // A page that has gone, as at the end of a run, has nothing left to say.
      const notice = await noticeOn(page).catch(() => '');
      noted(notice === '' ? 'it lost the relay.' : `it lost the relay, and says: ${notice}`);
    });
  });
}

// A page of the game's own origin that frames it as a platform does, answering each relay request with the dev relay.
const HOST_PATH = '/__boardsmith-smoke-host';
const HOST_PAGE = `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><link rel="icon" href="data:,"><style>html, body, iframe { margin: 0; border: 0; width: 100%; height: 100%; display: block; }</style></head>
<body><iframe src="/index.html" title="The game"></iframe><script>
const frame = document.querySelector('iframe');
addEventListener('message', (event) => {
  if (event.source !== frame.contentWindow || !event.data?.boardsmith) return;
  if (event.data.type === 'ready') frame.contentWindow.postMessage(${JSON.stringify(posted({ type: 'init' }))}, location.origin);
  if (event.data.type !== 'relay_request') return;
  const url = new URL(${JSON.stringify(REALTIME_RELAY_PATH)}, location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const answer = ${JSON.stringify(posted({ type: 'relay_address', requestId: '', url: '' }))};
  frame.contentWindow.postMessage({ ...answer, requestId: event.data.requestId, url: url.href }, location.origin);
});
</script></body></html>`;

async function openAPage(context: BrowserContext, name: string, watch: Watch, framed: boolean): Promise<{ page: Page; log: RealtimePageLog }> {
  const page = await context.newPage();
  const log = new RealtimePageLog(name);
  watchThePage(page, log, watch);
  if (framed) await page.route(`**${HOST_PATH}`, (route) => route.fulfill({ contentType: 'text/html', body: HOST_PAGE }));
  await page.goto(framed ? HOST_PATH : '/index.html', { waitUntil: 'commit' });
  await watch.until(() => log.snapshots > 0, `${name} to be sent the match by the relay`);
  return { page, log };
}

async function holdWhile(page: Page, control: RealtimeSmokeControl, held: () => Promise<void>): Promise<void> {
  if ('key' in control) {
    await page.keyboard.down(control.key);
    try {
      await held();
    } finally {
      await page.keyboard.up(control.key);
    }
    return;
  }
  const shown = page.locator(control.touch).filter({ visible: true });
  const where = async () => ((await shown.count()) > 0 ? 'shown' : (await page.locator(control.touch).count()) > 0 ? 'hidden' : 'absent');
  const missing = async (when: string) => new Error(touchControlMissing(control, when, { control: await where(), notice: await noticeOn(page) }));
  const orMissing = (when: string) => async (error: unknown) => {
    if (ranOut(error)) throw await missing(`${HUNG_MS / 1000}s ${when}`);
    throw new Error(`${controlName(control)} could not be looked for on seat 1's page: ${(error as Error).message.split('\n')[0]}`);
  };
  const appears = (what: Locator, when: string) => what.first().waitFor({ state: 'visible', timeout: HUNG_MS }).catch(orMissing(when));
  await appears(shown.or(page.locator(PANEL_OFF)), 'after it was looked for, with no closed Action Panel there either');
  if ((await shown.count()) === 0) {
    await turnTheActionPanelOn(page);
    await appears(shown, 'after the Action Panel was turned on');
  }
  const target = shown.first();
  const box = await target
    .scrollIntoViewIfNeeded({ timeout: HUNG_MS })
    .then(() => target.boundingBox({ timeout: HUNG_MS }))
    .catch(orMissing('after it was found'));
  if (box === null) throw await missing('just after it was found');
  const at = control.at ?? { x: 0.5, y: 0.5 };
  const point = { x: box.x + box.width * at.x, y: box.y + box.height * at.y };
  const touch = await page.context().newCDPSession(page);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  try {
    await held();
  } finally {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await touch.detach();
  }
}

async function pressEachControl<State, Input extends InputValue>(
  options: RealtimeSmokeTestOptions<State, Input>,
  driver: { page: Page; log: RealtimePageLog },
  pages: readonly RealtimePageLog[],
  watch: Watch,
): Promise<string[]> {
  const pressed: string[] = [];
  let since = driver.log.lastStep;
  const press = async (control: RealtimeSmokeControl): Promise<boolean> => {
    const name = controlName(control);
    const before = driver.log.inputs.length;
    await Promise.race([
      holdWhile(driver.page, control, () => watch.until(() => driver.log.inputs.length > before, `${driver.log.name} to send an input while ${name} was held`)),
      watch.failed,
    ]);
    const lastAsked = () => Math.max(...driver.log.inputs.slice(before));
    await watch.until(() => driver.log.lastStep >= lastAsked() + SETTLE_STEPS, `the relay to play ${SETTLE_STEPS} steps after ${name} was let go`);
    const end = lastAsked() + SETTLE_STEPS;
    await watch.until(() => pages.every((page) => page.checksums.has(end)), `both pages to report their state after step ${end}`);
    const problem = controlProblem(options.game, driver.log, pages, control, since, end);
    if (problem !== null) throw new Error(problem);
    const changed = changedTheState(options.game, driver.log, since, end);
    since = end;
    return changed;
  };
  for (const control of options.controls) {
    let presses = 1;
    while (!(await press(control))) {
      if (matchEnded(options.game, driver.log, since)) {
        throw new Error(`The match ended while ${controlName(control)} was being pressed on ${driver.log.name}, and none of ${presses} presses had changed the state. Press it where it changes the state, or move it earlier in \`controls\`.`);
      }
      if (presses === MOST_PRESSES) {
        throw new Error(`Pressing ${controlName(control)} on ${driver.log.name} sent seat 1's input, but the state is the same as without it, each of ${presses} times, so it changed nothing. Press it where it changes the state, or move it later in \`controls\`.`);
      }
      presses += 1;
    }
    pressed.push('key' in control ? control.key : control.touch);
  }
  return pressed;
}

async function playTwoPages<State, Input extends InputValue>(browser: Browser, { args = [] }: LaunchOptions, baseURL: string | undefined, options: RealtimeSmokeTestOptions<State, Input>): Promise<RealtimeSmokeRecord> {
  if (options.controls.length === 0) throw new Error('`controls` in the smoke spec lists no control, so nothing would be pressed. List every control a player has.');
  const watch = new Watch();
  const desktops = await browser.newContext({ baseURL, ...DESKTOP });
  const phones = await browser.browserType().launch({ args: [...args, TOUCH_SCREEN] });
  try {
    const phone = await openAPage(await phones.newContext({ baseURL, ...PHONE }), 'the phone page', watch, false);
    const desktop = await openAPage(desktops, 'the desktop page, framed by a host', watch, true);
    if (phone.log.seat !== 1) throw new Error(`The phone page, the first page opened, took ${phone.log.seat === null ? 'no seat' : `seat ${phone.log.seat}`} instead of seat 1.`);
    const controls = await pressEachControl(options, phone, [phone.log, desktop.log], watch);
    return { controls, watcherSeat: desktop.log.seat };
  } finally {
    await Promise.all([phones.close(), desktops.close()]);
  }
}

/**
 * Registers the smoke test for the real-time game `boardsmith dev` serves at the configured base URL. Call it once,
 * at the top level of `tests/browser/smoke.spec.ts`.
 */
export function defineRealtimeSmokeTest<State, Input extends InputValue>(options: RealtimeSmokeTestOptions<State, Input>): void {
  test('two pages play one match, and each control changes the state both hold', async ({ browser, launchOptions, baseURL }) => {
    const record = await playTwoPages(browser, launchOptions, baseURL, options);
    test.info().annotations.push({ type: REALTIME_SMOKE_ANNOTATION, description: JSON.stringify(record) });
  });
}
