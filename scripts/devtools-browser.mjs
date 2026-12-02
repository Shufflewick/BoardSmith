#!/usr/bin/env node
import { assert, check, openTableSample, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

const readDevtools = (page) => page.evaluate(() => {
  const dt = window.__BOARDSMITH_DEVTOOLS;
  return dt ? JSON.stringify({ state: dt.getState(), actions: dt.getAvailableActions() }) : null;
});

await runBrowserRegression({ script: 'devtools-browser.mjs', table: true }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
    const frame = await openTableSample(page, hostUrl);
    await page.locator('[data-testid="debug-toggle"]').click();
    await frame.locator('#debug-tab-history').waitFor();

    const before = await readDevtools(page);
    await check('the devtools global reads the game state and its available actions', async () => {
      assert(before !== null, 'window.__BOARDSMITH_DEVTOOLS is not defined on the dev host page');
      const { state, actions } = JSON.parse(before);
      assert(state !== null, 'getState() returned null with a game on the board');
      assert(actions.length > 0, 'getAvailableActions() returned no actions while the Action Panel offers a choice');
    });

    await check('a read hands the dev host page its own arrays, not the game frame\'s', async () => {
      const ownArray = await page.evaluate(() => window.__BOARDSMITH_DEVTOOLS.getAvailableActions() instanceof Array);
      assert(ownArray, 'getAvailableActions() returned an array from the game frame, so `instanceof Array` is false');
    });

    await frame.locator('[data-testid="bs-actionbar"] .choice-btn').first().click();
    const after = await waitUntil(() => readDevtools(page), (seen) => seen !== before);
    await check('after a move the devtools global reads the new state', async () => {
      assert(after !== before, 'the devtools global still answers with the state from before the move');
    });
  } finally {
    await browser.close();
  }
  return summarise('through window.__BOARDSMITH_DEVTOOLS in the dev host');
});
