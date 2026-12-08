import { assert, check, recordRealtimeFrames, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

async function playerAt(context, hostUrl) {
  const page = await context.newPage();
  const { received } = recordRealtimeFrames(page);
  await page.goto(hostUrl);
  return { page, snapshots: () => received.filter((message) => message.type === 'snapshot') };
}

await runBrowserRegression({ script: 'realtime-lobby-browser.mjs', realtime: { devFlags: ['--lobby'] } }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    const context = await browser.newContext();
    const host = await playerAt(context, new URL('index.html', hostUrl).href);
    const start = host.page.getByRole('button', { name: 'Start', exact: true });
    await start.waitFor({ timeout: 10_000 });
    await check('the real-time match waits for a second player', async () => {
      assert(await start.isDisabled(), 'the game can start below the minimum player count');
      assert(host.snapshots().length === 0, 'the host got a game snapshot before Start');
    });
    const guest = await playerAt(context, hostUrl);
    await guest.page.getByRole('list', { name: 'Players' }).getByText('Player 2').waitFor();
    await check('both browsers see the roster and the guest waits for the host', async () => {
      await host.page.getByRole('list', { name: 'Players' }).getByText('Player 2').waitFor();
      assert(await guest.page.getByRole('button', { name: 'Start', exact: true }).count() === 0, 'the guest can start the game');
      assert(guest.snapshots().length === 0, 'the guest got a game snapshot before Start');
    });
    await check('Start puts both browsers in the same two-player match', async () => {
      await start.click();
      const [first] = await waitUntil(host.snapshots, (snapshots) => snapshots.length > 0);
      const [second] = await waitUntil(guest.snapshots, (snapshots) => snapshots.length > 0);
      assert(first?.match.seats === 2 && first.seat === 1, 'the host did not get seat 1 in a two-player match');
      assert(second?.match.id === first.match.id && second.seat === 2, 'the guest did not get seat 2 in the same match');
      await guest.page.frameLocator('iframe').locator('[data-bs-control="up"]').waitFor();
    });
    await check('returning players reclaim their seats while extra browsers watch', async () => {
      const [first] = host.snapshots();
      await host.page.close();
      const watcher = await playerAt(context, hostUrl);
      const [watching] = await waitUntil(watcher.snapshots, (snapshots) => snapshots.length > 0);
      assert(watching?.match.id === first.match.id && watching.seat === null, 'an extra browser took a checked-in player’s seat');

      const previous = guest.snapshots().length;
      await guest.page.reload();
      const reconnects = await waitUntil(guest.snapshots, (snapshots) => snapshots.length > previous);
      const returning = reconnects.at(-1);
      assert(reconnects.length > previous && returning?.match.id === first.match.id && returning.seat === 2, 'the guest did not reclaim seat 2');
    });
  } finally {
    await browser.close();
  }
  return summarise('for the real-time lobby');
});
