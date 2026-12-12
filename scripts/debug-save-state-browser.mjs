#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { assert, check, openTableSample, runBrowserRegression, summarise } from './browser-harness.mjs';

// jsdom cannot download, so only a real browser shows whether the dev host's game iframe lets Save state write its file (#1990).
await runBrowserRegression({ script: 'debug-save-state-browser.mjs', engines: ['chromium', 'webkit'], table: true }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const frame = await openTableSample(page, hostUrl);
    await page.locator('[data-testid="debug-toggle"]').click();
    await frame.locator('#debug-tab-controls').click();
    const save = frame.locator('button[aria-label="Save the whole game state to a file"]');

    let savedPath = null;
    await check('Save state in the debug panel downloads the game state as a JSON file', async () => {
      const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15_000 }), save.click()]);
      const failure = await download.failure();
      assert(failure === null, `the download failed: ${failure}`);
      assert(download.suggestedFilename() === 'boardsmith-state.json', `the file was named ${download.suggestedFilename()}`);
      savedPath = await download.path();
      const state = JSON.parse(await readFile(savedPath, 'utf8'));
      assert(typeof state.gameType === 'string', 'the saved file is JSON but holds no game state');
    });

    await check('Load state takes the file Save state wrote', async () => {
      assert(savedPath !== null, 'there is no saved file to load');
      await frame.locator('[data-testid="load-state-file"]').setInputFiles(savedPath);
      await save.and(frame.locator(':enabled')).waitFor({ timeout: 15_000 });
      const errors = await frame.locator('[data-testid="saved-state-error"]').allTextContents();
      assert(errors.length === 0, `loading the saved file failed: ${errors.join(' ')}`);
    });
  } finally {
    await browser.close();
  }
  return summarise('saving and loading state from the dev host debug panel');
});
