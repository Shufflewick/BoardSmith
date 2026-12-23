#!/usr/bin/env node
// A short pick lays the Action Panel out along one line on a desktop and wraps it only as the width runs out on a phone, so it never scrolls behind "More" (#2172).
import { assert, check, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

const RULES = `import { defineSchema, rulesFor, value } from 'boardsmith/stepped';

const schema = defineSchema({ hired: value<string[]>() });
const rules = rulesFor(schema);

const hire = rules
  .move({ label: 'Hire', who: () => [1, 2] })
  .chooseMany('mercs', () => ({ from: ['Vrbansk', 'Surgeon', 'Rizen'], min: 2, max: 2 }), 'Choose the MERCs to hire')
  .apply(({ draft, picks }) => {
    draft.hired = picks.mercs;
  });

const scout = rules
  .move({ label: 'Scout', who: () => [1, 2] })
  .choose('sector', () => ['North', 'South', 'East'], 'Choose a sector to scout')
  .apply(() => {});

const train = rules
  .move({ label: 'Train', who: () => [1, 2] })
  .number('hours', () => ({ min: 1, max: 8 }), 'How many hours to train')
  .apply(() => {});

const rest = rules
  .move({ label: 'Rest', group: 'Camp at the edge of the map', prompt: 'Recover from your wounds', who: () => [1, 2] })
  .apply(() => {});

const recruit = rules
  .move({ label: 'Recruit', group: 'Camp at the edge of the map', who: () => [1, 2], when: () => 'Hire a MERC first' })
  .apply(() => {});

export const game = rules.game({ name: 'Mercs', players: { min: 2, max: 2 }, setup: () => ({ hired: [] }), moves: { hire, scout, train, rest, recruit } });
`;

const tableOf = (page) => page.frameLocator('iframe');

// The bar's controls and text in reading order, each with its box, and whether the bar scrolls.
const laidOut = (page) => tableOf(page).locator('#bs-actionbar').evaluate((bar) => {
  const pieces = [...bar.querySelectorAll('.bs-stepped-panel :is(.bs-stepped-panel__prompt, .bs-stepped-panel__limit, h3, button, .bs-stepped-panel__hint, .bs-stepped-panel__reason, label, input:not([type="checkbox"]))')]
    .filter((each) => each.closest('label') === each || each.closest('label') === null)
    .map((each) => {
      const box = each.getBoundingClientRect();
      return { text: each.textContent.trim() || each.getAttribute('aria-label') || '', left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width };
    });
  const style = getComputedStyle(bar);
  return {
    pieces,
    scrolls: bar.scrollHeight > bar.clientHeight + 1,
    wide: bar.scrollWidth > bar.clientWidth + 1,
    more: document.querySelector('[data-testid="bs-actionbar-more"]') !== null,
    inner: bar.getBoundingClientRect().right - parseFloat(style.paddingRight),
    gap: parseFloat(style.columnGap) || 0,
  };
});

// Pieces whose boxes share a band of height sit on one line.
const rows = (pieces) => {
  const lines = [];
  for (const piece of pieces) {
    const line = lines.at(-1);
    if (line !== undefined && piece.top < Math.min(...line.map((each) => each.bottom)) && piece.left >= line.at(-1).right) line.push(piece);
    else lines.push([piece]);
  }
  return lines;
};

async function open(page, move, first) {
  const bar = tableOf(page).locator('#bs-actionbar');
  // A check that failed part way leaves its pick open.
  if (await bar.getByRole('button', { name: 'Cancel' }).count() > 0) await bar.getByRole('button', { name: 'Cancel' }).click();
  await bar.getByRole('button', { name: move }).click({ timeout: 60_000 });
  await bar.getByText(first, { exact: true }).waitFor();
  return waitUntil(() => laidOut(page), (seen) => seen.pieces.some((each) => each.text === 'Cancel'), 5_000);
}

const named = (seen) => seen.pieces.map((each) => each.text).join(' | ');

// A move's prompt or reason sits on its button's line, right after it.
function besideTheirMoves(seen) {
  for (const [move, words] of [['Rest', 'Recover from your wounds'], ['Recruit', 'Hire a MERC first']]) {
    const button = seen.pieces.find((each) => each.text === move);
    const said = seen.pieces.find((each) => each.text === words);
    assert(button !== undefined && said !== undefined, `no ${move} with "${words}" among ${named(seen)}`);
    assert(said.top < button.bottom && said.bottom > button.top && said.left >= button.right, `"${words}" is not on ${move}'s line, right after it: ${named(seen)}`);
  }
}

await runBrowserRegression({ script: 'stepped-compact-panel-browser.mjs', stepped: { files: { 'src/rules/index.ts': RULES } }, engines: ['chromium', 'webkit'] }, async ({ launch, hostUrl, engine }) => {
  // WebKit, like Safari, tabs only to text fields; Option-Tab reaches every control.
  const tab = engine === 'webkit' ? 'Alt+Tab' : 'Tab';
  const browser = await launch();
  try {
    const desk = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await desk.goto(new URL('?seat=1', hostUrl).href);
    const deskBar = tableOf(desk).locator('#bs-actionbar');

    await check('1440px: the list of moves fits on one line and does not scroll', async () => {
      await deskBar.getByRole('button', { name: 'Hire' }).waitFor({ timeout: 60_000 });
      const seen = await laidOut(desk);
      assert(!seen.scrolls && !seen.more, `the bar scrolls behind More: ${named(seen)}`);
      assert(rows(seen.pieces).length === 1, `the moves take ${rows(seen.pieces).length} lines: ${named(seen)}`);
      besideTheirMoves(seen);
    });

    await check('1440px: a pick of exactly two of three names its count "Choose 2" and fits on one line with Done, Back and Cancel, with no scroll', async () => {
      const seen = await open(desk, 'Hire', 'Vrbansk');
      assert(seen.pieces.some((each) => each.text === 'Choose 2'), `no "Choose 2" among ${named(seen)}`);
      assert(!seen.scrolls && !seen.more, `the bar scrolls behind More: ${named(seen)}`);
      assert(rows(seen.pieces).length === 1, `the pick takes ${rows(seen.pieces).length} lines: ${named(seen)}`);
      for (const each of seen.pieces.filter((piece) => piece.text !== 'Choose 2' && !piece.text.startsWith('Hire'))) {
        assert(each.bottom - each.top >= 44 && each.width >= 44, `${each.text} is ${each.width}x${each.bottom - each.top}px, smaller than a 44px touch target`);
      }
      await deskBar.getByRole('button', { name: 'Cancel' }).click();
    });

    await check('1440px: a single pick and a number pick each fit on one line with no scroll', async () => {
      for (const [move, first] of [['Scout', 'North'], ['Train', 'OK']]) {
        const seen = await open(desk, move, first);
        assert(!seen.scrolls && !seen.more, `${move}: the bar scrolls behind More: ${named(seen)}`);
        assert(rows(seen.pieces).length === 1, `${move}: the pick takes ${rows(seen.pieces).length} lines: ${named(seen)}`);
        await deskBar.getByRole('button', { name: 'Cancel' }).click();
      }
    });

    await check('1440px: the keyboard ticks two MERCs, tabs on to Done and hires them', async () => {
      await open(desk, 'Hire', 'Vrbansk');
      const frame = tableOf(desk);
      assert(await frame.getByRole('group', { name: 'Choose 2' }).count() === 1, 'the MERCs are not one group named for its count');
      await frame.getByRole('checkbox', { name: 'Vrbansk' }).focus();
      await desk.keyboard.press('Space');
      await desk.keyboard.press(tab);
      await desk.keyboard.press('Space');
      await desk.keyboard.press(tab);
      await desk.keyboard.press(tab);
      const focused = await deskBar.evaluate(() => document.activeElement?.textContent?.trim());
      assert(focused === 'Done', `Tab from the last MERC lands on ${focused}, not Done`);
      await desk.keyboard.press('Enter');
      await frame.getByText('["Vrbansk","Surgeon"]').waitFor({ timeout: 5_000 });
    });
    await desk.close();

    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    await phone.goto(new URL('?seat=1', hostUrl).href);
    await check('390px: the moves wrap whole, each prompt and reason beside its move, with nothing wider than the bar', async () => {
      await tableOf(phone).locator('#bs-actionbar').getByRole('button', { name: 'Recruit' }).waitFor({ timeout: 60_000 });
      const seen = await laidOut(phone);
      assert(!seen.wide, `the bar scrolls sideways: ${named(seen)}`);
      besideTheirMoves(seen);
    });
    await check('390px: a pick wraps only when the width runs out, leaving no line with room for what comes next', async () => {
      const seen = await open(phone, 'Hire', 'Vrbansk');
      const lines = rows(seen.pieces);
      for (const [index, line] of lines.slice(0, -1).entries()) {
        const next = lines[index + 1][0];
        const room = seen.inner - line.at(-1).right - seen.gap;
        assert(room < next.width - 0.5, `line ${index + 1} ends with ${Math.round(room)}px free, room for ${next.text} (${Math.round(next.width)}px) that wrapped below it: ${named(seen)}`);
      }
      assert(!seen.wide, `the bar scrolls sideways: ${named(seen)}`);
    });
    await phone.close();
  } finally {
    await browser.close();
  }
  return summarise('for a compact Action Panel');
});
