#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import {
  assert, check, onDesktopTable, playTableSampleToTheEnd, runBrowserRegression, summarise, waitUntil,
} from './browser-harness.mjs';

// jsdom cannot download, so only a real browser shows whether the dev host's game iframe lets Save state write its file (#1990).
await runBrowserRegression({ script: 'debug-save-state-browser.mjs', engines: ['chromium', 'webkit'], table: true }, async ({ launch, hostUrl }) => {
  await onDesktopTable(launch, hostUrl, async (page, frame) => {
    await page.locator('[data-testid="debug-toggle"]').click();
    await frame.locator('#debug-tab-controls').click();

    let savedPath = null;
    await check('Save state in the debug panel downloads the game state as a JSON file', async () => {
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 15_000 }),
        frame.locator('button[aria-label="Save the whole game state to a file"]').click(),
      ]);
      const failure = await download.failure();
      assert(failure === null, `the download failed: ${failure}`);
      assert(download.suggestedFilename() === 'boardsmith-state.json', `the file was named ${download.suggestedFilename()}`);
      savedPath = await download.path();
      const state = JSON.parse(await readFile(savedPath, 'utf8'));
      assert(typeof state.gameType === 'string', 'the saved file is JSON but holds no game state');
    });

    await check('Load state puts back the game Save state wrote', async () => {
      assert(savedPath !== null, 'there is no saved file to load');
      assert(await playTableSampleToTheEnd(frame), 'the game never reached its game-over card, so loading cannot be seen to undo it');
      await frame.locator('[data-testid="load-state-file"]').setInputFiles(savedPath);
      const outcome = await waitUntil(
        () => frame.locator('body').evaluate((body) => ({
          ended: body.ownerDocument.querySelector('.game-over-card') !== null,
          error: body.ownerDocument.querySelector('[data-testid="saved-state-error"]')?.textContent ?? null,
        })),
        (seen) => seen.error !== null || !seen.ended,
      );
      assert(outcome.error === null, `loading the saved file failed: ${outcome.error}`);
      assert(!outcome.ended, 'the game-over card stayed open, so the saved game from before the end was not loaded');
    });
  });
  return summarise('saving and loading state from the dev host debug panel');
});
