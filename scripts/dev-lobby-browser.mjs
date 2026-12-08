import { assert, check, runBrowserRegression, summarise } from './browser-harness.mjs';

await runBrowserRegression({ script: 'dev-lobby-browser.mjs', table: { files: {}, devFlags: ['--lobby', '--players', '2'] } }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    const context = await browser.newContext();
    const host = await context.newPage();
    await host.goto(hostUrl);
    const start = host.getByRole('button', { name: 'Start', exact: true });
    const game = (page) => page.getByTitle('BoardSmith game', { exact: true });
    await start.waitFor();
    await check('the host waits for a second player', async () => {
      assert(await start.isDisabled(), 'the game can start with one of its two players');
      assert(await game(host).count() === 0, 'the game mounted before Start');
    });
    const opened = host.waitForEvent('popup');
    await host.evaluate(() => { window.open(location.href); });
    const guest = await opened;
    await guest.getByRole('list', { name: 'Players' }).getByText('Player 2').waitFor({ timeout: 10_000 });
    await check('both browsers wait and only the host can start', async () => {
      await host.getByRole('list', { name: 'Players' }).getByText('Player 2').waitFor();
      assert(await guest.getByRole('button', { name: 'Start', exact: true }).count() === 0, 'the guest can start the game');
      assert(await game(guest).count() === 0, 'the guest mounted the game before Start');
    });
    await check('Start seats both browsers at the same two-player table', async () => {
      await start.click();
      for (const page of [host, guest]) await game(page).waitFor();
      const seat = (page) => page.getByTestId('seat-switcher');
      await seat(host).filter({ hasText: 'Seat 1' }).waitFor();
      await seat(guest).filter({ hasText: 'Seat 2' }).waitFor();
      await guest.reload();
      await seat(guest).filter({ hasText: 'Seat 2' }).waitFor();
    });
    await check('reopening the dev URL in the same browser reclaims its open seat', async () => {
      await guest.close();
      const returning = await context.newPage();
      await returning.goto(hostUrl);
      await returning.getByTestId('seat-switcher').filter({ hasText: 'Seat 2' }).waitFor({ timeout: 10_000 });
    });
  } finally {
    await browser.close();
  }
  return summarise('for the table lobby');
});
