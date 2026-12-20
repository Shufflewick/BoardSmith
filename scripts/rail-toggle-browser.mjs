#!/usr/bin/env node
import { assert, check, openTableSample, runBrowserRegression, settle, summarise } from './browser-harness.mjs';

async function measure(frame, { hideChrome = false } = {}) {
  await settle(frame);
  return frame.locator('body').evaluate((body, hide) => {
    const doc = body.ownerDocument;
    const game = doc.querySelector('.game-shell__game');
    if (hide) game.classList.add('chrome-hidden');
    const probe = doc.createElement('div');
    probe.style.width = 'var(--bsg-rail-toggle-overhang)';
    doc.querySelector('.game-shell__zoom-container').append(probe);
    const token = probe.getBoundingClientRect().width;
    probe.remove();
    const toggle = doc.querySelector('.side-edge');
    const region = doc.querySelector('.boardregion').getBoundingClientRect();
    const overhang = toggle.checkVisibility() ? toggle.getBoundingClientRect().right - region.left : null;
    if (hide) game.classList.remove('chrome-hidden');
    return { token, overhang };
  }, hideChrome);
}

function assertOverhang(read, px) {
  assert(read.token === px, `padding by --bsg-rail-toggle-overhang gives ${read.token}px on screen, expected ${px}px`);
  assert(read.overhang === px, `the rail toggle reaches ${read.overhang}px over the board region, expected ${px}px`);
}

function assertNoToggle(read) {
  assert(read.token === 0, `padding by --bsg-rail-toggle-overhang gives ${read.token}px on screen with no toggle beside it, expected 0px`);
  assert(read.overhang === null, `the rail toggle shows, reaching ${read.overhang}px over the board region`);
}

await runBrowserRegression({ script: 'rail-toggle-browser.mjs', engines: ['chromium', 'webkit'], table: true }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const frame = await openTableSample(await context.newPage(), hostUrl);
    await check('with a mouse at 1440px the token is the 13px the toggle overhangs, panel open', async () => {
      assertOverhang(await measure(frame), 13);
    });
    await check('and with the panel collapsed to its rail', async () => {
      await frame.locator('.side-edge').click();
      await frame.locator('.sidebar.rail').waitFor();
      assertOverhang(await measure(frame), 13);
    });
    await check('at 200% zoom padding by the token still clears the 13px on screen', async () => {
      await frame.getByRole('button', { name: 'Game controls' }).click();
      await frame.getByRole('slider', { name: 'Zoom' }).fill('2');
      await frame.getByRole('slider', { name: 'Zoom' }).press('Escape');
      assertOverhang(await measure(frame), 13);
    });
    await check('the token is 0 with the chrome hidden', async () => {
      assertNoToggle(await measure(frame, { hideChrome: true }));
    });
    const player = await context.storageState();
    await context.close();

    for (const viewport of [{ width: 844, height: 390 }, { width: 390, height: 844 }]) {
      const phone = await browser.newContext({ viewport, hasTouch: true, isMobile: true, storageState: player });
      const touch = await openTableSample(await phone.newPage(), hostUrl);
      await check(`on a touch screen at ${viewport.width}x${viewport.height} there is no toggle`, async () => {
        const read = await measure(touch);
        // A short landscape phone always gets the rail, so it has no toggle (#2084).
        assertNoToggle(read);
      });
      await phone.close();
    }
  } finally {
    await browser.close();
  }
  return summarise("for the rail toggle's overhang");
});
