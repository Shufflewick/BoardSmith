#!/usr/bin/env node
// A log longer than its panel shows its newest line without scrolling, and a player reading older lines is not moved when a line arrives (#2198). Run in WebKit too, which anchors no scroll of its own.
import { assert, check, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

const RULES = `import { defineSchema, rulesFor, value } from '@boardsmith/engine/stepped';

const schema = defineSchema({ said: value<number>(), turns: value<number>() });
const rules = rulesFor(schema);

const say = rules
  .move({ label: 'Say', who: () => [1] })
  .number('count', () => ({ min: 1, max: 80 }), 'How many lines')
  .apply(({ draft, picks, log }) => {
    for (let line = 1; line <= picks.count; line++) log(\`Line \${draft.said + line} of a story long enough to wrap in the sidebar, told by Maximiliana_Featherstonehaugh_the_Unabridged_and_Never_Hyphenated.\`);
    draft.said += picks.count;
    draft.turns += 1;
  });

export const game = rules.game({ name: 'Story', players: { min: 2, max: 2 }, setup: () => ({ said: 0, turns: 0 }), moves: { say } });
`;
const BOARD = `<script setup lang="ts">
import { useSeat } from '@boardsmith/engine/stepped/ui';
import type { game } from '../rules/index.js';

const seat = useSeat<typeof game>();
</script>

<template>
  <p data-testid="said">{{ seat.view?.data.said }}</p>
  <button v-for="count in [1, 80]" :key="count" type="button" @click="seat.start('say').then(() => seat.pick(count))">Say {{ count }}</button>
</template>
`;
// Each move makes the players' cards above the log taller as well.
const STATS = `<script setup lang="ts">
import { useSeat } from '@boardsmith/engine/stepped/ui';
import type { game } from '../rules/index.js';

defineProps<{ seat: number; compact: boolean }>();
const mine = useSeat<typeof game>();
</script>

<template>
  <div v-if="!compact" :style="{ height: 30 + (mine.view?.data.turns ?? 0) * 5 + 'px' }"></div>
</template>
`;
const UI = `import { defineUi } from '@boardsmith/engine/ui';
import type { game } from '../rules/index.js';
import Board from './Board.vue';
import Stats from './Stats.vue';

export default defineUi<typeof game>({ board: Board, handles: ['say'], stats: Stats });
`;

const tableOf = (page) => page.frameLocator('iframe');
const logOf = (page) => tableOf(page).locator('section[aria-label="Message log"]');

async function open(browser, hostUrl, seat, viewport, touch = false) {
  const page = await browser.newPage({ viewport, hasTouch: touch });
  await page.goto(new URL(`?seat=${seat}`, hostUrl).href);
  await tableOf(page).locator('[data-testid="said"]').waitFor({ timeout: 60_000 });
  return page;
}

// Where a line, by default the newest, sits against the area that scrolls the log, once the page has drawn.
const place = (page, line = null) => logOf(page).evaluate(async (log, wanted) => {
  await new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn)));
  const area = log.id === '' ? log.parentElement : log;
  const lines = [...log.querySelectorAll('li')];
  const number = (item) => Number(/\d+/.exec(item.textContent)[0]);
  const found = wanted === null ? lines.reduce((newest, item) => (number(item) > number(newest) ? item : newest)) : lines.find((item) => number(item) === wanted);
  const box = found.getBoundingClientRect();
  const room = area.getBoundingClientRect();
  return { number: number(found), top: box.top, seen: box.top >= room.top && box.bottom <= room.bottom, overflows: area.scrollHeight > area.clientHeight };
}, line);

async function assertNewestSeen(page, number) {
  const newest = await place(page);
  assert(newest.overflows, 'the log fits its panel, so the check proves nothing');
  assert(newest.number === number, `the newest line is ${newest.number}, not ${number}`);
  assert(newest.seen, `line ${number}, the newest, is out of sight`);
}

// A player's name is often one word, wider than the log on a phone's rail.
async function assertInside(page) {
  const { content, box } = await logOf(page).locator('ol').evaluate((list) => ({ content: list.scrollWidth, box: list.clientWidth }));
  assert(content <= box, `the lines are ${content}px wide in a log ${box}px wide`);
}

async function readOlder(page, line) {
  await logOf(page).evaluate((log, wanted) => [...log.querySelectorAll('li')].find((item) => item.textContent.startsWith(`Line ${wanted} `)).scrollIntoView({ block: 'center' }), line);
  const older = await place(page, line);
  assert(older.seen, `line ${line} did not scroll into view`);
  return older;
}

await runBrowserRegression({ script: 'stepped-log-browser.mjs', stepped: { files: { 'src/rules/index.ts': RULES, 'src/ui/Board.vue': BOARD, 'src/ui/Stats.vue': STATS, 'src/ui/index.ts': UI } }, actionPanel: 'never chosen', engines: ['chromium', 'webkit'] }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    const teller = await open(browser, hostUrl, 1, { width: 1440, height: 900 });
    let said = 0;
    const say = async (count, readers) => {
      await tableOf(teller).getByRole('button', { name: `Say ${count}`, exact: true }).click();
      said += count;
      for (const page of readers) {
        const shown = await waitUntil(() => tableOf(page).locator('[data-testid="said"]').textContent(), (text) => text === String(said));
        assert(shown === String(said), `the page shows ${shown} lines said, not ${said}`);
      }
    };
    await say(80, [teller]);

    const wide = await open(browser, hostUrl, 2, { width: 1440, height: 900 });
    const rail = await open(browser, hostUrl, 2, { width: 844, height: 390 }, true);
    const phone = await open(browser, hostUrl, 2, { width: 390, height: 844 }, true);
    const pages = { 'the wide sidebar': wide, "the rail's log": rail, 'the phone menu': phone };
    const toggle = tableOf(phone).locator('[data-testid="bs-menu-toggle"]');
    await tableOf(rail).locator('[aria-controls="bs-stepped-log"]').click();
    await toggle.click();

    for (const [where, page] of Object.entries(pages)) {
      await check(`${where}: a long log opens on its newest line`, () => assertNewestSeen(page, said));
      await check(`${where}: a long name breaks inside the log`, () => assertInside(page));
      await check(`${where}: a line that arrives is seen without scrolling`, async () => {
        await say(1, [page]);
        await assertNewestSeen(page, said);
      });
      await check(`${where}: a player reading older lines is not moved when a line arrives and the players' cards grow`, async () => {
        const before = await readOlder(page, 40);
        await say(1, [page]);
        const after = await place(page, 40);
        assert(Math.abs(after.top - before.top) <= 1, `line 40 moved from ${before.top}px to ${after.top}px`);
      });
    }
    await check('the wide sidebar: scrolled until the newest line is at its top, past the players, it still shows a line that arrives', async () => {
      await logOf(wide).evaluate((log) => {
        log.scrollIntoView({ block: 'start' });
        log.parentElement.scrollTop -= 1;
      });
      await assertNewestSeen(wide, (await place(wide)).number);
      await say(1, [wide]);
      await assertNewestSeen(wide, said);
    });
    await check('the phone menu: opened again after reading older lines, the log is on its newest line', async () => {
      await toggle.click();
      await say(1, [phone]);
      await toggle.click();
      await assertNewestSeen(phone, said);
    });
  } finally {
    await browser.close();
  }
  return summarise('for the message log');
});
