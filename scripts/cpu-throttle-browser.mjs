#!/usr/bin/env node
import { assert, check, openTableSample, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

// Layout and style counts vary a few per run, so their figures are twice the most seen; elements is exact.
const RECORDED = {
  render: { layouts: 64, styles: 116, elements: 359 },
  push: { layouts: 64, styles: 146, elements: 359 },
};

async function counts(cdp, frame) {
  // The bar's More mark is set from its ResizeObserver, so it can be a frame behind a push (#1708).
  await frame.locator('body').evaluate(() => new Promise((rendered) => requestAnimationFrame(() => requestAnimationFrame(rendered))));
  const { metrics } = await cdp.send('Performance.getMetrics');
  const metric = (name) => metrics.find((each) => each.name === name).value;
  const elements = await frame.locator('body').evaluate((body) => body.ownerDocument.querySelectorAll('*').length);
  return { layouts: metric('LayoutCount'), styles: metric('RecalcStyleCount'), elements };
}

function holdTo(step, now) {
  const over = Object.entries(RECORDED[step]).filter(([name, most]) => now[name] > most);
  assert(
    over.length === 0,
    `${over.map(([name, most]) => `${name} is ${now[name]}, over the ${most} recorded`).join('; ')}. ` +
      `Make the ${step} cheaper again, or raise RECORDED.${step} in scripts/cpu-throttle-browser.mjs on purpose.`,
  );
}

// Chromium only: CPU throttling and these counts come from Chromium's DevTools protocol.
await runBrowserRegression({ script: 'cpu-throttle-browser.mjs', engines: ['chromium'], table: true }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await cdp.send('Performance.enable');

    const frame = await openTableSample(page, hostUrl);
    // The dev Debug panel mounts after the board, so a busy machine would otherwise count before it lands (#1672).
    await frame.locator('.debug-panel').waitFor({ state: 'attached', timeout: 30_000 });
    const rendered = await counts(cdp, frame);
    console.log(`  render: ${JSON.stringify(rendered)}`);
    await check('rendering the whole game at a quarter of the CPU does no more work than recorded', () => holdTo('render', rendered));

    const myHand = frame.locator('[data-bs-el-name="hand-1"]');
    const hand = myHand.locator('.hand-card');
    const full = await hand.count();
    const choices = frame.locator('[data-testid="bs-actionbar"] .choice-btn');
    const offered = await choices.count();
    const choice = choices.first();
    const card = (await choice.innerText()).trim();
    await choice.click();
    await myHand.locator(`[data-bs-el-name="${card}"]`).waitFor({ state: 'detached', timeout: 30_000 });
    const refilled = await waitUntil(() => hand.count(), (now) => now === full, 60_000);
    assert(refilled === full, `the hand never filled again after the play: ${refilled} cards, not ${full}`);
    const reoffered = await waitUntil(() => choices.count(), (now) => now === offered, 30_000);
    assert(reoffered === offered, `the Action Panel never offered the next play: ${reoffered} choices, not ${offered}`);
    const after = await counts(cdp, frame);
    const pushed = { layouts: after.layouts - rendered.layouts, styles: after.styles - rendered.styles, elements: after.elements };
    console.log(`  push: ${JSON.stringify(pushed)}`);
    await check('a state push at a quarter of the CPU does no more work than recorded', () => holdTo('push', pushed));
  } finally {
    await browser.close();
  }
  return summarise('for the work a slow CPU is asked to do');
});
