#!/usr/bin/env node
// A @boardsmith/engine/stepped game's built tutorial.html plays its tutorial in the browser, framed as the platform frames it (#2078), undoing through the table page's Undo (#2072), which shows only with a step to take back (#2096), and offers its lessons to choose, retry and link to, one played against the bot (#2134), whose search runs in a worker so the bar still answers (#2165), whose moves emit events the bar waits on the table page to say it has played back (#2161), and never plays a move from the table page a new run replaced (#2176).
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assert, assertMenuAtEdge, check, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const STEPPED = join(REPO, 'src', 'stepped');

const COUNTING = `import { defineSchema, events, rulesFor, value } from ${JSON.stringify(join(STEPPED, 'index.ts'))};
// Each move emits an event, so the tutorial page waits for the table page to say it played the move back before the bar moves on (#2161).
const rules = rulesFor(defineSchema({ total: value<number>(), turn: value<number>() }), { events: events<{ type: 'added'; amount: number }>() });
const add = rules
  .move({ label: 'Add', who: (state) => state.turn })
  .choose('amount', ({ state }) => [1, 2, 3].filter((amount) => state.total + amount <= 6))
  .apply(({ draft, seat, picks, emit, end }) => {
    draft.total += picks.amount;
    draft.turn = 3 - draft.turn;
    emit({ type: 'added', amount: picks.amount });
    if (draft.total === 6) end({ winners: [seat] });
  });
export const game = rules.game({
  name: 'Counting',
  players: { min: 2, max: 2 },
  setup: () => ({ total: 0, turn: 1 }),
  moves: { add },
  // The bot takes the most it can, so it reaches six whenever three or fewer are left; below three it searches forever, as a hard bot in a large game seems to.
  bot: {
    fill: (view) => view,
    score: (state, seat) => (state.total === 6 ? (state.turn === seat ? 0 : 1) : 0.5),
    candidates: (state) => {
      while (state.total < 3);
      return [{ move: 'add', picks: { amount: Math.min(3, 6 - state.total) } }];
    },
  },
  tutorial: {
    learner: 1,
    lessons: [
      {
        id: 'basics',
        title: 'Adding',
        steps: [
          { move: 'add', picks: { amount: 2 }, text: 'Add two.' },
          { seat: 2, move: 'add', picks: { amount: 1 }, text: 'Your opponent adds one.' },
          { move: 'add', picks: { amount: 3 }, text: 'Add three to reach six.' },
        ],
      },
      {
        id: 'last',
        title: 'The last one',
        setup: () => ({ total: 3, turn: 1 }),
        bot: 'easy',
        goal: { text: 'Reach six yourself.', outcome: (state) => (state.total < 6 ? null : state.turn === 2 ? { passed: 'You reached six.' } : { failed: 'The bot reached six. Add three.' }) },
      },
      { id: 'stuck', title: 'The bot that thinks and never stops', bot: 'easy', goal: { text: 'Add one, and watch the bot think.', outcome: (state) => (state.total < 6 ? null : { passed: 'Six.' }) } },
    ],
  },
});
`;

const tutorialOf = (page) => page.frameLocator('#game');
const tableOf = (page) => tutorialOf(page).frameLocator('iframe');
const barText = (page) => tutorialOf(page).locator('.bs-tutorial-bar__text').textContent();
const showsStep = async (page, text) => {
  const seen = await waitUntil(() => barText(page), (shown) => shown === text);
  assert(seen === text, `the tutorial bar says "${seen}", not "${text}"`);
};
const field = async (page, name) => {
  const values = await tableOf(page).locator('dt', { hasText: name }).locator('xpath=following-sibling::dd[1]').allTextContents();
  return values[0];
};
// Choosing a lesson or pressing Retry reloads the table page, so the wait for that reload is armed before the act, and no read lands inside it.
const reloadingTable = async (page, act) => {
  const tutorial = await (await page.locator('#game').elementHandle()).contentFrame();
  await Promise.all([page.waitForEvent('framenavigated', { predicate: (frame) => frame.parentFrame() === tutorial }), act()]);
};
const fieldIs = async (page, name, expected) => {
  const seen = await waitUntil(() => field(page, name), (value) => value === expected);
  assert(seen === expected, `the table shows ${name} as ${seen}, not ${expected}`);
};
const panel = (page) => tableOf(page).locator('#bs-actionbar');
const press = (page, label) => panel(page).getByRole('button', { name: label, exact: true }).click();
const refusal = async (page, expected) => {
  const said = await waitUntil(() => panel(page).getByRole('alert').textContent().catch(() => null), (text) => text === expected);
  assert(said === expected, `the panel says "${said}", not "${expected}"`);
};
const offersNoUndo = async (page) => {
  const undos = await waitUntil(() => panel(page).getByRole('button', { name: 'Undo', exact: true }).count(), (count) => count === 0);
  assert(undos === 0, 'the action panel offers Undo with no step to take back');
};

async function open(browser, hostUrl, name, viewport = { width: 1440, height: 900 }, search = '') {
  const page = await browser.newPage({ viewport });
  await page.goto(new URL(`${name}/tutorial.html${search}`, hostUrl).href);
  await panel(page).getByRole('button').first().waitFor({ timeout: 30_000 });
  return page;
}

const GAMES = { checkers: `export { checkers as game } from ${JSON.stringify(join(STEPPED, 'examples', 'checkers.ts'))};\n`, counting: COUNTING };

await runBrowserRegression({ script: 'stepped-tutorial-browser.mjs', builtStepped: GAMES, engines: ['chromium', 'webkit'] }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    const checkers = await open(browser, hostUrl, 'checkers');
    await check('checkers: the page tells its host it is ready, and keeps the bar clear of the safe area it sends', async () => {
      const told = await checkers.evaluate(() => window.told.map(({ type }) => type));
      assert(told[0] === 'ready', `the host heard ${JSON.stringify(told)}, not ready first`);
      const top = await waitUntil(() => tutorialOf(checkers).locator('.bs-tutorial-bar').evaluate((bar) => parseFloat(getComputedStyle(bar).paddingTop)), (padding) => padding >= 30);
      assert(top >= 30, `the bar's top padding is ${top}px, inside the host's 30px safe area`);
    });
    await check('checkers: the bar sits on top and the table page fills the rest of the screen', async () => {
      const layout = await tutorialOf(checkers).locator('body').evaluate((body) => {
        const bar = body.querySelector('.bs-tutorial-bar').getBoundingClientRect();
        const frame = body.querySelector('iframe').getBoundingClientRect();
        return { barTop: bar.top, barHeight: bar.height, frameTop: frame.top, frameBottom: frame.bottom, screen: window.innerHeight };
      });
      assert(layout.barTop === 0 && layout.barHeight < 120, `the bar is ${layout.barHeight}px tall at ${layout.barTop}px, not a strip at the top`);
      assert(Math.abs(layout.frameTop - layout.barHeight) < 1 && Math.abs(layout.frameBottom - layout.screen) < 1, `the table page spans ${layout.frameTop}-${layout.frameBottom}px, not the ${layout.barHeight}-${layout.screen}px below the bar`);
    });
    await check('checkers: the learner makes the capture, undoes it, and makes it again', async () => {
      await showsStep(checkers, 'A capture is available, and in checkers you must take it. Move your piece: jump c5 to d4, then c3 to b2. A multi-jump is one move.');
      await offersNoUndo(checkers);
      await press(checkers, 'Move');
      await press(checkers, 'learner');
      await press(checkers, 'd4 → b2');
      await showsStep(checkers, 'The capture chain is complete. End your turn.');
      await press(checkers, 'Undo');
      await showsStep(checkers, 'A capture is available, and in checkers you must take it. Move your piece: jump c5 to d4, then c3 to b2. A multi-jump is one move.');
      await press(checkers, 'Move');
      await press(checkers, 'learner');
      await press(checkers, 'd4 → b2');
      await showsStep(checkers, 'The capture chain is complete. End your turn.');
    });
    await check('checkers: ending the turn passes its one lesson, offers no more moves, and tells the host lessons_passed', async () => {
      await press(checkers, 'End Turn');
      await showsStep(checkers, 'Lesson complete.');
      const told = await waitUntil(() => checkers.evaluate(() => window.told.map(({ type }) => type)), (seen) => seen.includes('lessons_passed'));
      assert(told.filter((type) => type === 'lessons_passed').length === 1, `the host heard ${JSON.stringify(told)}, not one lessons_passed`);
      const moves = await waitUntil(() => panel(checkers).getByRole('button').count(), (count) => count === 0);
      assert(moves === 0, `the action panel still offers ${moves} buttons, moves or Undo, once the tutorial is complete`);
    });

    const phone = await open(browser, hostUrl, 'checkers', { width: 375, height: 812 });
    await check("checkers on a phone: the game's state wraps inside the board area rather than running off it", async () => {
      const fit = await tableOf(phone).locator('[data-testid="bs-board"]').evaluate((region) => ({ state: region.querySelector('dl[aria-label="Game state"]').getBoundingClientRect().right, area: region.getBoundingClientRect().right, wide: region.scrollWidth, room: region.clientWidth }));
      assert(fit.state <= fit.area + 0.5 && fit.wide <= fit.room, `the state runs to ${fit.state}px in a board area ending at ${fit.area}px, ${fit.wide}px of content in ${fit.room}px`);
    });
    await check('checkers on a phone: the menu button sits at the strip\'s right edge, with no corner kept for a host control the tutorial draws above', async () => {
      await assertMenuAtEdge(tableOf(phone));
    });
    await phone.close();

    const counting = await open(browser, hostUrl, 'counting');
    await check('counting: a move the step does not ask for is refused with the step’s text, and nothing changes', async () => {
      await showsStep(counting, 'Add two.');
      await press(counting, 'Add');
      await press(counting, '3');
      await refusal(counting, 'Add two.');
      await fieldIs(counting, 'total', '0');
      await showsStep(counting, 'Add two.');
    });
    await check('counting: the right move is made, and the opponent’s scripted reply after it', async () => {
      await press(counting, 'Add');
      await press(counting, '2');
      await showsStep(counting, 'Add three to reach six.');
      await fieldIs(counting, 'total', '3');
      await fieldIs(counting, 'turn', '1');
    });
    await check('counting: undo takes back the move and the reply, back to the earlier instruction', async () => {
      await press(counting, 'Undo');
      await showsStep(counting, 'Add two.');
      await fieldIs(counting, 'total', '0');
      await offersNoUndo(counting);
    });
    await check('counting: choosing the other lesson starts it from its own position and names it in the address', async () => {
      await reloadingTable(counting, () => tutorialOf(counting).getByRole('combobox', { name: 'Lesson' }).selectOption('last'));
      await showsStep(counting, 'Reach six yourself.');
      await fieldIs(counting, 'total', '3');
      const address = await tutorialOf(counting).locator('body').evaluate(() => location.search);
      assert(address === '?lesson=last', `the tutorial page's address ends ${address}, not ?lesson=last`);
    });
    await check('counting: the bot answers a move that misses the goal, and Retry starts the lesson again', async () => {
      await press(counting, 'Add');
      await press(counting, '1');
      await showsStep(counting, 'The bot reached six. Add three.');
      await fieldIs(counting, 'total', '6');
      await reloadingTable(counting, () => tutorialOf(counting).getByRole('button', { name: 'Retry' }).click());
      await showsStep(counting, 'Reach six yourself.');
      await fieldIs(counting, 'total', '3');
      await press(counting, 'Add');
      await press(counting, '3');
      await showsStep(counting, 'You reached six.');
    });
    await check('counting: a move the replaced table page sends while the fresh one loads is never played in the new run (#2176)', async () => {
      const tutorial = await (await counting.locator('#game').elementHandle()).contentFrame();
      // Made in the table page, so what it sends comes from that page.
      await tableOf(counting).locator('body').evaluate(() => {
        window.sendToTutorial = (data) => parent.postMessage(data, '*');
      });
      await tutorial.evaluate(() => {
        const send = document.querySelector('iframe').contentWindow.sendToTutorial;
        window.fromReplacedTable = (data) => {
          try {
            send(data);
          } catch {
            // A table page that has been discarded cannot post at all.
          }
        };
      });
      let release;
      const held = new Promise((resolve) => {
        release = resolve;
      });
      await counting.route('**/counting/index.html', async (route) => {
        await held;
        await route.continue();
      }, { times: 1 });
      await tutorialOf(counting).getByRole('button', { name: 'Retry' }).click();
      await showsStep(counting, 'Reach six yourself.');
      await tutorial.evaluate(() => {
        window.fromReplacedTable({ boardsmith: 1, type: 'ready' });
        window.fromReplacedTable({ boardsmith: 1, type: 'request', requestId: 'stale', op: 'play', payload: { move: 'add', picks: { amount: 1 }, step: 0 } });
      });
      release();
      await fieldIs(counting, 'total', '3');
      await press(counting, 'Add');
      await press(counting, '3');
      await showsStep(counting, 'You reached six.');
    });
    await check('counting: while the bot searches, the bar says so and still takes Retry and the lesson list', async () => {
      await reloadingTable(counting, () => tutorialOf(counting).getByRole('combobox', { name: 'Lesson' }).selectOption('stuck'));
      await showsStep(counting, 'Add one, and watch the bot think.');
      await press(counting, 'Add');
      await press(counting, '1');
      await showsStep(counting, 'The bot is thinking…');
      await reloadingTable(counting, () => tutorialOf(counting).getByRole('button', { name: 'Retry' }).click());
      await showsStep(counting, 'Add one, and watch the bot think.');
      await fieldIs(counting, 'total', '0');
      await press(counting, 'Add');
      await press(counting, '1');
      await showsStep(counting, 'The bot is thinking…');
      await reloadingTable(counting, () => tutorialOf(counting).getByRole('combobox', { name: 'Lesson' }).selectOption('basics'));
      await showsStep(counting, 'Add two.');
    });
    const linked = await open(browser, hostUrl, 'counting', { width: 320, height: 640 }, '?lesson=last');
    await check('counting on a narrow phone: a link to a lesson starts it, and a long lesson title keeps the page and Retry on the screen', async () => {
      await showsStep(linked, 'Reach six yourself.');
      await fieldIs(linked, 'total', '3');
      const page = await tutorialOf(linked).locator('body').evaluate((body) => ({
        wide: document.documentElement.scrollWidth,
        retryRight: [...body.querySelectorAll('button')].find((button) => button.textContent === 'Retry').getBoundingClientRect().right,
        screen: window.innerWidth,
      }));
      assert(page.wide <= page.screen, `the tutorial page is ${page.wide}px wide on a ${page.screen}px screen`);
      assert(page.retryRight <= page.screen, `Retry ends at ${page.retryRight}px, past the ${page.screen}px screen`);
    });
    await linked.close();
    const unknown = 'aLessonIdThatNoLessonInThisTutorialHasAtAll';
    const misLinked = await open(browser, hostUrl, 'counting', { width: 320, height: 640 }, `?lesson=${unknown}`);
    await check('counting on a narrow phone: a link to no lesson says so, and its long name wraps on the screen', async () => {
      await showsStep(misLinked, 'Add two.');
      const said = await tutorialOf(misLinked).locator('.bs-tutorial-bar__notice').textContent();
      assert(said.includes(unknown), `the bar says "${said}", not that there is no lesson ${unknown}`);
      const page = await tutorialOf(misLinked).locator('body').evaluate(() => ({ wide: document.documentElement.scrollWidth, screen: window.innerWidth }));
      assert(page.wide <= page.screen, `the tutorial page is ${page.wide}px wide on a ${page.screen}px screen`);
    });
    await misLinked.close();
  } finally {
    await browser.close();
  }
  return summarise('for a @boardsmith/engine/stepped tutorial.html');
});
