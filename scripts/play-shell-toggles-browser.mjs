#!/usr/bin/env node
import { assert, check, openTableSample, runBrowserRegression, settle, summarise } from './browser-harness.mjs';

const BAR_TOGGLE = '[data-testid="bs-actionbar-toggle"]';

// Shift+Tab then Tab, so the toggle takes focus from the keyboard, as :focus-visible needs.
async function keyboardFocus(page, frame, selector) {
  await frame.locator(selector).focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
}

function focusLook(frame, selector) {
  return frame.locator(selector).evaluate((el) => {
    const probe = el.ownerDocument.createElement('div');
    probe.style.color = 'var(--bsg-accent)';
    el.ownerDocument.body.append(probe);
    const accent = getComputedStyle(probe).color;
    probe.remove();
    const style = getComputedStyle(el);
    return { visible: el.matches(':focus-visible'), accent, shadow: style.boxShadow, outline: style.outlineStyle };
  });
}

function assertRing(look, name) {
  assert(look.visible, `${name} does not match :focus-visible after a Tab, so the check never saw keyboard focus`);
  assert(look.shadow.includes(look.accent),
    `${name} shows no accent ring with keyboard focus: box-shadow is ${look.shadow}, outline ${look.outline}`);
}

// Hit-tests the top line of the bar's content box under the toggle, where a first row's rightmost control starts.
function firstRowTop(frame) {
  return frame.locator('body').evaluate((body) => {
    const doc = body.ownerDocument;
    const bar = doc.querySelector('[data-testid="bs-actionbar"]');
    const toggle = doc.querySelector('[data-testid="bs-actionbar-toggle"]');
    const box = bar.getBoundingClientRect();
    const style = getComputedStyle(bar);
    const right = box.left + bar.clientLeft + bar.clientWidth - parseFloat(style.paddingRight);
    const y = box.top + bar.clientTop + parseFloat(style.paddingTop) + 0.5;
    const t = toggle.getBoundingClientRect();
    const misses = [];
    for (let x = Math.ceil(t.left); x < Math.min(t.right, right); x++) {
      const hit = doc.elementFromPoint(x, y);
      if (!bar.contains(hit)) misses.push({ x, on: hit ? `${hit.tagName.toLowerCase()}.${[...hit.classList].join('.')}` : 'nothing' });
    }
    return { misses, under: Math.min(t.right, right) - t.left, toggleTop: t.top, barTop: box.top, y };
  });
}

function assertFirstRowClear(row) {
  assert(row.under > 0, 'the toggle no longer sits over the bar\'s content box, so this check proves nothing');
  assert(row.toggleTop < row.barTop, `the toggle's top is at ${row.toggleTop}px, not above the bar's ${row.barTop}px`);
  const [first, last] = [row.misses[0], row.misses.at(-1)];
  assert(row.misses.length === 0, `taps on the first row's top edge at y ${row.y} land on ${first?.on} from x ${first?.x} to ${last?.x}, not on the bar`);
}

await runBrowserRegression({ script: 'play-shell-toggles-browser.mjs', engines: ['chromium', 'webkit'], table: true }, async ({ launch, engine, hostUrl }) => {
  const browser = await launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const frame = await openTableSample(page, hostUrl);
    await settle(frame);

    // WebKit's Tab skips buttons, as Safari's does unless the player turns on full keyboard access.
    if (engine === 'chromium') {
      await check('the side panel toggle shows a focus ring when tabbed to', async () => {
        await keyboardFocus(page, frame, '.side-edge');
        assertRing(await focusLook(frame, '.side-edge'), 'the side panel toggle');
      });
      await check('the action bar toggle shows a focus ring when tabbed to with the bar up', async () => {
        assert(await frame.locator(BAR_TOGGLE).getAttribute('aria-expanded') === 'true', 'the action bar is down');
        await keyboardFocus(page, frame, BAR_TOGGLE);
        assertRing(await focusLook(frame, BAR_TOGGLE), 'the action bar toggle');
      });
    }
    await check('at 1440x900 with a mouse, the bar toggle leaves the first row\'s top edge to the bar', async () => {
      assertFirstRowClear(await firstRowTop(frame));
    });
    const player = await context.storageState();
    await context.close();

    for (const viewport of [{ width: 844, height: 390 }, { width: 720, height: 450 }, { width: 390, height: 844 }]) {
      const phone = await browser.newContext({ viewport, hasTouch: true, isMobile: true, storageState: player });
      const touch = await openTableSample(await phone.newPage(), hostUrl);
      await settle(touch);
      await check(`at ${viewport.width}x${viewport.height} on a touch screen, the bar toggle leaves the first row's top edge to the bar`, async () => {
        assertFirstRowClear(await firstRowTop(touch));
      });
      await phone.close();
    }
  } finally {
    await browser.close();
  }
  return summarise('for the play shell\'s panel toggles');
});
