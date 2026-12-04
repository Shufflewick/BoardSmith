#!/usr/bin/env node
// The match keeps running while a phone's player list is open, so its controls must stay usable (#1936).
import { assert, check, runBrowserRegression, settle, summarise, waitUntil } from './browser-harness.mjs';

// On the short phone the list is taller than the room above the controls.
const SHORT = { width: 390, height: 480 };
const PHONES = [{ width: 390, height: 844 }, SHORT];

// Each control, where a press lands on it, and whether the page shows it held.
const CONTROLS = [
  { name: 'the Action Panel button Up', selector: '[data-bs-control="up"]', at: { x: 0.5, y: 0.5 } },
  { name: 'the D-pad', selector: '.bs-touch-dpad', at: { x: 0.5, y: 0.15 } },
  { name: 'the action button', selector: '.bs-touch-action-button', at: { x: 0.5, y: 0.5 } },
];

const shownHeld = (page, selector) => page.locator(selector).evaluate((el) => {
  if (el.matches('.bs-touch-dpad')) return el.querySelector('[data-direction="up"]').style.fill.includes('--bs-dpad-held');
  if (el.matches('.bs-touch-action-button')) return el.style.background.includes('--bs-action-held');
  return el.getAttribute('aria-pressed') === 'true';
});

const drawerOpen = (page) => page.locator('.mobile-strip__toggle').evaluate((el) => el.getAttribute('aria-expanded') === 'true');

async function pointOn(page, { selector, at }) {
  const box = await page.locator(selector).boundingBox();
  return { x: box.x + box.width * at.x, y: box.y + box.height * at.y };
}

// What a finger at this point would land on, as the browser hit-tests it.
const landsOn = (page, point) => page.evaluate(({ x, y }) => {
  const el = document.elementFromPoint(x, y);
  return el ? `${el.tagName}.${[...el.classList].join('.')}` : 'nothing';
}, point);

async function touch(page, point, whileDown) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  try {
    await whileDown();
  } finally {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
  }
}

const playing = (page) => page.locator('.bs-touch-dpad').waitFor({ timeout: 60_000 })
  .then(() => page.locator('[data-bs-control="up"]').waitFor({ timeout: 60_000 }));

// Chromium only: a held press is DevTools touch input, which WebKit has no way to send.
await runBrowserRegression({ script: 'realtime-drawer-browser.mjs', engines: ['chromium'], realtime: true }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    const phone = await browser.newContext({ viewport: PHONES[0], hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
    const page = await phone.newPage();
    await page.goto(hostUrl);
    // The scaffold seats two, and the match plays once both have joined.
    const other = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await other.goto(hostUrl);
    await playing(page);

    for (const viewport of PHONES) {
      const size = `${viewport.width}x${viewport.height}`;
      await page.setViewportSize(viewport);
      if (!(await drawerOpen(page))) await page.locator('.mobile-strip__toggle').click();
      await settle(page);

      for (const control of CONTROLS) {
        await check(`${size}: with the player list open, ${control.name} takes a press and lets go of it`, async () => {
          const point = await pointOn(page, control);
          const lands = await page.locator(control.selector).evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), point);
          assert(lands, `a press on ${control.name} lands on ${await landsOn(page, point)}`);
          await touch(page, point, async () => {
            await waitUntil(() => shownHeld(page, control.selector), Boolean, 5_000);
          });
          await waitUntil(() => shownHeld(page, control.selector), (held) => !held, 5_000);
          assert(await drawerOpen(page), `pressing ${control.name} closed the player list`);
        });
      }

      await check(`${size}: the player list never reaches down over the touch controls`, async () => {
        const { reach, clipped } = await page.locator('.side-scroll').evaluate((el) => ({ reach: el.getBoundingClientRect().bottom, clipped: el.scrollHeight > el.clientHeight }));
        if (viewport === SHORT) assert(clipped, `at ${size} the whole list fits above the controls, so this check cannot tell whether it would cover them`);
        const controlsTop = Math.min(...await Promise.all(['.bs-touch-dpad', '.bs-touch-action-button'].map((s) => page.locator(s).evaluate((el) => el.getBoundingClientRect().top))));
        assert(reach <= controlsTop + 0.5, `the list ends at ${reach}px, below the controls' top at ${controlsTop}px`);
      });
    }

    await page.setViewportSize(PHONES[0]);
    await settle(page);
    await check('a tap on the backdrop beside the open player list closes it', async () => {
      const below = await page.locator('.side-scroll').evaluate((el) => el.getBoundingClientRect().bottom + 20);
      const point = { x: PHONES[0].width / 2, y: below };
      const top = await landsOn(page, point);
      assert(top.startsWith('DIV.scrim'), `a tap below the list lands on ${top}, not the backdrop`);
      await page.touchscreen.tap(point.x, point.y);
      await waitUntil(() => drawerOpen(page), (open) => !open, 5_000);
    });
  } finally {
    await browser.close();
  }
  return summarise('for the controls of a real-time game while its player list is open');
});
