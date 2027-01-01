#!/usr/bin/env node
import { assert, check, runBrowserRegression, summarise } from './browser-harness.mjs';

async function watchTouchEnds(page) {
  await page.evaluate(() => {
    window.touchEnds = [];
    window.addEventListener('touchend', (event) => {
      window.touchEnds.push(event.cancelable && event.defaultPrevented);
    }, { passive: true });
  });
}

async function tapTwice(control, verifyInput) {
  const before = await control.evaluate(() => ({ count: window.touchEnds.length, scale: window.visualViewport.scale }));
  await control.tap();
  await control.tap();
  const after = await control.evaluate((_, count) => ({
    ends: window.touchEnds.slice(count),
    scale: window.visualViewport.scale,
  }), before.count);
  await verifyInput();
  assert(after.ends.length === 2 && after.ends.every(Boolean), `two taps must cancel their touchend defaults, got ${JSON.stringify(after.ends)}`);
  assert(after.scale === before.scale, `two taps changed the page scale from ${before.scale} to ${after.scale}`);
}

await runBrowserRegression({ script: 'realtime-touch-zoom-browser.mjs', engines: ['webkit', 'chromium'], realtime: true }, async ({ launch, engine, hostUrl }) => {
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await page.goto(new URL('index.html', hostUrl).href);
    const other = await browser.newPage();
    await other.goto(new URL('index.html', hostUrl).href);
    const startingCell = page.locator('.board .cell').first().and(page.locator('[data-seat="1"]'));
    await startingCell.waitFor({ state: 'attached' });
    await watchTouchEnds(page);

    await check('rapid taps on the D-pad move the pawn and block double-tap zoom', async () => {
      await tapTwice(page.locator('.bs-touch-dpad [data-direction="right"]'), () => startingCell.waitFor({ state: 'detached' }));
    });
    await check('rapid taps on the action button paint a cell and block double-tap zoom', async () => {
      await tapTwice(page.locator('.bs-touch-action-button'), () => page.getByText('Cells painted: Seat 1: 1, Seat 2: 0.').waitFor());
    });
    await check('taps outside the controls keep their browser default', async () => {
      const count = await page.evaluate(() => window.touchEnds.length);
      await page.getByText(/Cells painted:/).tap();
      const ends = await page.evaluate((count) => window.touchEnds.slice(count), count);
      assert(ends.length === 1 && ends[0] === false, `a tap on the board text must keep its touchend default, got ${JSON.stringify(ends)}`);
    });
    // Only Chromium loses it (#1955). A screenshot past the edge of the screen makes it set its preferences again.
    if (engine === 'chromium') await check('the phone is still a touch screen, and the desktop is not, once Chromium sets its preferences again', async () => {
      for (const [shown, touch] of [[page, true], [other, false]]) {
        const devtools = await shown.context().newCDPSession(shown);
        await devtools.send('Page.captureScreenshot', { captureBeyondViewport: true, clip: { x: 0, y: 0, width: 10, height: 2000, scale: 1 } });
        const now = await shown.evaluate(() => ({ coarse: matchMedia('(pointer: coarse)').matches, points: navigator.maxTouchPoints }));
        assert(now.coarse === touch && now.points === Number(touch), `a page with touch ${touch ? 'on' : 'off'} now says ${JSON.stringify(now)}`);
      }
    });
  } finally {
    await browser.close();
  }
  return summarise('for taps on and off real-time touch controls');
});
