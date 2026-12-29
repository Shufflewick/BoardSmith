#!/usr/bin/env node
// `boardsmith dev`'s "Show state, not board" over a stepped game with a board (#2186): the state view and the Action Panel in the board's place, kept through a reload and a following tab's seat change, and the board back at the same position.
import { assert, check, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

const DESKTOP = { width: 1440, height: 900 };

// Two seats take stones in turn: seat 1 while an odd number is left.
const RULES = `import { defineSchema, rulesFor, value } from '@boardsmith/engine/stepped';

const rules = rulesFor(defineSchema({ stones: value<number>() }));

const take = rules.move({ label: 'Take a stone', who: ({ stones }) => 2 - (stones % 2) }).apply(({ draft, seat, end }) => {
  draft.stones -= 1;
  if (draft.stones === 0) end({ winners: [seat] });
});

export const game = rules.game({ name: 'Pile', players: { min: 2, max: 2 }, setup: () => ({ stones: 15 }), moves: { take } });
`;

const BOARD = `<script setup lang="ts">
import { useSeat } from '@boardsmith/engine/stepped/ui';
import type { game } from '../rules/index.js';

const seat = useSeat<typeof game>();
</script>

<template>
  <div data-testid="pile">
    <p data-testid="pile-stones">{{ seat.view?.data.stones }}</p>
    <button type="button" @click="seat.start('take')">Take from the pile</button>
  </div>
</template>
`;

const UI = `import { defineUi } from '@boardsmith/engine/ui';
import type { game } from '../rules/index.js';
import Board from './Board.vue';

export default defineUi<typeof game>({ board: Board, handles: ['take'], labels: { move: () => 'Take one from the pile' } });
`;

const tableOf = (page) => page.frameLocator('iframe');
const toggle = (page) => page.getByRole('button', { name: 'Show state, not board' });
const panelTake = (page) => tableOf(page).locator('#bs-actionbar').getByRole('button', { name: 'Take one from the pile' });
const stateStones = (page) => tableOf(page).getByRole('definition').first();
const seatShown = (page) => page.locator('[aria-controls="dev-seat-menu"]').textContent().then((text) => text.replace('▾', '').trim());

async function onSeat(page, label) {
  const seen = await waitUntil(() => seatShown(page), (text) => text === label);
  assert(seen === label, `the seat menu reads ${JSON.stringify(seen)}, not ${JSON.stringify(label)}`);
}

async function showsState(page, stones) {
  await tableOf(page).getByRole('definition').first().waitFor({ timeout: 60_000 });
  const shown = await waitUntil(() => stateStones(page).textContent(), (text) => text === String(stones));
  assert(shown === String(stones), `the state view shows ${shown} stones, not ${stones}`);
  assert((await tableOf(page).getByTestId('pile').count()) === 0, 'the board shows beside the state view');
  assert((await toggle(page).getAttribute('aria-pressed')) === 'true', 'the toggle does not read as on');
}

await runBrowserRegression(
  { script: 'stepped-state-view-browser.mjs', stepped: { files: { 'src/rules/index.ts': RULES, 'src/ui/Board.vue': BOARD, 'src/ui/index.ts': UI } }, actionPanel: 'never chosen', engines: ['chromium', 'webkit'] },
  async ({ launch, hostUrl }) => {
    const browser = await launch();
    try {
      const page = await browser.newPage({ viewport: DESKTOP });
      await check('the board shows, with the Action Panel closed on the move it makes, and plays a move', async () => {
        await page.goto(hostUrl);
        await tableOf(page).getByTestId('pile').waitFor({ timeout: 60_000 });
        assert((await toggle(page).getAttribute('aria-pressed')) === 'false', 'the toggle reads as on before it is pressed');
        assert(!(await panelTake(page).isVisible()), 'the Action Panel shows the move the board makes');
        await tableOf(page).getByRole('button', { name: 'Take from the pile' }).click();
        await onSeat(page, 'Following · Seat 2');
        await tableOf(page).getByTestId('pile-stones').getByText('14').waitFor({ timeout: 60_000 });
      });
      await check('the toggle shows the state in place of the board, with the Action Panel open, and the panel plays the move', async () => {
        const back = await page.evaluate(() => history.length);
        await toggle(page).click();
        await showsState(page, 14);
        const after = await page.evaluate(() => history.length);
        assert(after === back, `the toggle added ${after - back} entries to the tab's history, so Back would swap the frame under the bar`);
        await panelTake(page).click();
        await onSeat(page, 'Following · Seat 1');
        await showsState(page, 13);
      });
      await check('the state view holds across a reload', async () => {
        await page.reload();
        await onSeat(page, 'Following · Seat 1');
        await showsState(page, 13);
      });
      await check('toggling back shows the board at the same position', async () => {
        await toggle(page).click();
        await tableOf(page).getByTestId('pile-stones').getByText('13').waitFor({ timeout: 60_000 });
        assert((await toggle(page).getAttribute('aria-pressed')) === 'false', 'the toggle still reads as on');
        await tableOf(page).getByRole('button', { name: 'Take from the pile' }).click();
        await onSeat(page, 'Following · Seat 2');
        await tableOf(page).getByTestId('pile-stones').getByText('12').waitFor({ timeout: 60_000 });
      });
      await page.close();
    } finally {
      await browser.close();
    }
    return summarise("for boardsmith dev's state view over a stepped game's board");
  },
);
