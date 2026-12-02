#!/usr/bin/env node
import { assert, check, openTableSample, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

async function targets(page, frame) {
  const offset = await page.locator('.dev-host__frame').boundingBox();
  const inner = await frame.locator('body').evaluate((body) => {
    const doc = body.ownerDocument;
    const centre = (el) => {
      const r = el.getBoundingClientRect();
      return r.left + r.width / 2;
    };
    const line = doc.querySelector('[data-testid="bs-actionbar"]').getBoundingClientRect().top;
    return {
      line,
      down: line >= doc.defaultView.innerHeight - 15,
      width: doc.defaultView.innerWidth,
      // A looping animation, such as the turn indicator's dot, never ends, so only finite ones count as moving.
      moving: doc.getAnimations()
        .filter((one) => one.playState === 'running' && one.effect?.getTiming().iterations !== Infinity)
        .map((one) => `${one.animationName ?? one.transitionProperty} on .${one.effect?.target?.className}`)
        .join(', '),
      dots: centre(doc.querySelector('[data-testid="bs-actionbar"] .menubtn')),
      toggle: centre(doc.querySelector('[data-testid="bs-actionbar-toggle"]')),
    };
  });
  return { offset, ...inner };
}

const menuOpen = (frame) => frame.locator('[data-testid="bs-actionbar"] .menubtn').getAttribute('aria-expanded');
const barUp = (frame) => frame.locator('[data-testid="bs-actionbar-toggle"]').getAttribute('aria-expanded');

async function clickAt(page, frame, offset, x, y) {
  await frame.locator('body').evaluate(() => {
    window.__clicked = null;
    window.addEventListener('click', (event) => (window.__clicked = event.target), { capture: true, once: true });
  });
  await page.mouse.click(offset.x + x, offset.y + y);
  return frame.locator('body').evaluate(() => {
    const el = window.__clicked;
    if (!el) return { beneath: false, board: false, on: 'nothing' };
    return { beneath: !el.closest('.actionbar-frame'), board: el.closest('.boardregion') !== null, on: `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}` };
  });
}

await runBrowserRegression(
  {
    script: 'collapsed-bar-hit-area-browser.mjs',
    engines: ['chromium', 'webkit'],
    table: true,
  },
  async ({ launch, hostUrl }) => {
    const browser = await launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const frame = await openTableSample(page, hostUrl);
      for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
        const at = `${viewport.width}px`;
        await page.setViewportSize(viewport);
        if (await barUp(frame) === 'true') await frame.locator('[data-testid="bs-actionbar-toggle"]').click();
        await waitUntil(() => barUp(frame), (up) => up === 'false', 5_000);
        const layout = await waitUntil(
          () => targets(page, frame),
          (seen) => seen.down && !seen.moving && Math.abs(seen.width - seen.offset.width) < 1,
          5_000,
        );
        const { offset, line, dots, toggle } = layout;
        await check(`${at}: the bar goes down and the page settles before anything is clicked`, () => {
          assert(layout.down, `the bar's top is at ${line}px, not down at the foot of the frame`);
          assert(!layout.moving, `still moving in the frame: ${layout.moving}`);
          assert(Math.abs(layout.width - offset.width) < 1, `the frame is ${layout.width}px wide inside a ${offset.width}px iframe`);
        });

        await check(`${at}: a click 8px above the line opens the controls menu`, async () => {
          const click = await clickAt(page, frame, offset, dots, line - 8);
          const open = await waitUntil(() => menuOpen(frame), (seen) => seen === 'true', 2_000);
          assert(open === 'true', `the menu stayed shut; the click landed on ${click.on}`);
          assert(!click.beneath, `the click went to ${click.on}, under the line`);
          await page.keyboard.press('Escape');
          await waitUntil(() => menuOpen(frame), (seen) => seen === 'false', 2_000);
        });
        await check(`${at}: a click 13px above the line, past the dots' hit area, reaches the page beneath`, async () => {
          const click = await clickAt(page, frame, offset, dots, line - 13);
          assert(click.beneath, `the click went to ${click.on}, not to the page under the line`);
          assert(await menuOpen(frame) === 'false', 'the controls menu opened');
        });

        await check(`${at}: a click 16px above the line, past the toggle, reaches the board and the bar stays down`, async () => {
          const click = await clickAt(page, frame, offset, toggle, line - 16);
          assert(click.board, `the click went to ${click.on}, not to the board`);
          assert(await barUp(frame) === 'false', 'the bar came up');
        });
        await check(`${at}: a click 11px above the line, on the toggle, brings the bar back up`, async () => {
          const click = await clickAt(page, frame, offset, toggle, line - 11);
          const up = await waitUntil(() => barUp(frame), (seen) => seen === 'true', 2_000);
          assert(up === 'true', `the bar stayed down; the click landed on ${click.on}`);
          assert(!click.beneath, `the click went to ${click.on}, under the line`);
        });
      }
    } finally {
      await browser.close();
    }
    return summarise('with the action bar down in the dev host');
  },
);
