#!/usr/bin/env node
import { assert, check, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

const APP = `<script setup lang="ts">
import { GameShell, definePlayerPreferences } from 'boardsmith/ui';
import uis from './uis.js';

const preferences = definePlayerPreferences('sample', {});
</script>

<template>
  <GameShell :uis="uis" :preferences="preferences" action-bar-starts-collapsed :action-bar-opens-for-actions="false" />
</template>
`;

const TALL_BOARD = `<template>
  <div class="tall-board"></div>
</template>

<style>
.tall-board { width: 300px; height: 500px; background: rebeccapurple; }
</style>
`;

const UIS = `import { defineGameUIs, defaultUI } from 'boardsmith/ui';
import Tall from './components/Tall.vue';

export default defineGameUIs({ Tall: defaultUI(Tall) });
`;

function overflow(frame) {
  return frame.locator('body').evaluate((body) => {
    const doc = body.ownerDocument;
    const page = doc.scrollingElement;
    const region = doc.querySelector('.boardregion');
    const board = doc.querySelector('.game-shell__zoom-container').getBoundingClientRect();
    const box = region.getBoundingClientRect();
    return {
      page: { down: page.scrollHeight - page.clientHeight, sideways: page.scrollWidth - page.clientWidth },
      region: { down: region.scrollHeight - region.clientHeight, sideways: region.scrollWidth - region.clientWidth },
      fits: board.bottom <= box.top + region.clientHeight && board.right <= box.left + region.clientWidth,
      barDown: doc.querySelector('.actionbar.collapsed') !== null,
    };
  });
}

// Chromium only: classic scrollbars are what it measures, and WebKit cannot show them.
await runBrowserRegression(
  { script: 'fitted-board-no-scroll-browser.mjs', engines: ['chromium'], table: { files: { 'src/ui/App.vue': APP, 'src/ui/uis.ts': UIS, 'src/ui/components/Tall.vue': TALL_BOARD } } },
  async ({ launch, hostUrl }) => {
    const browser = await launch({ classicScrollbars: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const frame = page.frameLocator('.dev-host__frame');
      await page.goto(hostUrl);
      await frame.locator('.tall-board').waitFor({ timeout: 60_000 });
      for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
        const at = `${viewport.width}px`;
        await page.setViewportSize(viewport);
        const seen = await waitUntil(() => overflow(frame), (now) => now.barDown && now.fits, 10_000);
        await check(`${at}: the bar is down and the board fits its region`, () => {
          assert(seen.barDown, 'the Action Panel is not down');
          assert(seen.fits, 'the board is larger than its region, so scrolling it is expected');
        });
        await check(`${at}: the board region does not scroll`, () => {
          assert(seen.region.down <= 0 && seen.region.sideways <= 0,
            `the region scrolls ${seen.region.down}px down and ${seen.region.sideways}px sideways`);
        });
        await check(`${at}: the page does not scroll`, () => {
          assert(seen.page.down <= 0 && seen.page.sideways <= 0,
            `the page scrolls ${seen.page.down}px down and ${seen.page.sideways}px sideways`);
        });
      }
    } finally {
      await browser.close();
    }
    return summarise('with a board that fits and the action bar kept down');
  },
);
