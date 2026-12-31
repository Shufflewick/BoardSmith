#!/usr/bin/env node
// `boardsmith dev`'s bar warns while one seat of a world sees more than the platform carries, whichever seat the tab plays, and play goes on (#2257), and its Debug panel shows a seat no tab has open, or says it cannot (#2267).
import { assert, check, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

const RULES = `import { defineSchema, perSeat, value, worldRulesFor } from '@boardsmith/engine/stepped';

const schema = defineSchema({ crates: perSeat(value<string>(), { see: 'owner' }), waves: value<number>() });
const rules = worldRulesFor(schema);

export const game = rules.world({
  name: 'Cellar',
  seats: 3,
  setup: () => ({ crates: { 1: '', 2: 'oak', 3: '' }, waves: 0 }),
  derived: {
    mine: (_view, seat) => {
      if (seat === 3) throw new Error('no lantern');
      return {};
    },
  },
  moves: {
    fill: rules.move({ label: "Fill seat 2's cellar", who: () => [1] }).apply(({ draft }) => {
      draft.crates[2] = 'c'.repeat(5 * 1024 * 1024);
    }),
    wave: rules.move({ label: 'Wave', who: () => [1] }).apply(({ draft }) => {
      draft.waves += 1;
    }),
  },
});
`;

const WARNING = "The platform would refuse this world as it stands: what seat 2 sees of the world may take 10.00 MB, over the 7.94 MB the platform carries. For the game's developer: show each seat fewer or smaller partitions.";

const files = { 'src/rules/index.ts': RULES, 'boardsmith.json': JSON.stringify({ name: 'stepped-fixture', backend: 'world' }) };

await runBrowserRegression({ script: 'stepped-world-too-big-browser.mjs', stepped: { files }, engines: ['chromium', 'webkit'] }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: DESKTOP });
    await page.goto(hostUrl);
    const act = (name) => page.frameLocator('iframe').locator('#bs-actionbar').getByRole('button', { name }).click();
    const warned = async (wanted) => {
      const text = await waitUntil(() => page.locator('.dev-bar__warning').textContent(), (shown) => shown === wanted);
      assert(text === wanted, `the bar warns ${JSON.stringify(text)}, not ${JSON.stringify(wanted)}`);
      assert((await page.locator('.dev-bar__warning').isVisible()) === (wanted !== ''), `the warning ${wanted === '' ? 'takes room with nothing to say' : 'does not show'}`);
    };
    await check('Debug shows a seat no tab has open, and says so of one whose view throws until it is unticked', async () => {
      await page.getByRole('button', { name: 'Debug' }).click();
      const debug = page.getByRole('region', { name: 'Debug' });
      await debug.getByRole('tab', { name: 'Views' }).click();
      const reads = async (seat, wanted) => {
        const text = await waitUntil(() => debug.getByRole('region', { name: `Seat ${seat}` }).textContent(), (shown) => shown.includes(wanted));
        assert(text.includes(wanted), `seat ${seat} reads ${JSON.stringify(text)}, not ${JSON.stringify(wanted)}`);
      };
      const notice = () => page.locator('.dev-bar__notice').textContent();
      await reads(2, 'oak');
      await debug.getByRole('checkbox', { name: 'Seat 3' }).check();
      await reads(3, 'This seat could not be shown. The bar says why.');
      assert((await notice()).includes('no lantern'), `the bar says ${JSON.stringify(await notice())}`);
      await debug.getByRole('checkbox', { name: 'Seat 3' }).uncheck();
      const after = await waitUntil(notice, (text) => text === '');
      assert(after === '', `the bar still says ${JSON.stringify(after)}`);
      await page.getByRole('button', { name: 'Debug' }).click();
    });
    await check("the bar warns of the seat that sees too much, from another seat's tab, and play goes on", async () => {
      await page.getByRole('button', { name: /^Moves/ }).click();
      await warned('');
      await act("Fill seat 2's cellar");
      await warned(WARNING);
      await act('Wave');
      await page.getByRole('list', { name: 'Moves' }).getByRole('button', { name: /wave/ }).waitFor();
      await warned(WARNING);
    });
    await check('on a phone the warning wraps inside the screen', async () => {
      await page.setViewportSize(PHONE);
      const wide = await page.evaluate(() => document.documentElement.scrollWidth);
      assert(wide <= PHONE.width, `with the warning shown, the page is ${wide}px wide on a ${PHONE.width}px phone`);
    });
    await check('going back to before the move drops the warning', async () => {
      await page.getByRole('list', { name: 'Moves' }).getByRole('button', { name: 'Before the first move' }).click();
      await warned('');
    });
  } finally {
    await browser.close();
  }
  return summarise('for the warning of a world too big for the platform');
});
