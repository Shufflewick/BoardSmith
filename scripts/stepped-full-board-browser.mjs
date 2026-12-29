#!/usr/bin/env node
// A board positioned over the whole board area runs on behind the open Action Panel with no scroll, and keeps its controls clear of the panel and the bottom safe area with --bsg-board-visible-height (#2169).
import { assert, check, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

// The board docs/ui.md describes for a full-screen map.
const BOARD = `<script setup lang="ts">
import { useSeat } from '@boardsmith/engine/stepped/ui';
import type { game } from '../rules/index.js';

const seat = useSeat<typeof game>();
</script>

<template>
  <div class="map" data-testid="map">
    <button type="button" class="map__spot" data-testid="map-spot">Spot</button>
    <div class="map__controls" data-testid="map-controls">
      <button type="button" @click="seat.start('take').then(() => seat.pick(1))">Take 1</button>
    </div>
  </div>
</template>

<style scoped>
.map { position: absolute; inset: 0; background: var(--bsg-surface-2); }
.map__spot { position: absolute; top: 40%; right: 0; }
.map__controls { position: absolute; top: 0; right: 0; height: var(--bsg-board-visible-height); display: flex; flex-direction: column; justify-content: flex-end; pointer-events: none; }
.map__controls > * { pointer-events: auto; }
</style>
`;
const UI = `import { defineUi } from '@boardsmith/engine/ui';
import type { game } from '../rules/index.js';
import Board from './Board.vue';

export default defineUi<typeof game>({ board: Board, handles: ['take'] });
`;

const tableOf = (page) => page.frameLocator('iframe');

const layout = (page) => tableOf(page).locator('.game-shell__game').evaluate((root) => {
  const box = (selector) => root.querySelector(selector)?.getBoundingClientRect() ?? null;
  const region = root.querySelector('[data-testid="bs-board"]');
  const area = region.getBoundingClientRect();
  const covers = [box('[data-testid="bs-actionbar"]'), box('[data-testid="bs-actionbar-close"]')].filter((cover) => cover !== null && cover.height > 0);
  const safeFoot = innerHeight - parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--bsg-safe-bottom'));
  const spot = box('[data-testid="map-spot"]');
  return {
    area: { top: area.top + region.clientTop, left: area.left + region.clientLeft, width: region.clientWidth, height: region.clientHeight },
    map: box('[data-testid="map"]'),
    controlsBottom: box('[data-testid="map-controls"]').bottom,
    coverTop: Math.min(area.top + region.clientTop + region.clientHeight, safeFoot, ...covers.map((cover) => cover.top)),
    spotPressable: document.elementFromPoint(spot.left + spot.width / 2, spot.top + spot.height / 2)?.closest('[data-testid="map-spot"]') !== null,
    panelTop: box('[data-testid="bs-actionbar"]')?.top ?? null,
    scrolls: region.scrollHeight > region.clientHeight + 0.5,
  };
});

const near = (a, b) => Math.abs(a - b) <= 1;
const fills = ({ area, map }) => near(map.top, area.top) && near(map.left, area.left) && near(map.width, area.width) && near(map.height, area.height);
const settled = (open) => (seen) => fills(seen) && !seen.scrolls && (seen.panelTop !== null) === open && seen.controlsBottom <= seen.coverTop + 0.5;

async function checkFull(page, label, open) {
  await check(`${label}: the board fills the board area${open ? ', runs on behind the open Action Panel' : ''}, does not scroll, and keeps its controls clear`, async () => {
    const seen = await waitUntil(() => layout(page), settled(open), 5_000);
    assert(fills(seen), `the board covers ${JSON.stringify(seen.map)}, not the board area ${JSON.stringify(seen.area)}`);
    assert(!seen.scrolls, 'the board area scrolls');
    assert(seen.controlsBottom <= seen.coverTop + 0.5, `the board's controls end at ${seen.controlsBottom}px, behind what covers the board from ${seen.coverTop}px`);
    assert(seen.coverTop - seen.controlsBottom < 16, `the board's controls end at ${seen.controlsBottom}px, well short of what covers the board from ${seen.coverTop}px`);
    assert(seen.spotPressable, 'a press on the map beside its controls lands on the controls, not the map');
    if (open) assert(seen.map.bottom > seen.panelTop, `the board ends at ${seen.map.bottom}px, above the open panel at ${seen.panelTop}px`);
  });
}

await runBrowserRegression({ script: 'stepped-full-board-browser.mjs', stepped: { files: { 'src/ui/Board.vue': BOARD, 'src/ui/index.ts': UI } }, engines: ['chromium', 'webkit'] }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    for (const [viewport, size, touch] of [[PHONE, '390x844 touch', true], [DESKTOP, '1440x900 mouse', false]]) {
      const page = await browser.newPage({ viewport, hasTouch: touch });
      await page.goto(new URL('?seat=1', hostUrl).href);
      await tableOf(page).getByTestId('map').waitFor({ timeout: 60_000 });
      await checkFull(page, `${size}, Action Panel open`, true);
      await tableOf(page).getByTestId('bs-actionbar-close').click();
      // The home indicator Shufflewick reports on a phone, arriving while the panel is closed.
      if (touch) {
        await page.evaluate(() => document.querySelector('iframe').contentWindow.postMessage({ boardsmith: 1, type: 'safe_area', top: 0, right: 0, bottom: 34, left: 0 }, location.origin));
        const table = await (await page.locator('iframe').elementHandle()).contentFrame();
        await table.waitForFunction(() => document.documentElement.style.getPropertyValue('--bsg-safe-bottom') === '34px');
      }
      await checkFull(page, `${size}, Action Panel closed`, false);
      await page.close();
    }
  } finally {
    await browser.close();
  }
  return summarise('for a board over the whole board area');
});
