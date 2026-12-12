#!/usr/bin/env node
// A real-time game that ends names its winners on every page, and its page tells the host that frames it (#1991).
import { assert, check, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

// The scaffold's page, with a game that ends as soon as a cell is painted, won by the seat that painted it.
const browserEntry = `
import { createApp, h } from 'vue';
import { RealtimeShell } from 'boardsmith/ui';
import { realtimeGame } from '../rules/index.js';
import { CONTROLS, paintInput } from './controls.js';
import PaintBoard from './PaintBoard.vue';

const game = {
  ...realtimeGame,
  outcome: (state) => {
    const painter = state.cells.find((seat) => seat !== 0);
    return painter === undefined ? null : { winners: [painter] };
  },
};
createApp(() => h(RealtimeShell, { game, displayName: 'Paint', controls: CONTROLS, input: paintInput, board: PaintBoard })).mount('#app');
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
  realtime: { devFlags: ['--lobby'], files: { 'src/ui/main.ts': browserEntry } },
}, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(hearGameOver);
    const errors = [];
    const opened = async () => {
      const page = await context.newPage();
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(hostUrl);
      return page;
    };
    const host = await opened();
    const guest = await opened();
    await host.getByRole('button', { name: 'Start', exact: true }).click({ timeout: 20_000 });
    const status = (page) => page.frameLocator('iframe').locator('[data-testid="bs-realtime-status"]');
    const paint = host.frameLocator('iframe').locator('[data-bs-control="paint"]');
    await paint.waitFor({ timeout: 60_000 });

    await check('seat 1 paints a cell, and both pages say seat 1 won and offer no controls', async () => {
      await paint.click();
      for (const page of [host, guest]) {
        await waitUntil(() => status(page).textContent(), (text) => text === 'Game over. Seat 1 wins.');
        assert(await page.frameLocator('iframe').locator('[data-bs-control]').count() === 0, 'a page still offers controls after the game ended');
      }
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
