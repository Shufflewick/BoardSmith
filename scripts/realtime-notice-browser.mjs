#!/usr/bin/env node
// The real-time status notice takes a row of its own above the board, so it never covers the board (#1961).
import { assert, check, runBrowserRegression, settle, summarise, waitUntil } from './browser-harness.mjs';

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

// Keeps each socket the page opens, so the check can pause the match as a player could, and sends reconnects to a
// refused address while the page is offline, so it stays reconnecting until the check lets it back.
const keepSockets = () => {
  const Native = window.WebSocket;
  window.__bsSockets = [];
  window.__bsOffline = false;
  window.WebSocket = class extends Native {
    constructor(url, ...rest) {
      super(window.__bsOffline ? 'ws://127.0.0.1:9' : url, ...rest);
      window.__bsSockets.push(this);
    }
  };
};
const lastSocket = (page, act) => page.evaluate((what) => {
  window.__bsOffline = what === 'drop';
  if (what === 'drop') window.__bsSockets.at(-1).close();
  else if (what !== 'reconnect') window.__bsSockets.at(-1).send(JSON.stringify({ type: 'control', command: what }));
}, act);

// Where the notice sits against the board, and whether it is still the live region the page started with.
const layout = (page) => page.locator('[data-testid="bs-realtime-status"]').evaluate((notice) => {
  const board = document.querySelector('.boardregion').getBoundingClientRect();
  const viewport = document.querySelector('.board-viewport').getBoundingClientRect();
  const box = notice.getBoundingClientRect();
  return { text: notice.textContent, top: box.top, bottom: box.bottom, height: box.height, boardTop: board.top, viewportTop: viewport.top, marked: notice.dataset.checkMark === 'kept' };
});
const markNotice = (page) => page.locator('[data-testid="bs-realtime-status"]').evaluate((notice) => { notice.dataset.checkMark = 'kept'; });

const showing = (page, text) => waitUntil(() => layout(page), (seen) => seen.text === text, 20_000);

async function assertOwnRow(page, text, where) {
  const seen = await showing(page, text);
  assert(seen.height > 0, `${where}: the notice "${text}" has no height`);
  assert(seen.bottom <= seen.boardTop + 0.5, `${where}: the notice "${text}" ends at ${seen.bottom}px, over the board, which starts at ${seen.boardTop}px`);
  assert(seen.marked, `${where}: the notice was drawn afresh, so a screen reader may not announce the change`);
}

async function assertNoRow(page, where) {
  const seen = await showing(page, '');
  assert(seen.height === 0 && seen.boardTop === seen.viewportTop, `${where}: with no notice the board starts ${seen.boardTop - seen.viewportTop}px down, behind a ${seen.height}px empty row`);
  assert(seen.marked, `${where}: the notice was drawn afresh, so a screen reader may not announce the change`);
}

await runBrowserRegression({ script: 'realtime-notice-browser.mjs', engines: ['chromium'], realtime: true }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    const open = async (options) => {
      const context = await browser.newContext({ reducedMotion: 'reduce', ...options });
      await context.addInitScript(keepSockets);
      const page = await context.newPage();
      await page.goto(hostUrl);
      return page;
    };
    // The scaffold seats two; a third page watches.
    const player = await open({ viewport: DESKTOP });
    await open({ viewport: DESKTOP });
    await player.locator('[data-bs-control="up"]').waitFor({ timeout: 60_000 });
    const watcher = await open({ viewport: DESKTOP });
    const phoneWatcher = await open({ viewport: PHONE, hasTouch: true, isMobile: true });
    for (const page of [player, watcher, phoneWatcher]) {
      await page.locator('[data-testid="bs-realtime-status"]').waitFor({ state: 'attached', timeout: 60_000 });
      await settle(page);
      await markNotice(page);
    }

    await check('1440x900 mouse: a watcher\'s notice sits in its own row above the board', () => assertOwnRow(watcher, 'You are watching.', 'watcher'));
    await check('390x844 touch: a watcher\'s notice sits in its own row above the board', () => assertOwnRow(phoneWatcher, 'You are watching.', 'phone watcher'));
    await check('a player with no notice gives the board the whole height', () => assertNoRow(player, 'player'));

    await lastSocket(player, 'pause');
    await check('paused: the player\'s notice moves into its own row, and the watcher\'s changes in place', async () => {
      await assertOwnRow(player, 'The game is paused.', 'paused player');
      await assertOwnRow(watcher, 'The game is paused.', 'paused watcher');
    });

    await lastSocket(player, 'resume');
    await check('resumed: the player\'s row goes and the watcher\'s says they are watching again', async () => {
      await assertNoRow(player, 'resumed player');
      await assertOwnRow(watcher, 'You are watching.', 'resumed watcher');
    });

    await lastSocket(player, 'drop');
    await check('reconnecting: the notice takes its own row', () => assertOwnRow(player, 'Lost the game. Reconnecting...', 'reconnecting player'));
    await lastSocket(player, 'reconnect');
    await check('reconnected: the row goes once the page is back', () => assertNoRow(player, 'reconnected player'));
  } finally {
    await browser.close();
  }
  return summarise('for the real-time status notice\'s own row');
});
