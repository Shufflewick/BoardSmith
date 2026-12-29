#!/usr/bin/env node
// A @boardsmith/engine/stepped game's built solo.html plays one player's game against a bot in the browser (#2230), framed from another origin under the platform's policies: a run is played, left, resumed and finished, and its move list, an undo in it, replays to the same ending both in the page and in the rules.js the platform runs.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { assert, check, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

const STEPPED = join(fileURLToPath(new URL('..', import.meta.url)), 'src', 'stepped');

const RACE = `import { defineSchema, events, rulesFor, value } from ${JSON.stringify(join(STEPPED, 'index.ts'))};
const rules = rulesFor(defineSchema({ total: value<number>(), turn: value<number>(), left: value<number>(), tallied: value<number>() }), { events: events<{ type: 'added'; amount: number }>() });
const mine = (state: { turn: number }) => state.turn;
const add = rules
  .move({ label: 'Add', who: mine, when: ({ state }) => state.left > 0 || 'End your turn.' })
  .choose('amount', () => [1, 2])
  .apply(({ draft, seat, picks, emit, log }) => {
    draft.total += picks.amount;
    draft.left -= 1;
    emit({ type: 'added', amount: picks.amount });
    log(\`Seat \${seat} adds \${picks.amount}.\`);
  });
// Its die is drawn from the run's seed.
const roll = rules.move({ label: 'Roll', who: mine, when: ({ state }) => state.left > 0 || 'End your turn.' }).apply(({ draft, seat, random, log }) => {
  const die = random.nextInt(6) + 1;
  draft.total += die;
  draft.left -= 1;
  log(\`Seat \${seat} rolls \${die}.\`);
});
const endTurn = rules.move({ label: 'End turn', who: mine, when: ({ state }) => state.left === 0 || 'Add or roll first.' }).apply(({ draft, seat, end }) => {
  if (draft.total >= 25) return end({ winners: [seat], scores: { 1: draft.total, 2: draft.tallied } });
  draft.turn = 3 - seat;
  draft.left = 1;
});
// Work the host runs after each of the bot's turns: a replay that left it out would come to another score.
const tally = rules.work({
  label: 'the tally',
  input: (state) => (state.turn === 1 && state.left === 1 && state.total > 0 && state.tallied !== state.total ? { total: state.total } : null),
  advance: (input) => ({ result: input.total }),
  apply: ({ draft, result }) => {
    draft.tallied = result;
    draft.total += 1;
    draft.tallied += 1;
  },
});
export const game = rules.game({
  name: 'Race',
  players: { min: 2, max: 2 },
  setup: () => ({ total: 0, turn: 1, left: 1, tallied: 0 }),
  moves: { add, roll, endTurn },
  work: { tally },
  bot: { fill: (view) => view, score: () => 0.5, levels: { medium: { iterations: 8, depth: 2 } } },
});
`;

const GAMES = { checkers: `export { checkers as game } from ${JSON.stringify(join(STEPPED, 'examples', 'checkers.ts'))};\n`, race: RACE };

const soloOf = (page) => page.frameLocator('#game');
const panel = (page) => soloOf(page).locator('#bs-actionbar');
const button = (page, label) => panel(page).getByRole('button', { name: label, exact: true });
const press = (page, label) => button(page, label).click();
const field = async (page, name) => (await soloOf(page).locator('dt', { hasText: name }).locator('xpath=following-sibling::dd[1]').allTextContents())[0];
const told = (page, type) => page.evaluate((wanted) => window.told.filter((message) => message.type === wanted), type);
const lastTold = async (page, type) => (await told(page, type)).at(-1);
const runOf = ({ seed, moves }) => ({ seed, moves });
const same = (seen, expected, what) => assert(isDeepStrictEqual(seen, expected), `${what} is ${JSON.stringify(seen)}, not ${JSON.stringify(expected)}`);
// The player's turn begins once Roll can be pressed: after their own move it stays greyed until the bot has replied.
const mayRoll = async (page) => (await button(page, 'Roll').getAttribute('aria-disabled', { timeout: 100 }).catch(() => 'true')) !== 'true' && (await button(page, 'Roll').count()) === 1;
const myTurn = async (page) => assert(await waitUntil(() => mayRoll(page), Boolean), `the player's turn never came: ${await soloOf(page).locator('body').innerText()}`);

// Opens the host page on a solo run; what the browser refused or threw is kept in \`page.problems\`.
async function open(browser, hostUrl, name, start, { viewport = { width: 1440, height: 900 }, blockStorage = false } = {}) {
  const page = await browser.newPage({ viewport });
  page.problems = [];
  page.on('pageerror', (error) => page.problems.push(error.message));
  page.on('console', (line) => line.type() === 'error' && page.problems.push(line.text()));
  if (blockStorage) {
    await page.addInitScript(() => {
      for (const store of ['localStorage', 'sessionStorage', 'indexedDB']) {
        Object.defineProperty(window, store, {
          get() {
            throw new DOMException('Access is denied for this document.', 'SecurityError');
          },
        });
      }
    });
  }
  await page.goto(new URL(`${name}/solo.html#${encodeURIComponent(JSON.stringify([{ type: 'solo_start', ...start }]))}`, hostUrl).href);
  return page;
}

async function playOut(page) {
  while ((await told(page, 'solo_over')).length === 0) {
    await myTurn(page);
    await press(page, 'Roll');
    await press(page, 'End turn');
    await waitUntil(async () => (await lastTold(page, 'solo_over')) !== undefined || (await mayRoll(page)), Boolean);
  }
  return lastTold(page, 'solo_over');
}

// The change a wire answer makes to the state its host keeps.
function applied(state, changes) {
  const next = structuredClone(state);
  for (const { op, path, value } of changes) {
    const parent = path.slice(0, -1).reduce((at, key) => at[key], next);
    if (op === 'delete') delete parent[path.at(-1)];
    else parent[path.at(-1)] = value;
  }
  return next;
}

// Replays a run as the platform would check one, through the wire of the built rules.js.
function replayed(rulesFile, { seed, moves }) {
  const wire = createRequire(import.meta.url)(rulesFile);
  let at = { rows: [], ...wire.setup({ seed, seats: 2, options: {}, seatOptions: {}, carried: null }) };
  const take = (change, what) => {
    assert(change.ok, `rules.js refuses ${what}: ${change.reason}`);
    at = { ...change, state: applied(at.state, change.changes) };
  };
  const work = () => {
    while (at.work !== null) {
      const { name, input } = at.work;
      let unit = wire.advance({ work: name, input });
      while (!('result' in unit)) unit = wire.advance({ work: name, input, progress: unit.progress });
      take(wire.finish(at.state, at.rows, { work: name, input, result: unit.result }), `the work ${name}`);
    }
  };
  for (const [index, made] of moves.entries()) {
    work();
    const step = at.state.steps[made.seat];
    take(made.undo ? wire.undo(at.state, at.rows, { seat: made.seat, step }) : wire.play(at.state, at.rows, { ...made, step }), `move ${index + 1}`);
  }
  return at.ending;
}

await runBrowserRegression({ script: 'stepped-solo-browser.mjs', builtStepped: GAMES, engines: ['chromium', 'webkit'] }, async ({ launch, hostUrl, fixture }) => {
  const browser = await launch();
  try {
    const first = await open(browser, hostUrl, 'race', { seed: 'browser' });
    await check('a run starts from the seed its host gives, on another origin, with the player in seat 1 and a bot in seat 2', async () => {
      await myTurn(first);
      const origins = await first.evaluate(() => [location.origin, new URL(document.getElementById('game').src).origin]);
      assert(origins[0] !== origins[1], `the host and the game are both at ${origins[0]}`);
      const players = await soloOf(first).locator('body').innerText();
      assert(players.includes('Seat 2 (bot)'), `the page names no bot: ${players}`);
    });
    await check('an undo and the bot’s reply are in the run the host keeps after each move', async () => {
      await press(first, 'Add');
      await press(first, '2');
      await press(first, 'Undo');
      await press(first, 'Add');
      await press(first, '1');
      await press(first, 'End turn');
      await myTurn(first);
      const { seed, moves } = await lastTold(first, 'solo_progress');
      assert(seed === 'browser', `the host was told the seed ${seed}`);
      same(moves.slice(0, 4), [{ seat: 1, move: 'add', picks: { amount: 2 } }, { seat: 1, undo: true }, { seat: 1, move: 'add', picks: { amount: 1 } }, { seat: 1, move: 'endTurn', picks: {} }], 'the start of the kept run');
      same(moves.slice(4).map(({ seat }) => seat), [2, 2], 'the seats of the reply');
    });
    const kept = runOf(await lastTold(first, 'solo_progress'));
    const left = await Promise.all(['total', 'turn', 'tallied'].map((name) => field(first, name)));
    same(first.problems, [], 'what the browser refused on the page left');
    await first.close();

    const second = await open(browser, hostUrl, 'race', kept);
    await check('a run left is resumed where it stood, by a page that kept nothing', async () => {
      await myTurn(second);
      same(await Promise.all(['total', 'turn', 'tallied'].map((name) => field(second, name))), left, 'the resumed position');
      same(await told(second, 'solo_progress'), [], 'what the host was told of a run nothing was added to');
    });
    const over = await playOut(second);
    await check('the end gives the ending, the score, the seed and every move from before the run was left', async () => {
      assert(over.seed === 'browser' && Number.isFinite(over.ending.scores[1]), `the host was told ${JSON.stringify({ seed: over.seed, ending: over.ending })}`);
      same(over.moves.slice(0, kept.moves.length), kept.moves, 'the start of the finished run');
      const shown = await waitUntil(() => told(second, 'game_over_shown'), (seen) => seen.length === 1);
      assert(shown.length === 1, 'the page never told its host that it shows the result');
      same(second.problems, [], 'what the browser refused');
    });
    await second.close();

    await check('the finished run’s move list replays to the same ending in the page', async () => {
      const again = await open(browser, hostUrl, 'race', runOf(over));
      const replay = await waitUntil(() => lastTold(again, 'solo_over'), Boolean);
      same(replay, over, 'the replayed result');
      await again.close();
    });
    await check('the finished run’s move list replays to the same ending in the rules.js the platform runs', async () => {
      same(replayed(join(fixture, 'race', 'dist', 'rules.js'), over), over.ending, 'the ending rules.js comes to');
    });
    await check('a run plays with every kind of browser storage blocked', async () => {
      const page = await open(browser, hostUrl, 'race', {}, { blockStorage: true });
      const actions = soloOf(page).getByRole('button', { name: 'Actions', exact: true });
      await soloOf(page).locator('dl[aria-label="Game state"]').waitFor();
      if ((await button(page, 'Roll').count()) === 0) await actions.click();
      await press(page, 'Roll');
      const { seed, moves } = await waitUntil(() => lastTold(page, 'solo_progress'), Boolean);
      assert(seed.trim() !== '', 'a run given no seed made none');
      same(moves, [{ seat: 1, move: 'roll', picks: {} }], 'the kept run');
      await page.close();
    });
    await check('a run that no longer plays says why, and the host may start another', async () => {
      const page = await open(browser, hostUrl, 'race', { seed: 'old', moves: [{ seat: 1, move: 'leap', picks: {} }] });
      const { reason } = await waitUntil(() => lastTold(page, 'solo_failed'), Boolean);
      assert(reason.startsWith('This run cannot be resumed: move 1 of it no longer plays in Race.'), `the host was told "${reason}"`);
      await page.evaluate(() => {
        const frame = document.getElementById('game');
        frame.contentWindow.postMessage({ boardsmith: 1, type: 'solo_start', seed: 'new' }, new URL(frame.src).origin);
      });
      await myTurn(page);
      await page.close();
    });
    for (const [width, height] of [[1440, 900], [390, 844]]) {
      await check(`checkers at ${width}px: the whole page fits, below the safe area its host gives`, async () => {
        const page = await open(browser, hostUrl, 'checkers', { seed: 'fit' }, { viewport: { width, height } });
        await soloOf(page).locator('dl[aria-label="Game state"]').waitFor();
        const fit = await soloOf(page).locator('body').evaluate((body) => ({ wide: document.documentElement.scrollWidth, screen: innerWidth, top: Math.min(...[...body.querySelectorAll('button')].filter((one) => one.offsetParent !== null).map((one) => one.getBoundingClientRect().top)) }));
        assert(fit.wide <= fit.screen, `the page is ${fit.wide}px wide on a ${fit.screen}px screen`);
        assert(fit.top >= 30, `a button sits ${fit.top}px down, inside the 30px safe area`);
        await page.close();
      });
    }
  } finally {
    await browser.close();
  }
  return summarise('for a @boardsmith/engine/stepped solo.html');
});
