#!/usr/bin/env node
// A short pick lays the Action Panel out along one line on a desktop and wraps it only as the width runs out on a phone, so it never scrolls behind "More" (#2172), each move's help and reason wait behind a "?" (#2201), and a text pick takes as many emoji as the rules allow (#2217).
import { assert, check, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

const HELP = 'Rest your paws at the edge of the orchard. '.repeat(8).trim();
const REASON = 'Hire a picker first, since nobody else can go out and bring baskets back to the barn.';
const TALL = 'Roll the whole cart down to the next orchard. '.repeat(80).trim();

const RULES = `import { defineSchema, rulesFor, value } from '@boardsmith/engine/stepped';

const schema = defineSchema({ hired: value<string[]>(), band: value<string>() });
const rules = rulesFor(schema);

const hire = rules
  .move({ label: 'Hire', who: () => [1, 2] })
  .chooseMany('pickers', () => ({ from: ['Marigold', 'Tobias', 'Fennel'], min: 2, max: 2 }), 'Choose the pickers to hire')
  .apply(({ draft, picks }) => {
    draft.hired = picks.pickers;
  });

const scout = rules
  .move({ label: 'Scout', who: () => [1, 2] })
  .choose('sector', () => ['North', 'South', 'East'], 'Choose a sector to scout')
  .apply(() => {});

const train = rules
  .move({ label: 'Train', who: () => [1, 2] })
  .number('hours', () => ({ min: 1, max: 8 }), 'How many hours to train')
  .apply(() => {});

const name = rules
  .move({ label: 'Name', who: () => [1, 2] })
  .text('band', () => ({ minLength: 1, maxLength: 5 }), 'Name the band')
  .apply(({ draft, picks }) => {
    draft.band = picks.band;
  });

const rest = rules
  .move({ label: 'Rest', group: 'Camp at the edge of the map', prompt: '${HELP}', who: () => [1, 2] })
  .apply(() => {});

const recruit = rules
  .move({ label: 'Recruit', group: 'Camp at the edge of the map', who: () => [1, 2], when: () => '${REASON}' })
  .apply(() => {});

const march = rules
  .move({ label: 'March', prompt: '${TALL}', who: () => [1, 2] })
  .apply(() => {});

export const game = rules.game({ name: 'Orchard', players: { min: 2, max: 2 }, setup: () => ({ hired: [], band: '' }), moves: { hire, scout, train, name, rest, recruit, march } });
`;

const tableOf = (page) => page.frameLocator('iframe');

// The bar's controls and text in reading order, each with its box, and whether the bar scrolls.
const laidOut = (page) => tableOf(page).locator('#bs-actionbar').evaluate((bar) => {
  const pieces = [...bar.querySelectorAll('.bs-stepped-panel :is(.bs-stepped-panel__prompt, .bs-stepped-panel__limit, h3, button, label, input:not([type="checkbox"]))')]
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

// Each move's help or reason waits behind a "?" on its button's line, right after it.
function besideTheirMoves(seen) {
  for (const move of ['Rest', 'Recruit', 'March']) {
    const at = seen.pieces.findIndex((each) => each.text === move);
    const [button, help] = seen.pieces.slice(at, at + 2);
    assert(at !== -1 && help?.text === `Help for ${move}`, `no "?" after ${move} among ${named(seen)}`);
    assert(help.top < button.bottom && help.bottom > button.top && help.left >= button.right - 0.5, `the "?" is not on ${move}'s line, right after it: ${named(seen)}`);
    assert(help.width >= 44 && help.bottom - help.top >= 44, `the "?" of ${move} is ${help.width}x${help.bottom - help.top}px, smaller than a 44px touch target`);
  }
}

// The one open tip holds these words and sits whole in the window, clear of its "?" but for the button's own padding.
async function tipShows(page, move, words) {
  const tip = tableOf(page).getByRole('tooltip');
  await tip.waitFor({ timeout: 5_000 });
  const seen = await tip.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const mark = document.querySelector('[aria-expanded="true"] svg').getBoundingClientRect();
    return { text: el.textContent.trim(), whole: box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight, covers: box.left < mark.right && box.right > mark.left && box.top < mark.bottom && box.bottom > mark.top };
  });
  assert(seen.text === words, `the tip of ${move} says "${seen.text}"`);
  assert(seen.whole, `the tip of ${move} runs out of the window`);
  assert(!seen.covers, `the tip of ${move} covers its "?"`);
  return tip;
}

async function restHelpByKey(page) {
  await tableOf(page).getByRole('button', { name: 'Help for Rest' }).focus();
  await page.keyboard.press('Enter');
  return tipShows(page, 'Rest', HELP);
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

    await check('1440px: help opens on hover, stays while the mouse is on it, and closes when it leaves', async () => {
      await deskBar.getByRole('button', { name: 'Help for Rest' }).hover();
      const tip = await tipShows(desk, 'Rest', HELP);
      await tip.hover();
      await tipShows(desk, 'Rest', HELP);
      await deskBar.getByRole('button', { name: 'Help for Recruit' }).hover();
      await tableOf(desk).getByRole('tooltip').filter({ hasText: REASON }).waitFor({ timeout: 5_000 });
      await tipShows(desk, 'Recruit', REASON);
      await deskBar.getByRole('button', { name: 'Hire' }).hover();
      await tip.waitFor({ state: 'hidden', timeout: 5_000 });
    });

    await check('1440px: the keyboard opens help taller than the window, scrolls it to its end and closes it', async () => {
      await deskBar.getByRole('button', { name: 'March', exact: true }).focus();
      await desk.keyboard.press(tab);
      await desk.keyboard.press('Enter');
      const tip = await tipShows(desk, 'March', TALL);
      const left = () => tip.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
      assert(await left() > 0, 'the help is not taller than its room, so this checks nothing');
      await waitUntil(async () => { await desk.keyboard.press('PageDown'); return left(); }, (rest) => rest <= 1, 5_000);
      await desk.keyboard.press('Escape');
      await tip.waitFor({ state: 'hidden', timeout: 5_000 });
    });

    await check('1440px: help opened from the keyboard closes when Tab leaves its "?"', async () => {
      const tip = await restHelpByKey(desk);
      await desk.keyboard.press(tab);
      await tip.waitFor({ state: 'hidden', timeout: 5_000 });
    });

    await check('1440px: help closes when its "?" moves, or is hidden with the panel', async () => {
      const tip = await restHelpByKey(desk);
      await desk.setViewportSize({ width: 1440, height: 700 });
      await tip.waitFor({ state: 'hidden', timeout: 5_000 });
      await desk.setViewportSize({ width: 1440, height: 900 });
      await deskBar.getByRole('button', { name: 'Help for Rest' }).hover();
      await tipShows(desk, 'Rest', HELP);
      const hideBar = (hidden) => deskBar.evaluate((bar, display) => { bar.style.display = display; }, hidden ? 'none' : '');
      await hideBar(true);
      await tip.waitFor({ state: 'hidden', timeout: 5_000 });
      await hideBar(false);
    });

    await check('1440px: a pick of exactly two of three names its count "Choose 2" and fits on one line with Done, Back and Cancel, with no scroll', async () => {
      const seen = await open(desk, 'Hire', 'Marigold');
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

    await check('1440px: the keyboard ticks two pickers, tabs on to Done and hires them', async () => {
      await open(desk, 'Hire', 'Marigold');
      const frame = tableOf(desk);
      assert(await frame.getByRole('group', { name: 'Choose 2' }).count() === 1, 'the pickers are not one group named for its count');
      await frame.getByRole('checkbox', { name: 'Marigold' }).focus();
      await desk.keyboard.press('Space');
      await desk.keyboard.press(tab);
      await desk.keyboard.press('Space');
      await desk.keyboard.press(tab);
      await desk.keyboard.press(tab);
      const focused = await deskBar.evaluate(() => document.activeElement?.textContent?.trim());
      assert(focused === 'Done', `Tab from the last picker lands on ${focused}, not Done`);
      await desk.keyboard.press('Enter');
      await frame.getByText('Marigold and Tobias').waitFor({ timeout: 5_000 });
    });

    await check('1440px: a text pick takes five emoji the rules count as five characters, and six bring the rules\' refusal', async () => {
      const field = tableOf(desk).getByRole('textbox', { name: 'Name the band' });
      await open(desk, 'Name', 'OK');
      await field.pressSequentially('\u{1F600}'.repeat(6));
      assert(await field.inputValue() === '\u{1F600}'.repeat(6), `the field holds "${await field.inputValue()}", not the six emoji typed`);
      await deskBar.getByRole('button', { name: 'OK' }).click();
      await deskBar.getByRole('alert').filter({ hasText: 'takes text from 1 to 5 characters long.' }).waitFor({ timeout: 5_000 });
      await field.fill('\u{1F600}'.repeat(5));
      await deskBar.getByRole('button', { name: 'OK' }).click();
      await tableOf(desk).getByText('\u{1F600}'.repeat(5)).waitFor({ timeout: 5_000 });
    });
    await desk.close();

    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    await phone.goto(new URL('?seat=1', hostUrl).href);
    await check('390px: the moves wrap whole, each "?" beside its move, with nothing wider than the bar', async () => {
      await tableOf(phone).locator('#bs-actionbar').getByRole('button', { name: 'Recruit', exact: true }).waitFor({ timeout: 60_000 });
      const seen = await laidOut(phone);
      assert(!seen.wide, `the bar scrolls sideways: ${named(seen)}`);
      besideTheirMoves(seen);
    });
    await check('390px: a tap opens help or a reason, a tap on another "?" moves to it, and a tap elsewhere closes it', async () => {
      const bar = tableOf(phone).locator('#bs-actionbar');
      const tip = tableOf(phone).getByRole('tooltip');
      for (const [move, words] of [['Rest', HELP], ['Recruit', REASON], ['March', TALL]]) {
        await bar.getByRole('button', { name: `Help for ${move}` }).tap();
        await tip.filter({ hasText: words }).waitFor({ timeout: 5_000 });
        await tipShows(phone, move, words);
      }
      await tableOf(phone).locator('.bs-stepped-page').first().tap({ position: { x: 5, y: 5 } });
      await tip.waitFor({ state: 'hidden', timeout: 5_000 });
    });
    await check('390px: a pick wraps only when the width runs out, leaving no line with room for what comes next', async () => {
      const seen = await open(phone, 'Hire', 'Marigold');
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
