#!/usr/bin/env node
import { assert, check, runBrowserRegression, summarise, turnTheActionPanelOn, waitUntil } from './browser-harness.mjs';

const TALL_BOARD = `<template>
  <div class="tall-board"></div>
</template>

<style>
.tall-board { width: 300px; height: 1200px; background: rebeccapurple; }
</style>
`;

const UIS = `import { defineGameUIs, defaultUI } from 'boardsmith/ui';
import Tall from './components/Tall.vue';

export default defineGameUIs({ Tall: defaultUI(Tall) });
`;

function room(frame) {
  return frame.locator('body').evaluate((body) => {
    const doc = body.ownerDocument;
    const region = doc.querySelector('.boardregion');
    const bar = doc.querySelector('[data-testid="bs-actionbar"]');
    return {
      room: parseFloat(getComputedStyle(region, '::after').height),
      past: bar === null ? 0 : bar.getBoundingClientRect().height - parseFloat(getComputedStyle(region).paddingBottom),
      panelOff: bar === null,
      menuLevel: bar?.querySelector('[data-bs-menu-level]') != null,
      top: region.scrollTop,
      bottom: region.scrollHeight - region.clientHeight,
    };
  });
}

// Chromium only: classic scrollbars are what it measures, and WebKit cannot show them.
await runBrowserRegression(
  { script: 'phone-scroll-room-browser.mjs', engines: ['chromium'], table: { files: { 'src/ui/uis.ts': UIS, 'src/ui/components/Tall.vue': TALL_BOARD } } },
  async ({ launch, hostUrl }) => {
    const browser = await launch({ classicScrollbars: true });
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      const frame = page.frameLocator('.dev-host__frame');
      await page.goto(hostUrl);
      await frame.locator('.tall-board').waitFor({ timeout: 60_000 });
      await frame.locator('[data-testid="bs-actionbar"] .choice-btn').first().waitFor({ timeout: 60_000 });

      const scroll = (to) => frame.locator('.boardregion').evaluate((region, top) => {
        region.scrollTop = top === 'bottom' ? region.scrollHeight : top;
        region.dispatchEvent(new Event('scroll'));
      }, to);

      const pick = await room(frame);
      await check('the bar up on a pick leaves room for what it covers past the reserved row', () => {
        assert(!pick.panelOff && !pick.menuLevel, 'the Action Panel is not up on a pick');
        assert(Math.abs(pick.room - pick.past) <= 1, `the board ends in ${pick.room}px of room for a bar ${pick.past}px past its row`);
      });

      await scroll('bottom');
      const scrolled = await room(frame);
      await frame.locator('[data-testid="bs-actionbar"] .cancel-btn').click();
      const menu = await waitUntil(() => room(frame), (now) => now.menuLevel, 10_000);
      await check('the bar shrinking to a menu level leaves a board scrolled to the bottom where it was', () => {
        assert(menu.past < pick.past, `the menu level is ${menu.past}px past its row, no shorter than the pick's ${pick.past}px, so nothing shrank`);
        assert(Math.abs(menu.top - scrolled.top) <= 1, `the board moved from ${scrolled.top}px to ${menu.top}px`);
      });

      await scroll(0);
      const top = await waitUntil(() => room(frame), (now) => Math.abs(now.room - now.past) <= 1, 10_000);
      await check('scrolled back up, the room is what the menu level covers', () => {
        assert(Math.abs(top.room - top.past) <= 1, `the board ends in ${top.room}px of room for a bar ${top.past}px past its row`);
      });

      await scroll('bottom');
      const beforeDown = await room(frame);
      await frame.locator('[data-testid="bs-actionbar-close"]').click();
      const down = await waitUntil(() => room(frame), (now) => now.panelOff, 10_000);
      await check('turning the Action Panel OFF leaves a board scrolled to the bottom where it was', () => {
        assert(Math.abs(down.top - beforeDown.top) <= 1, `the board moved from ${beforeDown.top}px to ${down.top}px`);
      });

      await scroll(0);
      const gone = await waitUntil(() => room(frame), (now) => now.room <= 0, 10_000);
      await check('the Action Panel OFF leaves no room under the board once scrolled away from it', () => {
        assert(gone.room <= 0, `the board ends in ${gone.room}px of room with no bar over it`);
      });

      await turnTheActionPanelOn(frame);
      const again = await waitUntil(() => room(frame), (now) => !now.panelOff, 10_000);
      await check('the Action Panel turned ON again leaves room for what it covers', () => {
        assert(Math.abs(again.room - Math.max(0, again.past)) <= 1, `the board ends in ${again.room}px of room for a bar ${again.past}px past its row`);
      });
    } finally {
      await browser.close();
    }
    return summarise('on an upright phone with a tall board');
  },
);
