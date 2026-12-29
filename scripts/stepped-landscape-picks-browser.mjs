#!/usr/bin/env node
// On a phone held sideways, the open Action Panel shows a pick's prompt and one whole row of its choices, clear of the "More" fade, as soon as the move is pressed, whatever stands above them and however the bar was scrolled (#2170).
import { assert, check, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

const RULES = `import { defineSchema, rulesFor, value } from '@boardsmith/engine/stepped';

const schema = defineSchema({ played: value<string | null>() });
const rules = rulesFor(schema);

const play = rules
  .move({ label: 'Play a card', who: () => [1, 2] })
  .choose('suit', () => ['Spades', 'Hearts', 'Diamonds', 'Clubs'], 'Choose the suit to lead')
  .choose('rank', () => ['Ace', 'King', 'Queen', 'Jack'], 'Choose the rank of the card you lead; every other player must follow it if they can, or else discard a card of their own choosing')
  .apply(({ draft, picks }) => {
    draft.played = \`\${picks.rank} of \${picks.suit}\`;
  });

const discard = rules
  .move({ label: 'Discard', who: () => [1, 2] })
  .chooseMany('cards', () => ({ from: ['Ace', 'King', 'Queen', 'Jack', 'Ten', 'Nine', 'Eight', 'Seven'], min: 1, max: 3 }), 'Choose up to three cards to discard')
  .apply(() => {});

const name = rules
  .move({ label: 'Name a card', who: () => [1, 2] })
  .choose('card', () => Array.from({ length: 40 }, (_, i) => \`Card \${i + 1}\`), 'Choose a card to name')
  .apply(() => {});

export const game = rules.game({ name: 'Cards', players: { min: 2, max: 2 }, setup: () => ({ played: null }), moves: { play, discard, name } });
`;

const tableOf = (page) => page.frameLocator('iframe');

// What of the bar's text and its first row of choices a player sees without scrolling the bar.
const shown = (page, choice) => tableOf(page).locator('#bs-actionbar').evaluate((bar, name) => {
  const style = getComputedStyle(bar);
  const box = bar.getBoundingClientRect();
  const top = box.top + parseFloat(style.borderTopWidth);
  const fade = document.querySelector('[data-testid="bs-actionbar-more"]')?.getBoundingClientRect() ?? null;
  const bottom = Math.min(top + bar.clientHeight, fade?.top ?? Infinity);
  const choice = [...bar.querySelectorAll('button, label')].find((each) => each.textContent.trim() === name);
  if (choice === undefined) return null;
  const row = [...choice.parentElement.children].filter((each) => each.getBoundingClientRect().top === choice.getBoundingClientRect().top);
  const lines = [...bar.querySelectorAll('.bs-stepped-panel__prompt, .bs-stepped-panel__path')].map((each) => each.getBoundingClientRect());
  return {
    rowBottom: Math.max(...row.map((each) => each.getBoundingClientRect().bottom)),
    textTop: Math.min(...lines.map((each) => each.top)),
    top,
    bottom,
  };
}, choice);

const whole = (seen) => seen !== null && seen.textTop >= seen.top - 0.5 && seen.rowBottom <= seen.bottom + 0.5;

async function checkShown(page, label, choice) {
  await check(label, async () => {
    const seen = await waitUntil(() => shown(page, choice), whole, 5_000);
    assert(seen !== null, `the bar offers no ${choice}`);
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
        // Pressed with the bar scrolled to its end, as a player who scrolled down to reach a choice leaves it.
        await bar.evaluate((scroller) => {
          scroller.scrollTop = scroller.scrollHeight;
          [...scroller.querySelectorAll('button')].find((each) => each.textContent.trim() === 'Hearts').click();
        });
        await checkShown(page, `${size}: the second pick's prompt, wrapped over lines, and a whole row of its choices show, though the bar was scrolled`, 'Ace');
        await bar.getByRole('button', { name: 'Cancel' }).click();
        await bar.getByRole('button', { name: 'Discard' }).click();
        await checkShown(page, `${size}: a pick of several shows its prompt, its count and a whole row of its choices`, 'Ace');
        await bar.getByRole('button', { name: 'Cancel' }).click();
        await bar.getByRole('button', { name: 'Name a card' }).click();
        await checkShown(page, `${size}: a pick of many shows its prompt, its search row and a whole row of its choices`, 'Card 1');
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
  return summarise('for picks on a phone held sideways');
});
