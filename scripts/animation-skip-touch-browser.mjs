#!/usr/bin/env node
import { assert, check, onFreshPage, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

const ACTIONS = `import { Action, type ActionDefinition } from 'boardsmith';
import type { TableFixtureGame } from './game.js';
import { Card } from './elements.js';

export function createDrawAction(): ActionDefinition {
  return Action.create<TableFixtureGame>('draw')
    .prompt('Draw a card from the deck')
    .execute((_args, ctx) => {
      ctx.game.deck.first(Card)!.putInto(ctx.player.hand);
    });
}

export function createPlayAction(): ActionDefinition {
  return Action.create<TableFixtureGame>('play')
    .prompt('Play a card from your hand')
    .chooseFrom('card', {
      prompt: 'Select a card to play',
      choices: (ctx) => [...ctx.player.hand.all(Card)],
    })
    .execute(({ card }, ctx) => {
      ctx.player.score += card.points;
      card.remove();
      ctx.game.animate('played', {});
    });
}
`;

// The handler holds until Skip aborts it, so the pending panel stays up for as long as the check needs it.
const BOARD = `<template>
  <div class="held-board">{{ playing ? 'Playing' : 'Ready' }}</div>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { useAnimationEvents } from 'boardsmith/ui';

const playing = ref(false);
useAnimationEvents()?.registerHandler('played', async (_event, { signal }) => {
  playing.value = true;
  await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
  playing.value = false;
}, { skip: 'drop' });
</script>
`;

const UIS = `import { defineGameUIs, defaultUI } from 'boardsmith/ui';
import Board from './components/Board.vue';

export default defineGameUIs({ Board: defaultUI(Board) });
`;

const gameFrame = (page) => page.frameLocator('.dev-host__frame');
const PLAY = '[data-bs-pick="card"] .choice-btn';
const playReady = (page) => gameFrame(page).locator(PLAY).first().waitFor({ timeout: 60_000 });

await runBrowserRegression(
  {
    script: 'animation-skip-touch-browser.mjs',
    engines: ['chromium', 'webkit'],
    table: { files: { 'src/rules/actions.ts': ACTIONS, 'src/ui/uis.ts': UIS, 'src/ui/components/Board.vue': BOARD } },
  },
  async ({ launch, hostUrl }) => {
    const browser = await launch();
    try {
      const phone = { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' };
      await onFreshPage(browser, hostUrl, phone, playReady, async (page) => {
        const frame = gameFrame(page);
        const skip = frame.locator('.action-panel-pending .skip-btn');

        await check('375x812: the Skip button beside "Playing animations" is at least 44px each way (#1972)', async () => {
          await frame.locator(PLAY).first().tap();
          await skip.waitFor({ timeout: 10_000 });
          const box = await skip.boundingBox();
          assert(box, 'the Skip button is in the page but has no box, so it is not visible');
          assert(box.width >= 44 && box.height >= 44, `the Skip button is ${box.width}x${box.height}px, under the 44px tap floor`);
        });

        await check('375x812: tapping Skip ends the held animation', async () => {
          await skip.tap();
          const state = () => frame.locator('body').evaluate((body) => ({
            pending: !!body.querySelector('.action-panel-pending'),
            board: body.querySelector('.held-board')?.textContent,
          }));
          const after = await waitUntil(state, (now) => !now.pending && now.board === 'Ready', 10_000);
          assert(!after.pending && after.board === 'Ready', `Skip did not end the held animation: ${JSON.stringify(after)}`);
        });
      });
    } finally {
      await browser.close();
    }
    return summarise('for the animation Skip button on a touch screen');
  },
);
