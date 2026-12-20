#!/usr/bin/env node
import { assert, check, openTableSample, runBrowserRegression, settle, summarise } from './browser-harness.mjs';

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

// WebKit's Tab skips buttons, as Safari's does unless the player turns on full keyboard access.
await runBrowserRegression({ script: 'play-shell-toggles-browser.mjs', engines: ['chromium'], table: true }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const frame = await openTableSample(page, hostUrl);
    await settle(frame);
    await check('the side panel toggle shows a focus ring when tabbed to', async () => {
      await keyboardFocus(page, frame, '.side-edge');
      const look = await focusLook(frame, '.side-edge');
      assert(look.visible, 'the side panel toggle does not match :focus-visible after a Tab, so the check never saw keyboard focus');
      assert(look.shadow.includes(look.accent),
        `the side panel toggle shows no accent ring with keyboard focus: box-shadow is ${look.shadow}, outline ${look.outline}`);
    });
  } finally {
    await browser.close();
  }
  return summarise('for the play shell\'s side panel toggle');
});
