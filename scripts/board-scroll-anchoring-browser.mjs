#!/usr/bin/env node
import {
  assert, check, openTableSample, runBrowserRegression, summarise,
} from './browser-harness.mjs';

await runBrowserRegression({ script: 'board-scroll-anchoring-browser.mjs', engines: ['chromium', 'webkit'], table: true }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const frame = await openTableSample(page, hostUrl);

    const seen = await frame.locator('[data-testid="bs-board"]').evaluate(async (region) => {
      const frames = () => new Promise((settle) => requestAnimationFrame(() => requestAnimationFrame(settle)));
      const board = region.querySelector('.game-shell__zoom-container');
      const above = Object.assign(document.createElement('div'), { style: 'height: 400px' });
      const below = Object.assign(document.createElement('div'), { style: 'height: 2000px' });
      board.prepend(above);
      board.append(below);
      await frames();
      region.scrollTop = 600;
      await frames();
      const before = region.scrollTop;
      above.style.height = '100px';
      await frames();
      return { before, after: region.scrollTop };
    });

    await check('the board region keeps its scroll position when content above it shrinks', async () => {
      assert(seen.before === 600, `the board region did not scroll to 600px (it is at ${seen.before}px), so this check shows nothing`);
      assert(
        seen.after === seen.before,
        `the board region jumped from ${seen.before}px to ${seen.after}px on its own: the browser's scroll anchoring moved it, so a game's own scroll is not the only scroll`,
      );
    });
  } finally {
    await browser.close();
  }
  return summarise('on a phone-width board whose content above the scroll position shrinks');
});
