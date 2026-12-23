#!/usr/bin/env node
// On a phone held sideways, the open Action Panel shows a pick's prompt and one whole row of its choices, clear of the "More" fade, as soon as the move is pressed (#2170).
import { assert, check, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

const RULES = `import { defineSchema, rulesFor, value } from 'boardsmith/stepped';

const schema = defineSchema({ played: value<string | null>() });
const rules = rulesFor(schema);

const play = rules
  .move({ label: 'Play a card', who: () => [1, 2] })
  .choose('suit', () => ['Spades', 'Hearts', 'Diamonds', 'Clubs'], 'Choose the suit to lead')
  .choose('rank', () => ['Ace', 'King', 'Queen', 'Jack'], 'Choose the rank')
  .apply(({ draft, picks }) => {
    draft.played = \`\${picks.rank} of \${picks.suit}\`;
  });

export const game = rules.game({ name: 'Cards', players: { min: 2, max: 2 }, setup: () => ({ played: null }), moves: { play } });
`;

const tableOf = (page) => page.frameLocator('iframe');

// What of the bar's text and its first row of choices a player sees without scrolling the bar.
const shown = (page, choice) => tableOf(page).locator('#bs-actionbar').evaluate((bar, name) => {
  const style = getComputedStyle(bar);
  const box = bar.getBoundingClientRect();
  const top = box.top + parseFloat(style.borderTopWidth);
  const fade = document.querySelector('[data-testid="bs-actionbar-more"]')?.getBoundingClientRect() ?? null;
  const bottom = Math.min(top + bar.clientHeight, fade?.top ?? Infinity);
  const button = [...bar.querySelectorAll('button')].find((each) => each.textContent.trim() === name);
  if (button === undefined) return null;
  const row = [...button.parentElement.children].filter((each) => each.getBoundingClientRect().top === button.getBoundingClientRect().top);
  const lines = [...bar.querySelectorAll('.bs-stepped-panel__prompt, .bs-stepped-panel__path')].map((each) => each.getBoundingClientRect());
  return {
    rowBottom: Math.max(...row.map((each) => each.getBoundingClientRect().bottom)),
    textTop: Math.min(...lines.map((each) => each.top)),
    top,
    bottom,
    scrolled: bar.scrollTop,
  };
}, choice);

const whole = (seen) => seen !== null && seen.scrolled === 0 && seen.textTop >= seen.top - 0.5 && seen.rowBottom <= seen.bottom + 0.5;

async function checkShown(page, label, choice) {
  await check(label, async () => {
    const seen = await waitUntil(() => shown(page, choice), whole, 5_000);
    assert(seen !== null, `the bar offers no ${choice}`);
    assert(seen.scrolled === 0, `the bar is scrolled ${seen.scrolled}px`);
    assert(seen.textTop >= seen.top - 0.5, `the prompt starts at ${seen.textTop}px, above the bar's top at ${seen.top}px`);
    assert(seen.rowBottom <= seen.bottom + 0.5, `the first row of choices ends at ${seen.rowBottom}px, below what shows of the bar, which ends at ${seen.bottom}px`);
  });
}

await runBrowserRegression({ script: 'stepped-landscape-picks-browser.mjs', stepped: { files: { 'src/rules/index.ts': RULES } }, engines: ['chromium', 'webkit'] }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    for (const viewport of [{ width: 844, height: 390 }, { width: 667, height: 375 }]) {
      for (const touch of [true, false]) {
        const size = `${viewport.width}x${viewport.height} ${touch ? 'touch' : 'mouse'}`;
        const page = await browser.newPage({ viewport, hasTouch: touch });
        await page.goto(new URL('?seat=1', hostUrl).href);
        const bar = tableOf(page).locator('#bs-actionbar');
        await bar.getByRole('button', { name: 'Play a card' }).click({ timeout: 60_000 });
        await checkShown(page, `${size}: the move's prompt and a whole row of its first pick's choices show`, 'Spades');
        await bar.getByRole('button', { name: 'Hearts' }).click();
        await checkShown(page, `${size}: the second pick's prompt and a whole row of its choices show`, 'Ace');
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
  return summarise('for picks on a phone held sideways');
});
