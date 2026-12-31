#!/usr/bin/env node
// Crazy Eights as docs/getting-started.md writes it, with no board of its own, is played to its end by two people from the table BoardSmith draws, one at a desktop and one on a phone, with the Action Panel closed throughout (#2238).
import { readFileSync } from 'node:fs';
import { assert, assertLongNameWhole, check, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

const GUIDE = readFileSync(new URL('../docs/getting-started.md', import.meta.url), 'utf8');
const RULES = GUIDE.match(/<!-- typecheck: game src\/rules\/index\.ts -->\n```ts\n([\s\S]*?)```/)?.[1];
if (RULES === undefined) throw new Error('docs/getting-started.md no longer marks its whole rules file with "typecheck: game src/rules/index.ts".');

const PEOPLE = { 1: { viewport: { width: 1440, height: 900 } }, 2: { viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: 'dark' } };
// Far more than a game takes: past this, nobody is getting nearer the end.
const MOVES_AT_MOST = 400;

const frameOf = (page) => page.frameLocator('iframe');
const offered = (page) => frameOf(page).locator('.bs-table [data-lit], .bs-table__moves button');
const ended = async (page) => (await frameOf(page).getByText('The game is over').count()) > 0;

async function sit(browser, hostUrl, seat) {
  const page = await browser.newPage(PEOPLE[seat]);
  await page.goto(new URL(`?seat=${seat}`, hostUrl).href);
  await frameOf(page).locator('.bs-table').waitFor({ timeout: 60_000 });
  return page;
}

await runBrowserRegression({ script: 'stepped-drawn-table-browser.mjs', stepped: { files: { 'src/rules/index.ts': RULES } }, actionPanel: 'never chosen', engines: ['chromium', 'webkit'] }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    const pages = { 1: await sit(browser, hostUrl, 1), 2: await sit(browser, hostUrl, 2) };
    await check('phone: the table fits the screen, and every card in the hand is big enough for a thumb', async () => {
      const seen = await frameOf(pages[2]).locator('.bs-table').evaluate((table) => ({
        wide: table.ownerDocument.documentElement.scrollWidth,
        region: table.closest('[data-testid="bs-board"]').scrollWidth,
        cards: [...table.querySelectorAll('[aria-label^="Your hand"] .bs-table__card')].map((card) => card.getBoundingClientRect()).map(({ width, height, right }) => ({ width, height, right })),
      }));
      assert(seen.wide <= 390 && seen.region <= 390, `the table is ${Math.max(seen.wide, seen.region)}px wide on a 390px screen`);
      assert(seen.cards.length >= 5 && seen.cards.every(({ width, height, right }) => width >= 44 && height >= 44 && right <= 390), `the hand's cards are ${JSON.stringify(seen.cards)}`);
    });
    for (const [seat, page] of Object.entries(pages)) {
      await check(`seat ${seat}: a long name is whole over its player's place, so its seat still tells it from another like it (#2271)`, () => assertLongNameWhole(frameOf(page).locator('.bs-table__place h3')));
    }
    await check('two people play Crazy Eights to its end from the table alone: by keyboard and mouse at the desktop, and by touch on the phone', async () => {
      let moves = 0;
      for (let seat = 1; ; seat = 3 - seat) {
        const page = pages[seat];
        await waitUntil(async () => (await offered(page).count()) > 0 || (await ended(page)), Boolean);
        if (await ended(page)) break;
        const press = (control) => (seat === 2 ? control.tap() : moves % 4 === 0 ? control.press('Enter') : control.click());
        await press(offered(page).first());
        const suit = frameOf(page).locator('.bs-table__moves').getByRole('button', { name: 'spades', exact: true });
        await waitUntil(async () => (await suit.count()) > 0 || (await offered(page).count()) === 0, Boolean);
        if ((await suit.count()) > 0) await press(suit);
        const left = await waitUntil(() => offered(page).count(), (count) => count === 0);
        assert(left === 0, `seat ${seat}'s move ${moves + 1} was not played: the table still offers ${left} things to press`);
        assert((await frameOf(page).locator('#bs-actionbar').count()) === 0, `seat ${seat}'s Action Panel opened at move ${moves + 1}`);
        moves += 1;
        assert(moves < MOVES_AT_MOST, `the game was not over after ${moves} moves`);
      }
      for (const page of Object.values(pages)) assert(await waitUntil(() => ended(page), Boolean), 'a page does not say the game is over');
    });
  } finally {
    await browser.close();
  }
  return summarise('for the table drawn from the rules');
});
