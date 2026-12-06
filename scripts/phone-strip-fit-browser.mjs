#!/usr/bin/env node
import { assert, check, openTableSample, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

const RULES = `export { TableFixtureGame, TableFixturePlayer } from './game.js';
export * from './elements.js';
export * from './actions.js';
export { createGameFlow } from './flow.js';

import { TableFixtureGame } from './game.js';
import { metrics } from './metrics.js';

export const gameDefinition = {
  gameClass: TableFixtureGame,
  gameType: 'table-fixture',
  displayName: 'Table Fixture',
  minPlayers: 2,
  maxPlayers: 6,
  metrics,
} as const;
`;

const APP = `<script setup lang="ts">
import { GameShell } from 'boardsmith/ui';
import uis from './uis.js';
</script>

<template>
  <GameShell :uis="uis" phone-strip-extra="below">
    <template #player-strip-extra="{ player }">
      <span class="score" :aria-label="\`\${player.name} score 0\`" style="display: block; width: 18px; height: 18px; background: gray"></span>
    </template>
  </GameShell>
</template>
`;

function readStrip(frame) {
  return frame.locator('.mobile-strip').evaluate((strip) => {
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    };
    const row = strip.querySelector('.strip-tokens');
    const mask = getComputedStyle(row).maskImage;
    const stops = mask === 'none' ? [] : mask.match(/rgba?\([^)]*\)|transparent/g);
    const faded = (stop) => stop === 'transparent' || /rgba\([^)]*,\s*0\)$/.test(stop);
    return {
      fits: row.scrollWidth <= row.clientWidth,
      faded: { start: stops.length > 0 && faded(stops[0]), end: stops.length > 0 && faded(stops.at(-1)) },
      row: box(row),
      toggle: box(strip.querySelector('.mobile-strip__toggle')),
      seats: [...row.querySelectorAll('.pt')].map((pt) => ({ tok: box(pt.querySelector('.tok')), score: box(pt.querySelector('.score')) })),
    };
  });
}

await runBrowserRegression({
  script: 'phone-strip-fit-browser.mjs',
  engines: ['chromium', 'webkit'],
  table: { files: { 'src/rules/index.ts': RULES, 'src/ui/App.vue': APP }, devFlags: ['--players', '6'] },
}, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    const frame = await openTableSample(page, hostUrl);
    const placed = await readStrip(frame);

    await check('at 390px on a touch phone six seats with a score below each token fit in one row (#1965)', async () => {
      assert(placed.seats.length === 6, `the strip shows ${placed.seats.length} seats, not 6`);
      const rows = new Set(placed.seats.map((s) => Math.round((s.tok.top + s.tok.bottom) / 2)));
      assert(rows.size === 1 && placed.fits, `seats on ${rows.size} rows, row fits: ${placed.fits}`);
      for (const { tok, score } of placed.seats) {
        assert(score.top >= tok.bottom, `a score is not under its token: ${JSON.stringify({ tok, score })}`);
        assert(Math.abs((score.left + score.right) / 2 - (tok.left + tok.right) / 2) <= 1, `a score is not centred under its token: ${JSON.stringify({ tok, score })}`);
      }
      assert(placed.seats.at(-1).tok.right <= placed.toggle.left, `the last seat runs under the toggle: ${placed.seats.at(-1).tok.right} > ${placed.toggle.left}`);
    });

    await check('a strip whose seats all fit shows no overflow cue (#1965)', async () => {
      assert(!placed.faded.start && !placed.faded.end, JSON.stringify(placed.faded));
    });

    await frame.locator('.mobile-strip .score').evaluateAll((scores) => {
      for (const score of scores) score.style.width = '64px';
    });
    await check('wider seats scroll, the toggle stays put, and the far edge fades to say more seats are there (#1965)', async () => {
      const wide = await waitUntil(() => readStrip(frame), (read) => read.faded.end);
      assert(!wide.fits && wide.faded.end && !wide.faded.start, `fits: ${wide.fits}, cue: ${JSON.stringify(wide.faded)}`);
      assert(JSON.stringify(wide.toggle) === JSON.stringify(placed.toggle), `the toggle moved: ${JSON.stringify(placed.toggle)} to ${JSON.stringify(wide.toggle)}`);
    });

    await frame.locator('.mobile-strip .strip-tokens').evaluate((row) => row.scrollTo({ left: row.scrollWidth }));
    await check('scrolled to the end, the cue moves to the start edge (#1965)', async () => {
      const end = await waitUntil(() => readStrip(frame), (read) => read.faded.start);
      assert(end.faded.start && !end.faded.end, JSON.stringify(end.faded));
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await frame.getByRole('button', { name: 'Collapse panel' }).click();
    await frame.locator('.side-scroll .seat-strip .score').first().waitFor();
    await frame.locator('.side-scroll .score').evaluateAll((scores) => {
      for (const score of scores) score.style.width = '96px';
    });
    await check('the desktop rail, which wraps rather than scrolls, never fades a seat wider than it (#1965 review F1)', async () => {
      const masks = await waitUntil(
        () => frame.locator('.side-scroll .strip-tokens').evaluate((row) => getComputedStyle(row).maskImage),
        (mask) => mask !== 'none',
        2_000,
      );
      assert(masks === 'none', `the rail is masked: ${masks}`);
    });
  } finally {
    await browser.close();
  }
  return summarise('for the phone strip fit');
});
