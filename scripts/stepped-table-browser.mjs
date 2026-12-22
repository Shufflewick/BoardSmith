#!/usr/bin/env node
// A boardsmith/stepped table page under `boardsmith dev` is drawn in BoardSmith's one shell (#2082): the host's players, an Action Panel that takes no room while closed, and new log lines counted on the phone's menu button.
import { assert, assertMenuAtEdge, check, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

// A board that makes the scaffold's one move whole, and says so in its coverage file; its track sizes itself to the board area, as a fluid board does.
const BOARD = `<script setup lang="ts">
import { computed } from 'vue';
import { useSeat } from 'boardsmith/stepped/ui';
import type { game } from '../rules/index.js';

const seat = useSeat<typeof game>();
const stones = computed(() => seat.view?.data.stones ?? 0);
const mine = computed(() => seat.moves.some((offer) => offer.move === 'take' && offer.available));
</script>

<template>
  <div class="stones">
    <div class="track" data-testid="track"></div>
    <p>{{ stones }} stones left</p>
    <button v-for="count in [1, 2, 3]" :key="count" type="button" :disabled="!mine || count > stones" @click="seat.start('take').then(() => seat.pick(count))">Take {{ count }}</button>
  </div>
</template>

<style scoped>
.stones { width: 100%; }
.track { width: 100%; height: 0.5rem; background: var(--bsg-accent); }
</style>
`;
const COVERAGE = `import type { BoardCoverage } from 'boardsmith/stepped/ui';
import type { game } from '../rules/index.js';

const coverage: BoardCoverage<typeof game> = ['take'];

export default coverage;
`;

const tableOf = (page) => page.frameLocator('iframe');
const shell = (page) => tableOf(page).locator('.game-shell__game');

async function open(browser, hostUrl, seat, viewport, touch = false) {
  const page = await browser.newPage({ viewport, hasTouch: touch });
  await page.goto(new URL(`?seat=${seat}`, hostUrl).href);
  await tableOf(page).getByText('stones left').waitFor({ timeout: 60_000 });
  return page;
}

// Where the open panel sits against the board area and the sidebar, and what room the board keeps under its content.
const layout = (page) => shell(page).evaluate((root) => {
  const box = (selector) => root.querySelector(selector)?.getBoundingClientRect() ?? null;
  const region = root.querySelector('[data-testid="bs-board"]');
  return {
    panel: box('#bs-actionbar'),
    viewport: box('.board-viewport'),
    sidebar: box('.sidebar'),
    boardPadding: parseFloat(getComputedStyle(region).paddingBottom),
    close: root.querySelector('[data-testid="bs-actionbar-close"]') !== null,
    track: box('[data-testid="track"]').width,
    room: region.clientWidth - parseFloat(getComputedStyle(region).paddingLeft) - parseFloat(getComputedStyle(region).paddingRight),
    wide: root.ownerDocument.documentElement.scrollWidth,
  };
});
const cards = (page) => tableOf(page).locator('.side-scroll .player-card').evaluateAll((all) => all.map((card) => card.querySelector('.player-name').textContent + (card.querySelector('.you-badge') ? ' (You)' : '')));

await runBrowserRegression({ script: 'stepped-table-browser.mjs', stepped: { files: { 'src/ui/Board.vue': BOARD, 'src/ui/coverage.ts': COVERAGE } }, actionPanel: 'never chosen', engines: ['chromium', 'webkit'] }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    const desktop = await open(browser, hostUrl, 1, DESKTOP);
    await check('desktop: the sidebar names each seat the dev host holds and marks the one this tab plays', async () => {
      const named = await waitUntil(() => cards(desktop), (seen) => seen.length === 2);
      assert(JSON.stringify(named) === JSON.stringify(['Seat 1 (You)', 'Seat 2']), `the cards read ${JSON.stringify(named)}`);
    });
    await check('desktop: a board sized to the board area fills its width', async () => {
      const seen = await layout(desktop);
      assert(Math.abs(seen.track - seen.room) < 1, `the board is ${seen.track}px wide in a ${seen.room}px board area`);
    });
    await check('desktop: a board that makes every move starts with the panel closed, reserving no room under the board', async () => {
      const seen = await layout(desktop);
      assert(seen.panel === null, 'the Action Panel is open on a board that makes every move');
      assert(seen.boardPadding === 0, `the board keeps ${seen.boardPadding}px under it for a closed panel`);
    });
    await check('desktop: Actions opens the panel under the board alone, and its X closes it', async () => {
      await tableOf(desktop).locator('.sidebar [aria-controls="bs-actionbar"]').click();
      const seen = await waitUntil(() => layout(desktop), (now) => now.panel !== null);
      assert(seen.panel.left >= seen.sidebar.right - 0.5, `the panel starts at ${seen.panel.left}px, over the sidebar ending at ${seen.sidebar.right}px`);
      assert(Math.abs(seen.panel.bottom - seen.viewport.bottom) < 1, `the panel ends at ${seen.panel.bottom}px, not the board area's bottom, ${seen.viewport.bottom}px`);
      assert(await tableOf(desktop).locator('#bs-actionbar').getByRole('button', { name: 'Take stones' }).isVisible(), 'the open panel does not offer Take stones');
      await tableOf(desktop).locator('[data-testid="bs-actionbar-close"]').click();
      const closed = await waitUntil(() => layout(desktop), (now) => now.panel === null);
      assert(closed.boardPadding === 0, `the board keeps ${closed.boardPadding}px under it once the panel closed`);
    });

    const phone = await open(browser, hostUrl, 2, PHONE);
    await check('phone: the page never scrolls sideways, and the closed panel takes no room', async () => {
      const seen = await layout(phone);
      assert(seen.wide <= PHONE.width, `the page is ${seen.wide}px wide on a ${PHONE.width}px screen`);
      assert(Math.abs(seen.track - seen.room) < 1, `the board is ${seen.track}px wide in a ${seen.room}px board area`);
      assert(seen.panel === null && seen.boardPadding === 0, `the closed panel keeps ${seen.boardPadding}px under the board`);
    });
    await check("phone: with no host control to make room for, the menu button sits at the strip's right edge", async () => {
      await assertMenuAtEdge(tableOf(phone));
    });
    await check("phone: another seat's move is counted on the menu button until the menu is opened", async () => {
      await tableOf(desktop).getByRole('button', { name: 'Take 3' }).click();
      const toggle = tableOf(phone).locator('[data-testid="bs-menu-toggle"]');
      const badge = await waitUntil(() => toggle.locator('[data-bs-unread]').textContent().catch(() => null), (text) => text === '1');
      assert(badge === '1', `the menu button counts ${badge} new lines, not 1`);
      await toggle.click();
      assert(await tableOf(phone).locator('[aria-label="Message log"]').getByText('Seat 1 took 3.').isVisible(), 'the open menu does not show the log');
      await toggle.click();
      assert((await toggle.locator('[data-bs-unread]').count()) === 0, 'the menu button still counts lines the player has seen');
    });
    await check('phone: the open panel sits at the bottom of the screen with its move', async () => {
      const toggle = tableOf(phone).locator('[data-testid="bs-menu-toggle"]');
      await toggle.click();
      await tableOf(phone).locator('.mobile-strip').getByRole('button', { name: 'Actions, your move' }).click();
      const seen = await waitUntil(() => layout(phone), (now) => now.panel !== null);
      assert(Math.abs(seen.panel.bottom - seen.viewport.bottom) < 1, `the panel ends at ${seen.panel.bottom}px, not the board area's bottom, ${seen.viewport.bottom}px`);
      assert(await tableOf(phone).locator('#bs-actionbar').getByRole('button', { name: 'Take stones' }).isVisible(), 'the open panel does not offer Take stones');
    });

    const landscape = await open(browser, hostUrl, 1, { width: 844, height: 390 }, true);
    await check('short landscape phone: the sidebar is its rail, and its Log button opens the log over the board', async () => {
      const opener = tableOf(landscape).locator('.sidebar [aria-controls="bs-stepped-log"]');
      await opener.click();
      const log = tableOf(landscape).locator('#bs-stepped-log');
      assert(await log.getByText('Seat 1 took 3.').isVisible(), 'the opened log does not show the move made');
      const box = await log.boundingBox();
      assert(box.width >= 200, `the opened log is ${box.width}px wide, too narrow to read`);
    });
  } finally {
    await browser.close();
  }
  return summarise('for a boardsmith/stepped table page');
});
