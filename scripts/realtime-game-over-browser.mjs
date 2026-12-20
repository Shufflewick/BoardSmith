#!/usr/bin/env node
// A real-time game that ends names its winners on every page, hides a phone's touch controls, and tells the host (#1991, #1992).
import { assert, check, runBrowserRegression, setPhoneMenu, summarise, waitUntil } from './browser-harness.mjs';

// The scaffold's page and touch controls, with a game that ends as soon as a cell is painted, won by the seat that painted it.
const browserEntry = `
import { createApp, h } from 'vue';
import { RealtimeShell } from 'boardsmith/ui';
import { realtimeGame } from '../rules/index.js';
import { CONTROLS, paintInput } from './controls.js';
import PaintBoard from './PaintBoard.vue';
import TouchControls from './TouchControls.vue';

const game = {
  ...realtimeGame,
  outcome: (state) => {
    const painter = state.cells.find((seat) => seat !== 0);
    return painter === undefined ? null : { winners: [painter] };
  },
};
createApp(() => h(
  RealtimeShell,
  { game, displayName: 'Paint', controls: CONTROLS, input: paintInput, board: PaintBoard },
  { 'touch-controls': ({ held, hold }) => h(TouchControls, { held, hold }) },
)).mount('#app');
`;

// What the dev host's own window hears from the game page it frames.
const hearGameOver = () => {
  if (window.top !== window) return;
  window.__bsGameOver = [];
  window.addEventListener('message', (event) => {
    if (event.data?.type === 'game-over') window.__bsGameOver.push(event.data);
  });
};

await runBrowserRegression({
  script: 'realtime-game-over-browser.mjs',
  engines: ['chromium', 'webkit'],
  realtime: { devFlags: ['--lobby'], files: { 'src/ui/main.ts': browserEntry } },
}, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const errors = [];
    const opened = async (context) => {
      await context.addInitScript(hearGameOver);
      const page = await context.newPage();
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(hostUrl);
      return page;
    };
    const host = await opened(desktop);
    const guest = await opened(phone);
    await host.getByRole('button', { name: 'Start', exact: true }).click({ timeout: 20_000 });
    const status = (page) => page.frameLocator('iframe').locator('[data-testid="bs-realtime-status"]');
    const paint = host.frameLocator('iframe').locator('[data-bs-control="paint"]');
    await paint.waitFor({ timeout: 60_000 });
    const touchRow = guest.frameLocator('iframe').locator('.touch-controls');
    await guest.frameLocator('iframe').locator('.bs-touch-dpad').waitFor({ timeout: 60_000 });
    // The phone list's room above the touch row, which a hidden row must not make negative.
    const drawerRoom = () => touchRow.evaluate((row) => parseFloat(getComputedStyle(row).getPropertyValue('--bsg-drawer-room')));
    assert(await drawerRoom() > 0, `the phone's list has ${await drawerRoom()}px above the touch controls while playing`);

    await check('seat 1 paints a cell, and both pages say seat 1 won and offer no controls', async () => {
      await paint.click();
      for (const page of [host, guest]) {
        await waitUntil(() => status(page).textContent(), (text) => text === 'Game over. Seat 1 wins.');
        assert(await page.frameLocator('iframe').locator('[data-bs-control]').count() === 0, 'a page still offers controls after the game ended');
      }
    });

    await check('the phone hides its touch controls, keeps room for its list, and still offers the choice of hand', async () => {
      const height = await waitUntil(() => touchRow.evaluate((row) => row.getBoundingClientRect().height), (px) => px === 0);
      assert(height === 0, `the phone still shows ${height}px of touch controls after the game ended`);
      const room = await waitUntil(drawerRoom, (px) => px > 0);
      assert(room > 0, `the phone's list has ${room}px of room once the touch controls are hidden`);
      await setPhoneMenu(guest.frameLocator('iframe'), true);
      await guest.frameLocator('iframe').locator('.menubtn').click();
      const menu = await guest.frameLocator('iframe').locator('[role="menu"]').textContent();
      assert(menu.includes('Left-handed'), `the menu no longer offers the choice of hand: ${menu}`);
    });

    await check('each page tells the window that frames it once, naming seat 1', async () => {
      for (const page of [host, guest]) {
        const heard = await waitUntil(() => page.evaluate(() => window.__bsGameOver), (messages) => messages.length > 0);
        assert(heard.length === 1 && JSON.stringify(heard[0].winners) === '[1]', `the host heard ${JSON.stringify(heard)}`);
      }
      assert(errors.length === 0, `a page threw: ${errors.join('; ')}`);
    });
  } finally {
    await browser.close();
  }
  return summarise('for a real-time game\'s end');
});
