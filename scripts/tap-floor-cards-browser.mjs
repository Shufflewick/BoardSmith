#!/usr/bin/env node
import { assert, check, onEachPhone, runBrowserRegression, summarise, tapSizes, waitUntil } from './browser-harness.mjs';

// Less a hundredth for the floating point in a hex's corners.
const FLOOR = 44 - 0.01;

const TARGETS = {
  cards: { selector: '.card-face' },
  deck: { selector: '.deck-stack' },
};

const sampleReady = (page) => page.frameLocator('.dev-host__frame').locator('.card-face').first().waitFor({ timeout: 60_000 });

await runBrowserRegression(
  { script: 'tap-floor-cards-browser.mjs', engines: ['chromium', 'webkit'], table: true },
  async ({ launch, hostUrl }) => {
    const browser = await launch();
    try {
      await onEachPhone(browser, hostUrl, sampleReady, async (page, size) => {
        const frame = page.frameLocator('.dev-host__frame');
        const seen = await waitUntil(() => tapSizes(frame, TARGETS), (now) => now.targets.cards.smallest >= FLOOR && now.targets.deck.smallest >= FLOOR);
        for (const [name, { selector }] of Object.entries(TARGETS)) {
          await check(`${size}: every one of the ${name} is at least 44px on its shorter side`, () => {
            const target = seen.targets[name];
            assert(target.count > 0, `found none of ${selector}`);
            assert(target.smallest >= FLOOR, `the smallest of ${selector} is ${target.smallest}px on its shorter side, under the 44px tap floor`);
          });
        }
        await check(`${size}: the page does not scroll sideways`, () => {
          assert(seen.page.sideways <= 0, `the page scrolls ${seen.page.sideways}px sideways`);
        });
      });
    } finally {
      await browser.close();
    }
    return summarise('for the table sample\'s cards on a phone');
  },
);
