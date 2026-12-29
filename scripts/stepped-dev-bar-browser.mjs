#!/usr/bin/env node
// `boardsmith dev`'s bar over a @boardsmith/engine/stepped table (#2171): one tab that follows whose turn it is, an address that stops it on one seat, Follow switched off or a seat chosen by name to play against the bot (#2205, #2206), the move list, a deal from a chosen seed, seat count, options, seat options and scenario (#2184, #2190), each seat's colour from the palette (#2174), and the Debug panel and its edit (#2185).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assert, check, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

// Each seat takes a stone in turn from a pile whose size is an option, at a table of two or three, from the seat the table names; each seat picks a faction no other holds and a handicap.
const RULES = `import { defineSchema, nextSeat, rulesFor, value } from '@boardsmith/engine/stepped';

const schema = defineSchema({ stones: value<number>(), turn: value<number>() });
const rules = rulesFor(schema);

const take = rules.move({ label: 'Take a stone', who: (state) => state.turn }).apply(({ draft, seat, seats, end }) => {
  draft.stones -= 1;
  if (draft.stones === 0) end({ winners: [seat] });
  draft.turn = nextSeat(seat, seats);
});

export const game = rules.game({
  name: 'Pile',
  players: { min: 2, max: 3 },
  options: { pile: { type: 'number', label: 'Stones in the pile', default: 15, min: 5, max: 30 }, first: { type: 'seat', label: 'First to take', default: 'first' } },
  seatOptions: {
    faction: { type: 'select', label: 'Faction', exclusive: true, choices: [{ value: 'red', label: 'Red' }, { value: 'blue', label: 'Blue' }, { value: 'green', label: 'Green' }] },
    handicap: { type: 'number', label: 'Handicap', default: 0, min: 0, max: 3 },
  },
  setup: ({ options }) => ({ stones: options.pile, turn: options.first }),
  scenarios: {
    'Last stone': () => ({ stones: 1, turn: 2 }),
    Broken: () => {
      throw new Error('no pile');
    },
  },
  moves: { take },
  bot: { fill: (view) => view, score: () => 0.5 },
});
`;

// The palette the lobby would offer, which the bar offers instead.
const CONFIG = JSON.stringify({
  name: 'stepped-fixture',
  backend: 'table',
  colorPalette: [
    { id: 'red', label: 'Red', hex: '#b5544e' },
    { id: 'blue', label: 'Blue', hex: '#5a7fa8' },
    { id: 'green', label: 'Green', hex: '#6f9e74' },
    { id: 'gold', label: 'Gold', hex: '#c9a64b' },
  ],
});

// Playwright reads no option as disabled, so the option's own property says.
const offOffer = (colours, seat, colour) => colours.getByLabel(seat).locator(`option[value="${colour}"]`).evaluate((option) => option.disabled);

const tableOf = (page) => page.frameLocator('iframe');
const seatButton = (page) => page.locator('[aria-controls="dev-seat-menu"]');
const seatShown = (page) => seatButton(page).textContent().then((text) => text.replace('▾', '').trim());
const takeStone = (page) => tableOf(page).locator('#bs-actionbar').getByRole('button', { name: 'Take a stone' });

// The tab shows the seat named, and once it is that seat's turn, offers it the move.
async function shows(page, label, turn = true) {
  const seen = await waitUntil(() => seatShown(page), (text) => text === label);
  assert(seen === label, `the seat menu reads ${JSON.stringify(seen)}, not ${JSON.stringify(label)}`);
  if (turn) await takeStone(page).waitFor({ timeout: 60_000 });
}

async function menuSeat(page, name) {
  await seatButton(page).click();
  await page.locator('#dev-seat-menu').getByRole('button', { name }).click();
}

await runBrowserRegression({ script: 'stepped-dev-bar-browser.mjs', stepped: { files: { 'src/rules/index.ts': RULES, 'boardsmith.json': CONFIG } }, engines: ['chromium', 'webkit'] }, async ({ launch, hostUrl, fixture }) => {
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: DESKTOP });
    await page.goto(hostUrl);
    await check('desktop: the bare address follows whose turn it is, so one tab plays both seats without the seat menu', async () => {
      await shows(page, 'Following · Seat 1');
      await takeStone(page).click();
      await shows(page, 'Following · Seat 2');
      assert(new URL(page.url()).search === '', `following changed the address to ${page.url()}`);
    });
    await check('desktop: an address with ?seat=1 keeps the tab there with no bot, and following again goes to whose turn it is', async () => {
      await page.goto(`${hostUrl}?seat=1`);
      await shows(page, 'Seat 1', false);
      assert(new URL(page.url()).search === '?seat=1', `the address is ${page.url()}, not ?seat=1`);
      assert((await page.getByRole('button', { name: /^Moves \(\d+\)$/ }).textContent()) === 'Moves (1)', 'a bot moved for the seat the address left open');
      await menuSeat(page, /Follow whose turn it is/);
      await shows(page, 'Following · Seat 2');
    });
    await check('desktop: the move list goes back before the first move, where following plays the first seat again', async () => {
      await page.getByRole('button', { name: /^Moves \(1\)$/ }).click();
      const moves = page.getByRole('list', { name: 'Moves' });
      assert((await moves.getByRole('button').allTextContents()).join(' | ') === 'Before the first move | 1. Seat 1: take {}', 'the move list is not the one move made');
      await moves.getByRole('button', { name: 'Before the first move' }).click();
      await shows(page, 'Following · Seat 1');
    });
    await check('desktop: Table setup shows the seed, and deals again from a chosen seed, seat count and option', async () => {
      await page.getByRole('button', { name: 'Table setup' }).click();
      const setup = page.getByRole('region', { name: 'Table setup' });
      assert((await setup.getByTestId('game-seed').textContent()) !== '', 'the setup shows no seed');
      await setup.getByLabel('Seed').fill('chosen');
      await setup.getByLabel('Players').fill('3');
      await setup.getByLabel('Stones in the pile').fill('9');
      await setup.getByRole('button', { name: 'Deal' }).click();
      const seed = await waitUntil(() => setup.getByTestId('game-seed').textContent(), (text) => text === 'chosen');
      assert(seed === 'chosen', `the setup shows the seed ${seed}`);
      assert((await setup.locator('dd').allTextContents()).includes('9'), 'the setup does not show the pile of 9 it dealt');
      await seatButton(page).click();
      assert((await page.locator('#dev-seat-menu').getByRole('button', { name: /^Seat/ }).count()) === 3, 'the seat menu does not list the three seats dealt');
      await page.keyboard.press('Escape');
    });
    await check("desktop: Table setup gives each seat its own colour from the palette, and the board draws the seat in it at once", async () => {
      const colours = page.getByRole('region', { name: 'Table setup' }).getByRole('group', { name: 'Seat colours' });
      const seat1 = colours.getByLabel('Seat 1');
      assert((await seat1.inputValue()) === 'red', 'seat 1 does not start on the first colour');
      assert(await offOffer(colours, 'Seat 2', 'red'), "seat 2 is offered seat 1's colour");
      await seat1.selectOption('gold');
      const drawn = await waitUntil(() => tableOf(page).locator('html').evaluate((html) => getComputedStyle(html).getPropertyValue('--bsg-seat-1').trim()), (hex) => hex === '#c9a64b');
      assert(drawn === '#c9a64b', `the board draws seat 1 in ${drawn}, not Gold`);
      assert(await offOffer(colours, 'Seat 2', 'gold'), "seat 2 is offered seat 1's new colour");
      assert(!(await offOffer(colours, 'Seat 2', 'red')), "seat 2 is not offered the colour seat 1 gave up");
    });
    await check('desktop: a tab on a seat a new deal drops plays seat 1, and the bar keeps saying why', async () => {
      await page.goto(`${hostUrl}?seat=3`);
      await shows(page, 'Seat 3', false);
      await page.getByRole('button', { name: 'Table setup' }).click();
      const setup = page.getByRole('region', { name: 'Table setup' });
      await setup.getByLabel('Players').fill('2');
      await setup.getByRole('button', { name: 'Deal' }).click();
      await shows(page, 'Seat 1');
      const said = 'There is no seat 3 at this table of 2, so this tab plays seat 1.';
      const notice = await page.locator('.dev-bar__notice').textContent();
      assert(notice === said, `the bar says ${JSON.stringify(notice)}`);
      await menuSeat(page, /Follow whose turn it is/);
    });
    await check("desktop: Table setup deals each seat its own options, swaps an exclusive one another seat holds, and keeps them through a seat count, New game and Save as test (#2190)", async () => {
      const setup = page.getByRole('region', { name: 'Table setup' });
      const seatPicks = (seat) => setup.getByRole('group', { name: `Seat ${seat}`, exact: true });
      const fact = (label) => setup.locator(`dl > div:has(> dt:text-is("${label}")) > dd`).textContent();
      await setup.getByLabel('Players').fill('3');
      assert((await seatPicks(3).getByLabel('Faction').inputValue()) === 'green', 'the seat added is not given the faction no seat holds');
      await seatPicks(2).getByLabel('Faction').selectOption('red');
      assert((await seatPicks(1).getByLabel('Faction').inputValue()) === 'blue', "seat 1 was not handed seat 2's faction when seat 2 took red");
      await seatPicks(3).getByLabel('Handicap').fill('2');
      await setup.getByLabel('First to take').selectOption('3');
      await setup.getByRole('button', { name: 'Deal' }).click();
      const dealt = { 'Seat 1': 'Faction: Blue, Handicap: 0', 'Seat 2': 'Faction: Red, Handicap: 0', 'Seat 3': 'Faction: Green, Handicap: 2', 'First to take': 'Seat 3' };
      const showsDealt = async (when) => {
        for (const [label, value] of Object.entries(dealt)) {
          const shown = await waitUntil(() => fact(label), (text) => text === value);
          assert(shown === value, `${when}, the setup shows ${label} as ${JSON.stringify(shown)}, not ${JSON.stringify(value)}`);
        }
      };
      await showsDealt('after the deal');
      await shows(page, 'Following · Seat 3');
      await setup.getByLabel('Players').fill('2');
      assert((await seatPicks(3).count()) === 0, 'the form still has seat 3 at a table of 2');
      assert((await setup.getByLabel('First to take').inputValue()) === '1', 'First to take still names seat 3 at a table of 2');
      await setup.getByLabel('Players').fill('3');
      assert((await seatPicks(3).getByLabel('Faction').inputValue()) === 'green', 'seat 3 is not given the faction no seat holds when it comes back');
      await page.getByRole('button', { name: 'New game' }).click();
      await page.getByRole('button', { name: 'Confirm new game?' }).click();
      await showsDealt('after New game');
      await page.getByRole('button', { name: 'Save as test' }).click();
      const saved = await waitUntil(() => page.locator('.dev-bar__notice').textContent(), (text) => text.startsWith('Saved '));
      const recording = JSON.parse(readFileSync(join(fixture, saved.slice('Saved '.length, saved.indexOf(';'))), 'utf8'));
      const recorded = JSON.stringify(recording.seatOptions);
      assert(recorded === JSON.stringify({ 1: { faction: 'blue', handicap: 0 }, 2: { faction: 'red', handicap: 0 }, 3: { faction: 'green', handicap: 2 } }), `the saved test records the seat options ${recorded}`);
      await setup.getByLabel('Players').fill('2');
      await setup.getByRole('button', { name: 'Deal' }).click();
      await shows(page, 'Following · Seat 1');
    });
    await check("desktop: Table setup's form shows a new game's seed while the panel stays open", async () => {
      const setup = page.getByRole('region', { name: 'Table setup' });
      const before = await setup.getByTestId('game-seed').textContent();
      await page.getByRole('button', { name: 'New game' }).click();
      await page.getByRole('button', { name: 'Confirm new game?' }).click();
      const after = await waitUntil(() => setup.getByTestId('game-seed').textContent(), (text) => text !== before);
      const field = await waitUntil(() => setup.getByLabel('Seed').inputValue(), (value) => value === after);
      assert(field === after, `the Seed field holds ${field}, not the new game's ${after}`);
    });
    await check('desktop: a press on the table closes the seat menu', async () => {
      await seatButton(page).click();
      await page.locator('#dev-seat-menu').waitFor();
      await tableOf(page).locator('body').click({ position: { x: 700, y: 200 } });
      await page.locator('#dev-seat-menu').waitFor({ state: 'detached', timeout: 5_000 });
    });
    await check('desktop: New game asks again before it starts the game over', async () => {
      await takeStone(page).click();
      await shows(page, 'Following · Seat 2');
      await page.getByRole('button', { name: 'New game' }).click();
      await page.getByRole('button', { name: 'Confirm new game?' }).click();
      await shows(page, 'Following · Seat 1');
    });
    await check('desktop: Table setup deals a scenario the game declares, and refuses one whose setup throws, naming it, keeping the table', async () => {
      const setup = page.getByRole('region', { name: 'Table setup' });
      await setup.getByLabel('Scenario').selectOption('Last stone');
      await setup.getByRole('button', { name: 'Deal' }).click();
      const dealt = await waitUntil(() => setup.getByTestId('game-scenario').textContent(), (text) => text === 'Last stone');
      assert(dealt === 'Last stone', `the setup shows the scenario ${dealt}`);
      await shows(page, 'Following · Seat 2');
      await setup.getByLabel('Scenario').selectOption('Broken');
      await setup.getByRole('button', { name: 'Deal' }).click();
      const said = 'The scenario "Broken" did not start: no pile';
      const notice = await waitUntil(() => page.locator('.dev-bar__notice').textContent(), (text) => text === said);
      assert(notice === said, `the bar says ${JSON.stringify(notice)}`);
      assert((await setup.getByTestId('game-scenario').textContent()) === 'Last stone', 'the refused scenario replaced the table');
      await setup.getByLabel('Scenario').selectOption('');
      await setup.getByRole('button', { name: 'Deal' }).click();
      await waitUntil(() => setup.getByTestId('game-scenario').textContent(), (text) => text === 'none');
      await shows(page, 'Following · Seat 1');
    });
    await check("desktop: Debug shows the state and the seats' views and moves side by side, and an edit starts the table again from it, refusing one that leaves out a field (#2185)", async () => {
      await page.getByRole('button', { name: 'Debug' }).click();
      const debug = page.getByRole('region', { name: 'Debug' });
      const state = debug.getByRole('tabpanel', { name: 'State' });
      assert((await state.locator('h3').allTextContents()).map((text) => text.trim()).join(' ') === 'stones turn', 'State does not list the fields stones and turn');
      await state.getByRole('button', { name: 'Edit the state' }).click();
      await state.getByLabel(/starts again from/).fill(JSON.stringify({ stones: 4 }));
      await state.getByRole('button', { name: 'Start from this' }).click();
      const refused = 'The edit leaves out turn, which the schema of Pile declares. Give turn a value.';
      const notice = await waitUntil(() => page.locator('.dev-bar__notice').textContent(), (text) => text === refused);
      assert(notice === refused, `the bar says ${JSON.stringify(notice)}`);
      await debug.getByRole('tab', { name: 'Views' }).click();
      await page.getByRole('button', { name: 'Debug' }).click();
      await page.getByRole('button', { name: 'Debug' }).click();
      await debug.getByRole('tab', { name: 'State' }).click();
      const kept = await state.getByLabel(/starts again from/).inputValue();
      assert(kept === JSON.stringify({ stones: 4 }), `another tab and closing the panel lost the edit, which reads ${kept}`);
      await state.getByLabel(/starts again from/).fill(JSON.stringify({ stones: 4, turn: 2 }));
      await state.getByRole('button', { name: 'Start from this' }).click();
      await shows(page, 'Following · Seat 2');
      await state.getByRole('button', { name: 'Close' }).click();
      assert((await state.locator('pre').first().textContent()) === '4', 'State does not show the 4 stones edited in');
      await debug.getByRole('tab', { name: 'Moves' }).click();
      const moves = debug.getByRole('tabpanel', { name: 'Moves' });
      const seat = (n) => moves.getByRole('region', { name: `Seat ${n}` }).textContent();
      assert((await seat(2)).includes('Take a stone (take): open'), `seat 2's moves read ${await seat(2)}`);
      assert(!(await seat(1)).includes('open'), `seat 1's moves read ${await seat(1)}`);
      await takeStone(page).click();
      await shows(page, 'Following · Seat 1');
      await page.getByRole('button', { name: 'Debug' }).click();
    });
    await check('desktop: switching Follow off keeps the tab on its seat and seats the bot in the other, which takes its turns, through a reload, until Follow is on again (#2205)', async () => {
      const notice = () => page.locator('.dev-bar__notice').textContent();
      const botSeat = () => page.getByRole('region', { name: 'Table setup' }).locator('dl > div:has(> dt:text-is("Bot seats")) > dd').textContent();
      await menuSeat(page, /Follow whose turn it is/);
      await shows(page, 'Seat 1');
      const taken = 'A bot plays seat 2, which no tab has open, while a tab plays against the bots. Switch Follow whose turn it is back on to give it back.';
      assert((await waitUntil(notice, (text) => text === taken)) === taken, `the bar says ${JSON.stringify(await notice())}`);
      assert((await waitUntil(botSeat, (text) => text === '2 (medium)')) === '2 (medium)', `Table setup shows the bot seats as ${await botSeat()}`);
      assert(new URL(page.url()).search === '?seat=1&against=bots', `the address is ${page.url()}`);
      await takeStone(page).click();
      const moved = await waitUntil(() => page.getByRole('button', { name: /^Moves \(\d+\)$/ }).textContent(), (text) => text === 'Moves (3)');
      assert(moved === 'Moves (3)', `the bot did not take its turn: the bar reads ${moved}`);
      await page.reload();
      await shows(page, 'Seat 1');
      await page.getByRole('button', { name: 'Table setup' }).click();
      assert((await waitUntil(botSeat, (text) => text === '2 (medium)')) === '2 (medium)', `after a reload, Table setup shows the bot seats as ${await botSeat()}`);
      await menuSeat(page, /Follow whose turn it is/);
      await shows(page, 'Following · Seat 1');
      assert((await waitUntil(botSeat, (text) => text === 'none')) === 'none', `with Follow on again, Table setup shows the bot seats as ${await botSeat()}`);
    });
    await check('desktop: choosing a seat by name seats the bot in the other, which makes the move due there, and choosing the other seat swaps sides in the same game, through a reload; ?seat= links seat none (#2206)', async () => {
      const setup = page.getByRole('region', { name: 'Table setup' });
      const botSeat = () => setup.locator('dl > div:has(> dt:text-is("Bot seats")) > dd').textContent();
      const movesMade = () => page.getByRole('button', { name: /^Moves \(\d+\)$/ }).textContent();
      const botsAre = async (seats, when) => assert((await waitUntil(botSeat, (text) => text === seats)) === seats, `${when}, Table setup shows the bot seats as ${await botSeat()}`);
      await page.getByRole('button', { name: 'New game' }).click();
      await page.getByRole('button', { name: 'Confirm new game?' }).click();
      await shows(page, 'Following · Seat 1');
      await menuSeat(page, /^Seat 2/);
      await shows(page, 'Seat 2');
      await botsAre('1 (medium)', 'with Seat 2 chosen');
      assert((await waitUntil(movesMade, (text) => text === 'Moves (1)')) === 'Moves (1)', `the bot did not make seat 1's move: the bar reads ${await movesMade()}`);
      assert(new URL(page.url()).search === '?seat=2&against=bots', `the address is ${page.url()}`);
      const seed = await setup.getByTestId('game-seed').textContent();
      await takeStone(page).click();
      assert((await waitUntil(movesMade, (text) => text === 'Moves (3)')) === 'Moves (3)', `the bot did not answer: the bar reads ${await movesMade()}`);
      await menuSeat(page, /^Seat 1/);
      await shows(page, 'Seat 1');
      await botsAre('2 (medium)', 'after switching to Seat 1');
      assert((await waitUntil(movesMade, (text) => text === 'Moves (4)')) === 'Moves (4)', `switching sides did not keep the game: the bar reads ${await movesMade()}`);
      assert((await setup.getByTestId('game-seed').textContent()) === seed, 'switching sides dealt a new game');
      await page.reload();
      await shows(page, 'Seat 1');
      await page.getByRole('button', { name: 'Table setup' }).click();
      await botsAre('2 (medium)', 'after a reload');
      await page.goto(`${hostUrl}?seat=1`);
      const other = await browser.newPage({ viewport: DESKTOP });
      await other.goto(`${hostUrl}?seat=2`);
      await shows(other, 'Seat 2', false);
      await shows(page, 'Seat 1');
      await page.getByRole('button', { name: 'Table setup' }).click();
      await botsAre('none', 'with two tabs at ?seat=1 and ?seat=2');
      await takeStone(page).click();
      await shows(other, 'Seat 2');
      await takeStone(other).click();
      await shows(page, 'Seat 1');
      assert((await movesMade()) === 'Moves (6)', `a bot moved between the two tabs: the bar reads ${await movesMade()}`);
      await other.close();
    });
    await page.close();

    const phone = await browser.newPage({ viewport: PHONE, hasTouch: true });
    await phone.goto(hostUrl);
    await check('phone: the controls fold into More dev controls, and the bar fits the screen', async () => {
      await shows(phone, 'Following · Seat 1');
      assert(!(await phone.getByRole('button', { name: 'Save as test' }).isVisible()), 'Save as test shows in the bar on a phone');
      await phone.getByRole('button', { name: 'More dev controls' }).click();
      assert(await phone.getByRole('button', { name: 'Save as test' }).isVisible(), 'More dev controls does not open the controls');
      const wide = await phone.evaluate(() => document.documentElement.scrollWidth);
      assert(wide <= PHONE.width, `the page is ${wide}px wide on a ${PHONE.width}px phone`);
    });
    await check("phone: Table setup's rows of seat options fit the screen", async () => {
      await phone.getByRole('button', { name: 'Table setup' }).click();
      await phone.getByRole('region', { name: 'Table setup' }).getByRole('group', { name: 'Seat 2', exact: true }).waitFor();
      const wide = await phone.evaluate(() => document.documentElement.scrollWidth);
      assert(wide <= PHONE.width, `with Table setup open, the page is ${wide}px wide on a ${PHONE.width}px phone`);
    });
    await phone.close();

    const early = await browser.newPage({ viewport: DESKTOP });
    const errors = [];
    early.on('pageerror', (error) => errors.push(error.message));
    await early.addInitScript(() => {
      if (window !== window.top) return;
      window.addEventListener('message', (event) => {
        if (event.data?.boardsmith !== undefined && event.data.type === 'ready') window.__gameReady = true;
      });
    });
    await early.routeWebSocket(/__boardsmith-stepped/, async (socket) => {
      await early.waitForFunction(() => window.__gameReady === true);
      socket.connectToServer();
    });
    await early.goto(hostUrl);
    await check('a table page ready before the socket opens raises no error, and the table still comes', async () => {
      await shows(early, 'Following · Seat 1');
      assert(errors.length === 0, `the page raised ${errors.join('; ')}`);
    });
    await early.close();
  } finally {
    await browser.close();
  }
  return summarise("for boardsmith dev's bar over a @boardsmith/engine/stepped table");
});
