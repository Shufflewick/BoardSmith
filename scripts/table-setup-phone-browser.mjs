#!/usr/bin/env node
import { assert, check, onEachPhone, runBrowserRegression, step, summarise } from './browser-harness.mjs';

const RULES = `export { TableFixtureGame, TableFixturePlayer } from './game.js';
export * from './elements.js';
export * from './actions.js';
export { createGameFlow } from './flow.js';

import { TableFixtureGame } from './game.js';
import { metrics } from './metrics.js';

export const gameDefinition = {
  gameClass: TableFixtureGame,
  gameType: 'table-fixture',
  displayName: 'Table Fixture',
  minPlayers: 2,
  maxPlayers: 4,
  metrics,
  scenarios: {
    'Surgeon heals a wounded mercenary in the middle of a fight': () => {},
    'Second seat opens': () => {},
  },
} as const;
`;

const LONG_CHOICES = '[{ "value": "short", "label": "Short" }, { "value": "long", "label": "Every mercenary starts the campaign with a full squad of veterans" }]';

const BOARDSMITH_JSON = `{
  "name": "table-fixture",
  "backend": "table",
  "displayName": "Table Fixture",
  "description": "A fun game for 2-4 players",
  "audience": "casual",
  "tags": [],
  "playtime": { "min": 15, "max": 30 },
  "cooperative": false,
  "complexity": 2,
  "gameOptions": [
    { "id": "lootScale", "type": "number", "label": "Starting loot multiplier for the surgeon class in every campaign", "default": 1, "designerOnly": true },
    { "id": "start", "type": "select", "label": "Start", "choices": ${LONG_CHOICES}, "default": "short" }
  ],
  "playerOptions": [
    { "id": "squad", "type": "select", "label": "Squad", "choices": ${LONG_CHOICES}, "default": "short" }
  ]
}
`;

const LONG_SCENARIO = 'Surgeon heals a wounded mercenary in the middle of a fight';

function overflow(page) {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const wide = [...document.querySelectorAll('.table-setup, .table-setup *')]
      .filter((el) => el.getBoundingClientRect().left < -0.5 || el.getBoundingClientRect().right > width + 0.5)
      .map((el) => `${el.tagName.toLowerCase()}.${el.className} (from ${Math.round(el.getBoundingClientRect().left)}px to ${Math.round(el.getBoundingClientRect().right)}px)`);
    return { width, pageWidth: document.documentElement.scrollWidth, wide, scrolled: window.scrollX };
  });
}

async function fits(page) {
  const found = await overflow(page);
  assert(found.wide.length === 0 && found.pageWidth <= found.width, `the page is ${found.pageWidth}px wide on a ${found.width}px screen; past its edges: ${found.wide.join('; ')}`);
  assert(found.scrolled === 0, `the page scrolled ${found.scrolled}px sideways`);
}

const seated = (page) => page.locator('[data-testid="seat-switcher"]').waitFor({ timeout: 60_000 });

await runBrowserRegression({ script: 'table-setup-phone-browser.mjs', engines: ['chromium', 'webkit'], table: { files: { 'src/rules/index.ts': RULES, 'boardsmith.json': BOARDSMITH_JSON } } }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    await onEachPhone(browser, hostUrl, seated, async (page, size) => {
      await step(`opening Table setup at ${size}`, async () => {
        const menu = page.locator('button[aria-label="More dev controls"]');
        if (await menu.isVisible()) {
          await menu.click();
          await page.locator('#dev-overflow-menu [data-testid="table-setup-toggle"]').click();
        } else {
          await page.locator('.dev-chrome__bar-wide [data-testid="table-setup-toggle"]').click();
        }
        await page.locator('[data-testid="table-scenario-start"]').waitFor();
      });
      await check(`Table setup fits the screen at ${size}`, () => fits(page));
      await check(`starting a scenario leaves Table setup on the screen at ${size}`, async () => {
        await page.locator('[data-testid="table-scenario-picker"]').selectOption(LONG_SCENARIO);
        await page.locator('[data-testid="table-scenario-start"]').click();
        await page.locator('[data-testid="table-scenario"]').filter({ hasText: LONG_SCENARIO }).waitFor();
        await fits(page);
      });
    });
  } finally {
    await step('closing the browser', () => browser.close());
  }
  return summarise('for Table setup on a phone');
});
