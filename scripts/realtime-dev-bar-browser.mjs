import { assert, check, recordRealtimeFrames, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

// A game whose start says which way it began, with one scenario besides setup.
const rules = `
export const realtimeGame = {
  seats: { min: 2, max: 4 },
  setup: () => ({ start: 'normal' }),
  scenarios: { 'Late start': () => ({ start: 'late' }) },
  step: (state) => state,
  outcome: () => null,
};
`;

const browserEntry = `
import { startRealtime } from 'boardsmith/realtime';
import { realtimeGame } from '../rules/index.js';

const app = document.querySelector('#app');
startRealtime({
  game: realtimeGame,
  readInput: () => null,
  draw: ({ current, seat }) => { app.textContent = current.start + ' start, seat ' + seat; },
  stopped: (error) => { app.textContent = error.message; },
});
`;

async function playerAt(context, hostUrl) {
  const page = await context.newPage();
  const { received } = recordRealtimeFrames(page);
  await page.goto(hostUrl);
  const snapshots = () => received.filter((message) => message.type === 'snapshot');
  return { page, snapshots, game: () => page.frameLocator('iframe') };
}

await runBrowserRegression({
  script: 'realtime-dev-bar-browser.mjs',
  realtime: { devFlags: [], files: { 'vite.config.ts': 'export default {}', 'src/rules/index.ts': rules, 'src/ui/main.ts': browserEntry } },
}, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    const first = await playerAt(await browser.newContext(), hostUrl);
    const second = await playerAt(await browser.newContext(), hostUrl);
    const applied = (player) => player.page.getByTestId('realtime-applied-scenario');
    await check('the dev bar names the game, its seats and the scenario the match started from, above the game', async () => {
      await first.game().getByText('normal start, seat 1').waitFor({ timeout: 15_000 });
      await second.game().getByText('normal start, seat 2').waitFor();
      const bar = first.page.locator('.bs-realtime-dev-bar');
      assert((await bar.textContent()).includes('2 seats'), 'the bar does not show the seat count');
      assert(await applied(first).textContent() === 'Started from Normal start', 'the bar does not say the match started normally');
      const options = await first.page.getByTestId('realtime-scenario-picker').locator('option').allTextContents();
      assert(JSON.stringify(options) === JSON.stringify(['Normal start', 'Late start']), `the picker offers ${JSON.stringify(options)}`);
    });
    await check('New game from a scenario restarts the match for every browser from that scenario', async () => {
      const [before] = first.snapshots();
      await first.page.getByTestId('realtime-scenario-picker').selectOption('Late start');
      await first.page.getByTestId('realtime-new-game').click();
      await first.game().getByText('late start, seat 1').waitFor();
      await second.game().getByText('late start, seat 2').waitFor();
      const [mine] = await waitUntil(() => first.snapshots().filter((snapshot) => snapshot.match.id !== before.match.id), (fresh) => fresh.length > 0);
      const [theirs] = await waitUntil(() => second.snapshots().filter((snapshot) => snapshot.match.id === mine.match.id), (fresh) => fresh.length > 0);
      assert(mine.match.scenario === 'Late start' && theirs.match.scenario === 'Late start', 'the new match does not name its scenario');
      assert(await applied(second).textContent() === 'Started from Late start', 'the other browser does not show the applied scenario');
      assert(await second.page.getByTestId('realtime-scenario-picker').inputValue() === 'Late start', 'the other browser\'s picker did not follow the new match');
    });
    await check('the applied scenario survives a reload', async () => {
      await second.page.reload();
      await second.game().getByText('late start, seat 2').waitFor();
      assert(await applied(second).textContent() === 'Started from Late start', 'a reload lost the applied scenario');
      assert(await second.page.getByTestId('realtime-scenario-picker').inputValue() === 'Late start', 'a reload reset the picker');
    });
    await check('New game from Normal start goes back to setup, every browser keeping its seat', async () => {
      await second.page.getByTestId('realtime-scenario-picker').selectOption('');
      await second.page.getByTestId('realtime-new-game').click();
      await first.game().getByText('normal start, seat 1').waitFor();
      await second.game().getByText('normal start, seat 2').waitFor();
      assert(await applied(first).textContent() === 'Started from Normal start', 'the bar still names the scenario');
    });
  } finally {
    await browser.close();
  }
  return summarise('for the real-time dev bar');
});
