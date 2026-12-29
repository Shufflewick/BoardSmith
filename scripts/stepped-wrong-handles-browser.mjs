#!/usr/bin/env node
// A board that claims a move it never offers, and hides the chrome too, strands nobody: the player finishes the move through Actions, by keyboard on a desktop and from the menu on a phone (#2227).
import { assert, check, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

const BOARD = `<script setup lang="ts">
import { useSeat } from '@boardsmith/engine/stepped/ui';
import { useHideChrome } from '@boardsmith/engine/ui';
import type { game } from '../rules/index.js';

const seat = useSeat<typeof game>();
useHideChrome(() => true);
</script>

<template>
  <button type="button">Look closer</button>
  <p data-testid="stones">{{ seat.view?.data.stones }}</p>
</template>
`;
const UI = `import { defineUi } from '@boardsmith/engine/ui';
import type { game } from '../rules/index.js';
import Board from './Board.vue';

export default defineUi<typeof game>({ board: Board, handles: ['take'] });
`;

const tableOf = (page) => page.frameLocator('iframe');
const panel = (page) => tableOf(page).locator('#bs-actionbar');
const stones = async (page) => Number(await tableOf(page).getByTestId('stones').textContent());
const focused = (page) => tableOf(page).locator('body').evaluate(() => {
  const { activeElement } = document;
  return activeElement.getAttribute('aria-label') ?? activeElement.textContent.trim();
});

async function tabTo(page, name) {
  const passed = [];
  for (let presses = 0; presses < 20; presses++) {
    await page.keyboard.press('Tab');
    const now = await focused(page);
    if (now === name) return;
    passed.push(now);
  }
  assert(false, `Tab never reaches "${name}"; it passed ${JSON.stringify(passed)}`);
}

async function takeTwo(page, press) {
  const before = await stones(page);
  await press('Take stones');
  await panel(page).getByRole('spinbutton').fill('2');
  await page.keyboard.press('Enter');
  const after = await waitUntil(() => stones(page), (left) => left === before - 2);
  assert(after === before - 2, `the table holds ${after} stones, not ${before - 2}, so the move was not played`);
}

await runBrowserRegression({ script: 'stepped-wrong-handles-browser.mjs', stepped: { files: { 'src/ui/Board.vue': BOARD, 'src/ui/index.ts': UI } }, actionPanel: 'never chosen', engines: ['chromium'] }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  const open = async (options) => {
    const page = await browser.newPage(options);
    await page.goto(hostUrl);
    await tableOf(page).getByTestId('stones').waitFor({ timeout: 60_000 });
    return page;
  };
  try {
    await check('1440x900 keyboard: Actions stays over the hidden chrome, opens the panel, and the player finishes the move the board claims', async () => {
      const page = await open({ viewport: { width: 1440, height: 900 } });
      assert(await panel(page).count() === 0, 'the panel shows over the hidden chrome before the player asks for it');
      await tableOf(page).getByRole('button', { name: 'Look closer' }).focus();
      await page.keyboard.press('Shift+Tab');
      for (let presses = 0; presses < 5 && await focused(page) !== 'Actions, your move'; presses++) await page.keyboard.press('Shift+Tab');
      assert(await focused(page) === 'Actions, your move', `the keyboard finds "${await focused(page)}" before the board, not Actions`);
      await page.keyboard.press('Enter');
      await panel(page).waitFor();
      await takeTwo(page, async (name) => {
        await tabTo(page, name);
        await page.keyboard.press('Enter');
      });
      await page.close();
    });

    await check('390x844 touch: the menu button stays, its Actions opens the panel, and the player finishes the move', async () => {
      const page = await open({ viewport: { width: 390, height: 844 }, hasTouch: true });
      await tableOf(page).getByTestId('bs-menu-toggle').tap();
      await tableOf(page).getByRole('button', { name: 'Actions, your move' }).tap();
      await panel(page).waitFor();
      await takeTwo(page, (name) => panel(page).getByRole('button', { name }).tap());
      await page.close();
    });
  } finally {
    await browser.close();
  }
  return summarise('for a board that claims a move it never offers');
});
