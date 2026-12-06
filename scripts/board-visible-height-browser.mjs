#!/usr/bin/env node
// A board sized to --bsg-board-visible-height fills the space between the notice row and the controls below it (#1962).
import { assert, check, runBrowserRegression, settle, summarise, waitUntil } from './browser-harness.mjs';

const PHONE = { width: 375, height: 667 };
const DESKTOP = { width: 800, height: 900 };

// Stands in for a game board that fits itself to the visible height.
const fitBoardToVisibleHeight = (page) => page.locator('.game-shell__zoom-container').evaluate((zoom) => {
  for (const child of zoom.children) child.style.display = 'none';
  const probe = document.createElement('div');
  probe.dataset.testid = 'visible-height-probe';
  probe.style.cssText = 'width: 40px; height: var(--bsg-board-visible-height)';
  zoom.append(probe);
});

// The first thing covering the board from below: the touch row when it shows, otherwise the bar or its toggle.
const boardLayout = (page) => page.evaluate(() => {
  const box = (selector) => document.querySelector(selector)?.getBoundingClientRect();
  const region = document.querySelector('.boardregion');
  const probe = box('[data-testid="visible-height-probe"]');
  const row = box('.touch-controls');
  const coverTop = row && row.height > 0
    ? row.top
    : Math.min(box('[data-testid="bs-actionbar"]').top, box('[data-testid="bs-actionbar-toggle"]').top);
  return {
    touchRow: Boolean(row && row.height > 0),
    noticeBottom: box('.board-notice').bottom,
    probeTop: probe.top,
    probeBottom: probe.bottom,
    coverTop,
    scrolls: region.scrollHeight > region.clientHeight,
  };
});

const fits = ({ probeBottom, coverTop, scrolls }) => Math.abs(probeBottom - coverTop) <= 1 && !scrolls;

async function checkFits(page, label, touchRow) {
  await settle(page);
  await check(`${label}: a board as tall as --bsg-board-visible-height ends at the first thing covering it and does not scroll`, async () => {
    const layout = await waitUntil(() => boardLayout(page), fits, 5_000);
    assert(layout.touchRow === touchRow, `the touch row is ${layout.touchRow ? 'shown' : 'hidden'}, so this check cannot tell`);
    assert(layout.probeTop >= layout.noticeBottom - 0.5, `the board starts at ${layout.probeTop}px, above the notice row's bottom at ${layout.noticeBottom}px`);
    assert(Math.abs(layout.probeBottom - layout.coverTop) <= 1, `the board ends at ${layout.probeBottom}px, but the controls below it start at ${layout.coverTop}px`);
    assert(!layout.scrolls, 'the board area scrolls');
  });
}

async function collapseBar(page) {
  await page.locator('[data-testid="bs-actionbar-toggle"]').click();
  await waitUntil(() => page.locator('[data-testid="bs-actionbar"]').evaluate((bar) => bar.classList.contains('collapsed')), Boolean, 5_000);
}

const playing = (page) => page.locator('[data-bs-control="up"]').waitFor({ timeout: 60_000 });

await runBrowserRegression({ script: 'board-visible-height-browser.mjs', engines: ['chromium'], realtime: true }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    const phone = await (await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true, reducedMotion: 'reduce' })).newPage();
    await phone.goto(hostUrl);
    // The scaffold seats two, and the match plays once both have joined.
    const desktop = await (await browser.newContext({ viewport: DESKTOP, reducedMotion: 'reduce' })).newPage();
    await desktop.goto(hostUrl);
    await Promise.all([playing(phone), playing(desktop)]);
    await phone.locator('.bs-touch-dpad').waitFor({ timeout: 60_000 });

    for (const [page, size, touchRow] of [[phone, '375x667 touch', true], [desktop, '800x900 mouse', false]]) {
      await fitBoardToVisibleHeight(page);
      await checkFits(page, `${size}, bar open`, touchRow);
      await collapseBar(page);
      await checkFits(page, `${size}, bar put down`, touchRow);
      await page.locator('.board-notice').evaluate((notice) => { notice.style.paddingBottom = '120px'; });
      await checkFits(page, `${size}, notice row grown`, touchRow);
    }
  } finally {
    await browser.close();
  }
  return summarise('for the visible board height above the bottom controls');
});
