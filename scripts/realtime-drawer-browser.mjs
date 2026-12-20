#!/usr/bin/env node
// The match keeps running while a phone's player list is open, so its controls must stay usable (#1936).
import { assert, check, runBrowserRegression, settle, summarise, waitUntil } from './browser-harness.mjs';

// A seat card's height, the least the open list shows however short the screen.
const LIST_FLOOR = 96;
const TALL = { width: 390, height: 844 };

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

// Where the open list sits against the touch controls, and how much of it would show without its height cap.
const listLayout = (page) => page.locator('.side-scroll').evaluate((list) => {
  const box = list.getBoundingClientRect();
  const controlsTop = Math.min(...['.bs-touch-dpad', '.bs-touch-action-button'].map((s) => document.querySelector(s).getBoundingClientRect().top));
  return { top: box.top, bottom: box.bottom, height: box.height, controlsTop, full: list.scrollHeight, clipped: list.scrollHeight > list.clientHeight };
});

// The list re-measures a frame after the screen changes size, so wait for it to fit rather than reading once.
const listFits = ({ top, bottom, height, controlsTop }) =>
  controlsTop - top >= LIST_FLOOR ? bottom <= controlsTop + 0.5 : height >= LIST_FLOOR - 0.5;

async function openOn(page, viewport) {
  await page.setViewportSize(viewport);
  if (!(await drawerOpen(page))) await page.locator('.mobile-strip__toggle').click();
  await settle(page);
  return waitUntil(() => listLayout(page), listFits, 5_000);
}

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

// The Action Panel's row wraps or not with the font's widths, so the short phones are sized from the room measured, not fixed heights.
async function shortPhones(page) {
  const tall = await openOn(page, TALL);
  const chrome = TALL.height - (tall.controlsTop - tall.top);
  return {
    short: { width: TALL.width, height: Math.round(chrome + (LIST_FLOOR + tall.full) / 2) },
    tiny: { width: TALL.width, height: Math.round(chrome + LIST_FLOOR / 2) },
  };
}

const playing = (page) => page.locator('.bs-touch-dpad').waitFor({ timeout: 60_000 })
  .then(() => page.locator('[data-bs-control="up"]').waitFor({ timeout: 60_000 }));

// Chromium only: a held press is DevTools touch input, which WebKit has no way to send.
await runBrowserRegression({ script: 'realtime-drawer-browser.mjs', engines: ['chromium'], realtime: true }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    const phone = await browser.newContext({ viewport: TALL, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
    const page = await phone.newPage();
    await page.goto(new URL('index.html', hostUrl).href);
    // The scaffold seats two, and the match plays once both have joined.
    const other = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await other.goto(new URL('index.html', hostUrl).href);
    await playing(page);

    // On the short phone the list is taller than the room above the controls; on the tiny one that room is under a card.
    const { short, tiny } = await shortPhones(page);
    for (const viewport of [TALL, short]) {
      const size = `${viewport.width}x${viewport.height}`;
      const list = await openOn(page, viewport);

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
        if (viewport === short) assert(list.clipped, `at ${size} the whole list fits above the controls, so this check cannot tell whether it would cover them`);
        assert(list.bottom <= list.controlsTop + 0.5, `the list ends at ${list.bottom}px, below the controls' top at ${list.controlsTop}px`);
      });
    }

    const tinyList = await openOn(page, tiny);
    await check(`${tiny.width}x${tiny.height}: on a phone too short for a seat card above the controls, the list still shows one`, async () => {
      assert(tinyList.controlsTop - tinyList.top < LIST_FLOOR, `there is ${tinyList.controlsTop - tinyList.top}px above the controls, room for a seat card, so this check cannot tell`);
      assert(tinyList.height >= LIST_FLOOR - 0.5, `the list is ${tinyList.height}px tall`);
    });

    await openOn(page, TALL);
    await check('390x844: scrolling the board into view keeps it clear of the touch controls as well as the bar', async () => {
      const room = await page.locator('.boardregion').evaluate((region) => ({
        scroll: parseFloat(getComputedStyle(region).scrollPaddingBottom),
        controlsTop: document.querySelector('.bs-touch-dpad').getBoundingClientRect().top,
        bottom: region.getBoundingClientRect().bottom,
      }));
      assert(room.scroll >= room.bottom - room.controlsTop, `the board scrolls into view ${room.scroll}px above its bottom, under the controls, which start ${room.bottom - room.controlsTop}px above it`);
    });
    await check('1280x800: a mouse page, which shows no touch controls, gives the board no room for them', async () => {
      const room = await other.locator('.boardregion').evaluate((region) => ({
        hidden: getComputedStyle(document.querySelector('.bs-touch-dpad').parentElement).display === 'none',
        kept: getComputedStyle(region).getPropertyValue('--bsg-touch-clearance').trim(),
      }));
      assert(room.hidden && room.kept === '0px', `the board keeps ${room.kept} for controls that are ${room.hidden ? 'hidden' : 'shown'}`);
    });
    await check('a tap on the backdrop beside the open player list closes it', async () => {
      const below = await page.locator('.side-scroll').evaluate((el) => el.getBoundingClientRect().bottom + 20);
      const point = { x: TALL.width / 2, y: below };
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
