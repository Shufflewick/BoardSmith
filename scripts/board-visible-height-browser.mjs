#!/usr/bin/env node
// A board sized to --bsg-board-visible-height fills the space between the notice row and the controls below it (#1962).
import { assert, check, runBrowserRegression, settle, summarise, waitUntil } from './browser-harness.mjs';

const PHONE = { width: 375, height: 667 };
const DESKTOP = { width: 800, height: 900 };
const SHORT_DESKTOP = { width: 1024, height: 620 };

// Stands in for a game board that fits itself to the visible height.
const fitBoardToVisibleHeight = (page) => page.locator('.game-shell__zoom-container').evaluate((zoom) => {
  for (const child of zoom.children) child.style.display = 'none';
  const probe = document.createElement('div');
  probe.dataset.testid = 'visible-height-probe';
  probe.style.cssText = 'width: 40px; height: var(--bsg-board-visible-height)';
  zoom.append(probe);
});

// The controls that can cover the board from below, each with its top, whichever shows.
const boardLayout = (page) => page.evaluate(() => {
  const box = (selector) => document.querySelector(selector)?.getBoundingClientRect();
  const region = document.querySelector('.boardregion');
  const probe = box('[data-testid="visible-height-probe"]');
  const covers = { 'the touch row': '.touch-controls', 'the Action Panel': '[data-testid="bs-actionbar"]', 'its toggle': '[data-testid="bs-actionbar-toggle"]' };
  const tops = Object.fromEntries(Object.entries(covers).map(([name, selector]) => [name, box(selector)]).filter(([, cover]) => cover && cover.height > 0).map(([name, cover]) => [name, cover.top]));
  return {
    touchRow: 'the touch row' in tops,
    tops,
    noticeBottom: box('.board-notice').bottom,
    probeTop: probe.top,
    probeBottom: probe.bottom,
    scrolls: region.scrollHeight > region.clientHeight,
  };
});

const covering = ({ tops, probeBottom }) => Object.entries(tops).filter(([, top]) => top < probeBottom - 0.5);
const reachesCover = ({ tops, probeBottom }) => Object.values(tops).some((top) => probeBottom >= top - 1);
const fits = (layout) => covering(layout).length === 0 && reachesCover(layout) && !layout.scrolls;

async function checkFits(page, label, touchRow) {
  await settle(page);
  await check(`${label}: a board as tall as --bsg-board-visible-height ends at the first thing covering it and does not scroll`, async () => {
    const layout = await waitUntil(() => boardLayout(page), fits, 5_000);
    assert(layout.touchRow === touchRow, `the touch row is ${layout.touchRow ? 'shown' : 'hidden'}, so this check cannot tell`);
    assert(layout.probeTop >= layout.noticeBottom - 0.5, `the board starts at ${layout.probeTop}px, above the notice row's bottom at ${layout.noticeBottom}px`);
    for (const [name, top] of covering(layout)) assert(false, `the board ends at ${layout.probeBottom}px, behind ${name}, which starts at ${top}px`);
    assert(reachesCover(layout), `the board ends at ${layout.probeBottom}px, short of the controls below it at ${JSON.stringify(layout.tops)}`);
    assert(!layout.scrolls, 'the board area scrolls');
  });
}

async function collapseBar(page) {
  await page.locator('[data-testid="bs-actionbar-toggle"]').click();
  assert(await waitUntil(() => page.locator('[data-testid="bs-actionbar"]').evaluate((bar) => bar.classList.contains('collapsed')), Boolean, 5_000), 'the Action Panel did not go down');
}

const playing = (page) => page.locator('[data-bs-control="up"]').waitFor({ timeout: 60_000 });

await runBrowserRegression({ script: 'board-visible-height-browser.mjs', engines: ['chromium'], realtime: true }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    const phone = await (await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true, reducedMotion: 'reduce' })).newPage();
    await phone.goto(new URL('index.html', hostUrl).href);
    // The scaffold seats two, and the match plays once both have joined.
    const desktop = await (await browser.newContext({ viewport: DESKTOP, reducedMotion: 'reduce' })).newPage();
    await desktop.goto(new URL('index.html', hostUrl).href);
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

    // A touch screen grows the toggle, and nothing else changes size with it.
    await desktop.locator('.game-shell__game').evaluate((game) => game.style.setProperty('--bsg-bar-edge', '44px'));
    await checkFits(desktop, '800x900 mouse, toggle grown', false);

    // Held at its least height, the board region moves down under a taller notice without changing size.
    await desktop.setViewportSize(SHORT_DESKTOP);
    await desktop.locator('.board-notice').evaluate((notice) => { notice.style.paddingBottom = '200px'; });
    await checkFits(desktop, '1024x620 mouse, notice row pins the board region at its least height', false);
    await desktop.locator('.board-notice').evaluate((notice) => { notice.style.paddingBottom = '300px'; });
    await checkFits(desktop, '1024x620 mouse, notice row grown further', false);
  } finally {
    await browser.close();
  }
  return summarise('for the visible board height above the bottom controls');
});
