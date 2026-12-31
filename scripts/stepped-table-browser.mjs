#!/usr/bin/env node
// A @boardsmith/engine/stepped table page under `boardsmith dev` is drawn in BoardSmith's one shell (#2082): the host's players, an Action Panel that takes no room while closed, and new log lines counted on the phone's menu button.
import { assert, assertLongNameWhole, assertMenuAtEdge, check, runBrowserRegression, setPhoneMenu, summarise, waitUntil } from './browser-harness.mjs';

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

// A board that makes the scaffold's one move whole, and says so in what it gives defineUi; its track sizes itself to the board area, as a fluid board does.
const BOARD = `<script setup lang="ts">
import { computed } from 'vue';
import { useSeat } from '@boardsmith/engine/stepped/ui';
import type { game } from '../rules/index.js';
import preferences from './preferences.js';

const flicker = preferences.use('flicker');
const seat = useSeat<typeof game>();
const stones = computed(() => seat.view?.data.stones ?? 0);
const mine = computed(() => seat.moves.some((offer) => offer.move === 'take' && offer.available));
</script>

<template>
  <div class="stones">
    <div class="track" data-testid="track"></div>
    <p data-testid="flicker">{{ flicker ? 'on' : 'off' }}</p>
    <p>{{ stones }} stones left</p>
    <p data-testid="deadline">{{ seat.deadline }}</p>
    <button v-for="count in [1, 2, 3]" :key="count" type="button" :disabled="!mine || count > stones" @click="seat.start('take').then(() => seat.pick(count))">Take {{ count }}</button>
  </div>
</template>

<style scoped>
.stones { width: 100%; }
.track { width: 100%; height: 0.5rem; background: var(--bsg-accent); }
</style>
`;
// The scaffold's game, but the seat whose turn it is not is offered its move as unavailable, so the panel has a disabled move to draw. Its time limit's idle move is offered to no seat, so the panel lists only Take stones.
const RULES = `import { defineSchema, nextSeat, rulesFor, value } from '@boardsmith/engine/stepped';

const schema = defineSchema({ stones: value<number>(), turn: value<number>() });
const rules = rulesFor(schema);

const take = rules
  .move({ label: 'Take stones', who: () => [1, 2], when: ({ state, seat }) => seat === state.turn || 'It is not your turn.' })
  .number('count', ({ state }) => ({ min: 1, max: Math.min(3, state.stones) }), 'How many stones to take')
  .apply(({ draft, picks, seat, log, end }) => {
    draft.stones -= picks.count;
    log(\`Seat \${seat} took \${picks.count}.\`);
    if (draft.stones === 0) end({ winners: [seat] });
    else draft.turn = nextSeat(seat, 2);
  });

const pass = rules.move({ label: 'Pass', who: () => [] }).apply(() => {});

export const game = rules.game({ name: 'Stones', players: { min: 2, max: 2 }, setup: () => ({ stones: 15, turn: 1 }), timer: () => ({ window: 1, seconds: 600, idle: 'pass' }), moves: { take, pass } });
`;
const STATS = `<template><span>Some stats</span></template>
`;
// Seat 1's details are a block as wide as the card gives them; seat 2 has none to draw.
const DETAILS = `<script setup lang="ts">
defineProps<{ seat: number }>();
</script>

<template>
  <div v-if="seat === 1" data-testid="details" style="height: 40px; background: var(--bsg-accent)"></div>
</template>
`;
const PREFERENCES = `import { definePlayerPreferences } from '@boardsmith/engine/ui';

export default definePlayerPreferences('stones', { flicker: { label: 'Stones flicker', default: true } });
`;
const UI = `import { defineUi } from '@boardsmith/engine/ui';
import type { game } from '../rules/index.js';
import Board from './Board.vue';
import Details from './Details.vue';
import preferences from './preferences.js';
import Stats from './Stats.vue';

export default defineUi<typeof game>({ board: Board, handles: ['take'], stats: Stats, details: Details, preferences });
`;

const CONFIG = JSON.stringify({ name: 'stepped-fixture', backend: 'table', firstTurnTip: 'Leave your opponent four stones, and whatever they take, you can take the last one.' });

const tableOf = (page) => page.frameLocator('iframe');
const shell = (page) => tableOf(page).locator('.game-shell__game');

async function open(browser, hostUrl, seat, viewport, touch = false, colorScheme = 'light') {
  const page = await browser.newPage({ viewport, hasTouch: touch, colorScheme });
  await page.goto(new URL(`?seat=${seat}`, hostUrl).href);
  await tableOf(page).getByText('stones left').waitFor({ timeout: 60_000 });
  return page;
}

// Where the open panel sits against the board area and the sidebar, and what room the board keeps under its content.
const layout = (page) => shell(page).evaluate((root) => {
  const box = (selector) => root.querySelector(selector)?.getBoundingClientRect() ?? null;
  const region = root.querySelector('[data-testid="bs-board"]');
  return {
    panel: box('#bs-actionbar'),
    viewport: box('.board-viewport'),
    sidebar: box('.sidebar'),
    boardPadding: parseFloat(getComputedStyle(region).paddingBottom),
    close: root.querySelector('[data-testid="bs-actionbar-close"]') !== null,
    track: box('[data-testid="track"]').width,
    room: region.clientWidth - parseFloat(getComputedStyle(region).paddingLeft) - parseFloat(getComputedStyle(region).paddingRight),
    wide: root.ownerDocument.documentElement.scrollWidth,
  };
});
// How a control draws next to how the theme says an enabled and a disabled control draw where it sits.
const look = (control) => control.evaluate((button) => {
  const drawn = (element) => {
    const style = getComputedStyle(element);
    return { font: style.fontFamily, ink: style.color, surface: style.backgroundColor, line: style.borderTopColor, lineStyle: style.borderTopStyle, radius: style.borderTopLeftRadius };
  };
  const probe = (css) => {
    const element = button.ownerDocument.createElement('span');
    element.style.cssText = `border: 1px solid; ${css}`;
    button.parentElement.append(element);
    const seen = drawn(element);
    element.remove();
    return seen;
  };
  return {
    drawn: drawn(button),
    enabled: probe('font-family: var(--bsg-font); color: var(--bsg-ink); background: var(--bsg-surface); border-color: var(--bsg-line); border-radius: var(--bsg-r-sm)'),
    disabled: probe('color: var(--bsg-disabled-ink); background: var(--bsg-disabled-surface)'),
  };
});
async function assertThemed(control, name) {
  const { drawn, enabled } = await look(control);
  assert(JSON.stringify(drawn) === JSON.stringify(enabled), `${name} draws as ${JSON.stringify(drawn)}, not the theme's ${JSON.stringify(enabled)}`);
}
// Makes the players area taller than its space with nothing focusable, Tabs until it has focus, and scrolls it with the keyboard (#2152).
async function assertSideScrollByKeyboard(page, from) {
  const area = tableOf(page).locator('.side-scroll');
  await shell(page).evaluate((root) => {
    const tall = root.ownerDocument.createElement('p');
    tall.dataset.tall = '';
    tall.style.height = '3000px';
    root.querySelector('.side-scroll').append(tall);
  });
  try {
    await from.focus();
    const onArea = () => area.evaluate((element) => element === document.activeElement);
    for (let presses = 0; presses < 20 && !(await onArea()); presses++) await page.keyboard.press('Tab');
    assert(await onArea(), `Tab never reaches the players area; focus is on ${await tableOf(page).locator('body').evaluate(() => document.activeElement?.outerHTML.slice(0, 80))}`);
    await page.keyboard.press('PageDown');
    const scrolled = await waitUntil(() => area.evaluate((element) => element.scrollTop), (top) => top > 0);
    assert(scrolled > 0, 'PageDown on the focused players area does not scroll it');
    const named = await tableOf(page).getByRole('group', { name: 'Players and log' }).count();
    assert(named === 1, `the players area is not a group named "Players and log" (${named} found)`);
  } finally {
    await shell(page).evaluate((root) => root.querySelector('[data-tall]').remove());
  }
}
// Each open card's details against the card's inner box, and the room left under its token, name and stats.
async function assertDetailsSpanCard(page) {
  await tableOf(page).getByTestId('details').waitFor();
  const seen = await tableOf(page).locator('.side-scroll .player-card').evaluateAll((all) => all.map((card) => {
    const style = getComputedStyle(card);
    const box = card.getBoundingClientRect();
    const inner = { left: box.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft), right: box.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight), bottom: box.bottom - parseFloat(style.borderBottomWidth) - parseFloat(style.paddingBottom) };
    // Where each part's own box ends, whatever a waited seat's enlarged token draws past it.
    const above = Math.max(...['.seat-token', '.player-info'].map((selector) => {
      const part = card.querySelector(selector);
      const drawn = part.getBoundingClientRect();
      return (drawn.top + drawn.bottom + part.offsetHeight) / 2;
    }));
    return { inner, above, details: card.querySelector('[data-testid="details"]')?.getBoundingClientRect() ?? null };
  }));
  const [drawn, empty] = seen;
  assert(seen.length === 2 && drawn.details !== null && empty.details === null, `the cards' details are ${JSON.stringify(seen.map((card) => card.details))}, not seat 1's alone`);
  assert(Math.abs(drawn.details.left - drawn.inner.left) < 1 && Math.abs(drawn.details.right - drawn.inner.right) < 1, `the details run from ${drawn.details.left}px to ${drawn.details.right}px, not the card's ${drawn.inner.left}px to ${drawn.inner.right}px`);
  assert(drawn.details.top >= drawn.above, `the details start at ${drawn.details.top}px, above the end of the token, name and stats at ${drawn.above}px`);
  assert(Math.abs(empty.inner.bottom - empty.above) < 1, `a card with no details keeps ${empty.inner.bottom - empty.above}px for them`);
}
// Which seats a list of players marks as waited on, in seat order.
const waitMarks = (page, selector) => tableOf(page).locator(selector).evaluateAll((all) => all.map((seat) => ({ waited: seat.classList.contains('is-waited'), ring: seat.querySelector('.tok .ring') !== null })));
// Every token in a list of players as it is drawn, its opacity included: its letter and its shape need WCAG's contrast, and so does a waited seat's ring at the faintest point of its pulse (#2252).
async function assertTokensRead(page, selector) {
  const seen = await tableOf(page).locator(selector).evaluateAll((all) => {
    const context = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
    const over = (color, under, alpha = 1) => {
      context.globalAlpha = 1;
      context.fillStyle = `rgb(${under.join(' ')})`;
      context.fillRect(0, 0, 1, 1);
      context.globalAlpha = alpha;
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    };
    const ancestors = (node) => (node ? [node, ...ancestors(node.parentElement)] : []);
    const opacity = (node) => ancestors(node).reduce((product, at) => product * Number(getComputedStyle(at).opacity), 1);
    const luminance = (rgb) => rgb.map((c) => c / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
    const contrast = (a, b) => {
      const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
      return (light + 0.05) / (dark + 0.05);
    };
    return all.map((seat) => {
      const token = seat.querySelector('.seat-token');
      const behind = ancestors(token).reverse().reduce((under, node) => over(getComputedStyle(node).backgroundColor, under), [255, 255, 255]);
      const shape = token.querySelector('.shape path');
      const { fill, stroke } = getComputedStyle(shape);
      const drawn = (color) => over(color, behind, opacity(shape));
      const ring = token.querySelector('.ring');
      if (ring && ring.getAnimations().length !== 1) throw new Error(`seat ${seat.dataset.seat}'s ring has ${ring.getAnimations().length} animations, not its one pulse`);
      const faintest = ring && ring.getAnimations().map((throb) => {
        const { delay, duration } = throb.effect.getTiming();
        throb.pause();
        const strengths = [0, 0.25, 0.5, 0.75].map((part) => {
          throb.currentTime = delay + part * duration;
          return opacity(ring);
        });
        throb.play();
        return Math.min(...strengths);
      })[0];
      // How far the ring's stroke reaches past the token, against where a game's stats start under it.
      const box = token.getBoundingClientRect();
      const under = [...token.parentElement.children].filter((part) => !part.matches('.bs-sr-only')).map((part) => part.getBoundingClientRect().top).filter((top) => top > box.top + box.height / 2);
      const reach = ring && box.bottom + (parseFloat(getComputedStyle(ring.querySelector('path')).strokeWidth) / 2 - parseFloat(getComputedStyle(ring).top)) * (box.width / token.offsetWidth);
      return {
        seat: seat.dataset.seat,
        overStats: ring ? under.some((top) => top < reach) : false,
        letter: contrast(drawn(getComputedStyle(token.querySelector('.ini')).color), drawn(fill)),
        shape: Math.max(contrast(drawn(fill), behind), contrast(drawn(stroke), behind)),
        ...(ring ? { ring: contrast(over(getComputedStyle(ring.querySelector('path')).stroke, behind, faintest), behind) } : {}),
        width: token.getBoundingClientRect().width,
      };
    });
  });
  const waited = seen.filter(({ ring }) => ring !== undefined);
  assert(seen.length === 2 && waited.length === 1, `${selector} draws ${JSON.stringify(seen)}, not two tokens with one ringed`);
  for (const { seat, letter, shape } of seen) assert(letter >= 4.5 && shape >= 3, `seat ${seat}'s letter reads at ${letter.toFixed(2)} and its shape at ${shape.toFixed(2)}, under 4.5 and 3`);
  assert(waited[0].ring >= 3, `the ring fades to ${waited[0].ring.toFixed(2)}, under 3`);
  assert(!waited[0].overStats, `the ring of seat ${waited[0].seat} is drawn over what is under its token`);
  assert(waited[0].width > 1.1 * seen.find(({ ring }) => ring === undefined).width, `the waited token is no larger than the other: ${JSON.stringify(seen)}`);
}
const cards = (page) => tableOf(page).locator('.side-scroll .player-card').evaluateAll((all) => all.map((card) => card.querySelector('.player-name').textContent + (card.querySelector('.you-badge') ? ' (You)' : '')));

await runBrowserRegression({ script: 'stepped-table-browser.mjs', stepped: { files: { 'src/rules/index.ts': RULES, 'src/ui/Board.vue': BOARD, 'src/ui/Stats.vue': STATS, 'src/ui/Details.vue': DETAILS, 'src/ui/index.ts': UI, 'src/ui/preferences.ts': PREFERENCES, 'boardsmith.json': CONFIG } }, actionPanel: 'never chosen', engines: ['chromium', 'webkit'] }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    const desktop = await open(browser, hostUrl, 1, DESKTOP);
    await check('desktop: the sidebar names each seat the dev host holds and marks the one this tab plays', async () => {
      const named = await waitUntil(() => cards(desktop), (seen) => seen.length === 2);
      assert(JSON.stringify(named) === JSON.stringify(['Seat 1 (You)', 'Seat 2']), `the cards read ${JSON.stringify(named)}`);
    });
    await check('desktop: a long name is whole on its card, so its seat still tells it from another like it (#2271)', () => assertLongNameWhole(tableOf(desktop).locator('.side-scroll .player-name').last()));
    await check('desktop: only the seat the table waits on has a ringed token (#2222)', async () => {
      const marks = await waitUntil(() => waitMarks(desktop, '.side-scroll .player-card'), (seen) => seen.length === 2);
      assert(JSON.stringify(marks) === JSON.stringify([{ waited: true, ring: true }, { waited: false, ring: false }]), `the cards are marked ${JSON.stringify(marks)}`);
    });
    for (const colorScheme of ['light', 'dark']) {
      await check(`${colorScheme}: every player's token reads in the cards, the rail and the phone strip, whoever the table waits on (#2252)`, async () => {
        const wide = await open(browser, hostUrl, 1, DESKTOP, false, colorScheme);
        await assertTokensRead(wide, '.side-scroll .player-card');
        await tableOf(wide).locator('.side-edge').click();
        await tableOf(wide).locator('.side-scroll .seat-strip').waitFor();
        await assertTokensRead(wide, '.side-scroll .strip-tokens .pt');
        await wide.close();
        const narrow = await open(browser, hostUrl, 1, PHONE, true, colorScheme);
        await assertTokensRead(narrow, '.mobile-strip__players .pt');
        await narrow.close();
      });
    }
    await check("desktop: a game's player details span the card below the token, name and stats, and take no room when they draw nothing (#2197)", () => assertDetailsSpanCard(desktop));
    await check("desktop: a board reads the time limit's deadline on its own clock, and the same one after its page reloads", async () => {
      const deadline = async (page) => Number(await waitUntil(() => tableOf(page).getByTestId('deadline').textContent(), (text) => text !== ''));
      const before = await deadline(desktop);
      assert(before > Date.now() && before <= Date.now() + 600_000, `the board reads the deadline ${before}, not within the 600 seconds from now`);
      const reloaded = await open(browser, hostUrl, 2, DESKTOP);
      await reloaded.reload();
      await tableOf(reloaded).getByText('stones left').waitFor({ timeout: 60_000 });
      const after = await deadline(reloaded);
      assert(Math.abs(after - before) < 5_000, `the reloaded page reads the deadline ${after}, not the ${before} the window opened with`);
      await reloaded.close();
    });
    for (const [name, viewport] of [['desktop', DESKTOP], ['phone', PHONE]]) {
      await check(`${name}: a game preference changed in the gear changes the board at once and is kept after a reload (#2200)`, async () => {
        const page = await open(browser, hostUrl, 1, viewport, viewport === PHONE);
        const board = tableOf(page).getByTestId('flicker');
        await setPhoneMenu(tableOf(page), true);
        await tableOf(page).getByRole('button', { name: 'Game controls' }).click();
        for (const item of ['Reduce motion', 'Sound']) assert(await tableOf(page).getByRole('menuitemcheckbox', { name: item }).isVisible(), `the gear does not offer ${item}`);
        assert((await board.textContent()) === 'on', 'the board does not start on the default');
        await tableOf(page).getByRole('menuitemcheckbox', { name: 'Stones flicker' }).click();
        const changed = await waitUntil(() => board.textContent(), (text) => text === 'off');
        assert(changed === 'off', 'the board did not change with the gear');
        await page.reload();
        await tableOf(page).getByText('stones left').waitFor({ timeout: 60_000 });
        assert((await board.textContent()) === 'off', 'the reloaded board lost the choice');
        await page.close();
      });
    }
    await check('desktop: a board sized to the board area fills its width', async () => {
      const seen = await layout(desktop);
      assert(Math.abs(seen.track - seen.room) < 1, `the board is ${seen.track}px wide in a ${seen.room}px board area`);
    });
    await check('desktop: a board that makes every move starts with the panel closed, reserving no room under the board', async () => {
      const seen = await layout(desktop);
      assert(seen.panel === null, 'the Action Panel is open on a board that makes every move');
      assert(seen.boardPadding === 0, `the board keeps ${seen.boardPadding}px under it for a closed panel`);
    });
    await check('desktop: Actions opens the panel under the board alone, and its X closes it', async () => {
      await tableOf(desktop).locator('.sidebar [aria-controls="bs-actionbar"]').click();
      const seen = await waitUntil(() => layout(desktop), (now) => now.panel !== null);
      assert(seen.panel.left >= seen.sidebar.right - 0.5, `the panel starts at ${seen.panel.left}px, over the sidebar ending at ${seen.sidebar.right}px`);
      assert(Math.abs(seen.panel.bottom - seen.viewport.bottom) < 1, `the panel ends at ${seen.panel.bottom}px, not the board area's bottom, ${seen.viewport.bottom}px`);
      assert(await tableOf(desktop).locator('#bs-actionbar').getByRole('button', { name: 'Take stones', exact: true }).isVisible(), 'the open panel does not offer Take stones');
      await tableOf(desktop).locator('[data-testid="bs-actionbar-close"]').click();
      const closed = await waitUntil(() => layout(desktop), (now) => now.panel === null);
      assert(closed.boardPadding === 0, `the board keeps ${closed.boardPadding}px under it once the panel closed`);
    });
    await tableOf(desktop).locator('.sidebar [aria-controls="bs-actionbar"]').click();
    await waitUntil(() => layout(desktop), (now) => now.panel !== null);
    await check("desktop: a game drawing over its whole area at the highest z-index covers neither the sidebar's edge button nor the open panel (#2193)", async () => {
      const covered = await shell(desktop).evaluate((root) => {
        const page = root.ownerDocument;
        // The first-turn tip would otherwise hold the board below the edge button.
        const notice = root.querySelector('.board-notice');
        notice.style.display = 'none';
        // The edge button is sampled on the half over the board; the panel's controls clear of the board's scrollbar.
        const reached = (selector) => {
          const control = root.querySelector(selector);
          const box = control.getBoundingClientRect();
          const x = selector === '.side-edge' ? box.right - 3 : box.left + 3;
          return control.contains(page.elementFromPoint(x, box.top + box.height / 2));
        };
        const cover = page.createElement('div');
        cover.style.cssText = 'position: absolute; inset: 0; z-index: 2147483647';
        root.querySelector('.stones').append(cover);
        const under = ['.side-edge', '#bs-actionbar', '[data-testid="bs-actionbar-close"]'].filter((selector) => !reached(selector));
        cover.remove();
        notice.style.display = '';
        return under;
      });
      assert(covered.length === 0, `the board covers ${covered.join(', ')}`);
    });
    await tableOf(desktop).locator('[data-testid="bs-actionbar-close"]').click();
    await waitUntil(() => layout(desktop), (now) => now.panel === null);
    await check("desktop: the panel's move buttons draw in the theme's font and colours, with a visible keyboard focus", async () => {
      await tableOf(desktop).locator('.sidebar [aria-controls="bs-actionbar"]').click();
      const move = tableOf(desktop).locator('#bs-actionbar').getByRole('button', { name: 'Take stones', exact: true });
      await assertThemed(move, 'Take stones');
      // WebKit's Tab skips buttons unless Alt is held, as macOS does without full keyboard access.
      const tab = browser.browserType().name() === 'webkit' ? 'Alt+Tab' : 'Tab';
      await move.focus();
      await desktop.keyboard.press(`Shift+${tab}`);
      await desktop.keyboard.press(tab);
      const ring = await move.evaluate((button) => button.matches(':focus-visible') && getComputedStyle(button).outlineStyle);
      assert(ring !== false && ring !== 'none', `Take stones shows no outline when reached by keyboard (${ring})`);
      await tableOf(desktop).locator('[data-testid="bs-actionbar-close"]').click();
      await waitUntil(() => layout(desktop), (now) => now.panel === null);
    });
    await check('desktop: the players column, taller than its space with nothing focusable, is reached by Tab and scrolled by keyboard (#2152)', async () => {
      await assertSideScrollByKeyboard(desktop, tableOf(desktop).locator('.side-edge'));
    });

    const phone = await open(browser, hostUrl, 2, PHONE, true, 'dark');
    await check('phone: the page never scrolls sideways, and the closed panel takes no room', async () => {
      const seen = await layout(phone);
      assert(seen.wide <= PHONE.width, `the page is ${seen.wide}px wide on a ${PHONE.width}px screen`);
      assert(Math.abs(seen.track - seen.room) < 1, `the board is ${seen.track}px wide in a ${seen.room}px board area`);
      assert(seen.panel === null && seen.boardPadding === 0, `the closed panel keeps ${seen.boardPadding}px under the board`);
    });
    await check("phone: with no host control to make room for, the menu button sits at the strip's right edge", async () => {
      await assertMenuAtEdge(tableOf(phone));
    });
    await check("the first-turn tip is dismissed by a small unbordered control, 44px to a thumb, that stays out of the corner a host draws in (#2196)", async () => {
      for (const page of [desktop, phone]) {
        const seen = await tableOf(page).getByRole('note').evaluate((tip) => {
          const button = tip.querySelector('button');
          const bar = tip.closest('[data-bs-host-bar]');
          // The corner is a host's only where the shell draws no bar for it.
          bar?.removeAttribute('data-bs-host-bar');
          const { width, height, right } = button.getBoundingClientRect();
          const corner = tip.ownerDocument.documentElement.clientWidth - parseFloat(getComputedStyle(tip).getPropertyValue('--bsg-host-corner-width'));
          bar?.setAttribute('data-bs-host-bar', '');
          return { width, height, right, corner, border: getComputedStyle(button).borderTopStyle };
        });
        assert(seen.width >= 44 && seen.height >= 44, `the control is ${seen.width}x${seen.height}, under the 44x44 a thumb needs`);
        assert(seen.border === 'none', `the control has a ${seen.border} border, as a move's button does`);
        assert(seen.corner < page.viewportSize().width && seen.right <= seen.corner, `the control ends at ${seen.right}px, in the host's corner, which starts at ${seen.corner}px`);
      }
    });
    await check("phone: another seat's move is counted on the menu button until the menu is opened", async () => {
      await tableOf(desktop).getByRole('button', { name: 'Take 3' }).click();
      const toggle = tableOf(phone).locator('[data-testid="bs-menu-toggle"]');
      const badge = await waitUntil(() => toggle.locator('[data-bs-unread]').textContent().catch(() => null), (text) => text === '1');
      assert(badge === '1', `the menu button counts ${badge} new lines, not 1`);
      await toggle.click();
      assert(await tableOf(phone).locator('[aria-label="Message log"]').getByText('Seat 1 took 3.').isVisible(), 'the open menu does not show the log');
      await toggle.click();
      assert((await toggle.locator('[data-bs-unread]').count()) === 0, 'the menu button still counts lines the player has seen');
    });
    await check("phone: once seat 1 has moved, the strip rings seat 2's token, the seat the table now waits on, and no other (#2222)", async () => {
      const strip = await waitUntil(() => waitMarks(phone, '.mobile-strip__players .pt'), (seen) => seen[1]?.waited === true);
      assert(JSON.stringify(strip) === JSON.stringify([{ waited: false, ring: false }, { waited: true, ring: true }]), `the strip is marked ${JSON.stringify(strip)}`);
    });
    await check("phone: a game's player details span the open menu's card, and stay out of the strip (#2197)", async () => {
      const toggle = tableOf(phone).locator('[data-testid="bs-menu-toggle"]');
      await toggle.click();
      try {
        await assertDetailsSpanCard(phone);
        assert((await tableOf(phone).locator('.mobile-strip [data-testid="details"]').count()) === 0, 'the strip draws the details');
      } finally {
        await toggle.click();
      }
    });
    await check('phone: the open menu, taller than its space with nothing focusable, is reached by Tab and scrolled by keyboard (#2152)', async () => {
      const toggle = tableOf(phone).locator('[data-testid="bs-menu-toggle"]');
      await toggle.click();
      try {
        await assertSideScrollByKeyboard(phone, toggle);
      } finally {
        await toggle.click();
      }
    });
    await check('desktop: a move this seat cannot make now draws in the theme\'s disabled colours, unlike an enabled one', async () => {
      await tableOf(desktop).locator('.sidebar [aria-controls="bs-actionbar"]').click();
      const move = tableOf(desktop).locator('#bs-actionbar').getByRole('button', { name: 'Take stones', exact: true });
      await waitUntil(() => move.getAttribute('aria-disabled'), (disabled) => disabled === 'true');
      const { drawn, enabled, disabled } = await look(move);
      assert(drawn.ink === disabled.ink && drawn.surface === disabled.surface, `the unavailable move draws as ${JSON.stringify(drawn)}, not the theme's disabled ${JSON.stringify(disabled)}`);
      assert(drawn.surface !== enabled.surface && drawn.lineStyle !== enabled.lineStyle, `the unavailable move has the enabled surface ${enabled.surface} or border ${enabled.lineStyle}`);
      await tableOf(desktop).locator('[data-testid="bs-actionbar-close"]').click();
    });
    await check('phone: the open panel sits at the bottom of the screen with its move', async () => {
      const toggle = tableOf(phone).locator('[data-testid="bs-menu-toggle"]');
      await toggle.click();
      await tableOf(phone).locator('.mobile-strip').getByRole('button', { name: 'Actions, your move' }).click();
      const seen = await waitUntil(() => layout(phone), (now) => now.panel !== null);
      assert(Math.abs(seen.panel.bottom - seen.viewport.bottom) < 1, `the panel ends at ${seen.panel.bottom}px, not the board area's bottom, ${seen.viewport.bottom}px`);
      assert(await tableOf(phone).locator('#bs-actionbar').getByRole('button', { name: 'Take stones', exact: true }).isVisible(), 'the open panel does not offer Take stones');
    });
    await check('phone, touch: the tab that closes the open panel is at least 44px on each side (#2151)', async () => {
      const tab = await tableOf(phone).locator('[data-testid="bs-actionbar-close"]').boundingBox();
      assert(tab.width >= 44 && tab.height >= 44, `the Close actions tab is ${tab.width}x${tab.height}, under the 44x44 a thumb needs`);
    });
    await check('phone, touch: a board taller than its area, scrolled to its end, ends above the Close actions tab (#2151)', async () => {
      const { end, tabTop } = await shell(phone).evaluate((root) => {
        const tall = root.ownerDocument.createElement('div');
        tall.style.height = '2000px';
        root.querySelector('.game-shell__board-content').append(tall);
        const region = root.querySelector('[data-testid="bs-board"]');
        region.scrollTop = region.scrollHeight;
        const seen = { end: tall.getBoundingClientRect().bottom, tabTop: root.querySelector('[data-testid="bs-actionbar-close"]').getBoundingClientRect().top };
        tall.remove();
        return seen;
      });
      assert(end <= tabTop + 0.5, `the board ends at ${end}px, behind the Close actions tab, which starts at ${tabTop}px`);
    });
    await check("phone, touch: a board as tall as the board area's room, not scrolled, ends above the Close actions tab (#2175)", async () => {
      const { end, tabTop } = await shell(phone).evaluate((root) => {
        const region = root.querySelector('[data-testid="bs-board"]');
        const style = getComputedStyle(region);
        const box = region.getBoundingClientRect();
        return {
          end: box.top + region.clientTop + region.clientHeight - parseFloat(style.paddingBottom),
          tabTop: root.querySelector('[data-testid="bs-actionbar-close"]').getBoundingClientRect().top,
        };
      });
      assert(end <= tabTop + 0.5, `the board ends at ${end}px, behind the Close actions tab, which starts at ${tabTop}px`);
    });
    await check("phone, dark theme: the panel's move button draws in the dark theme's colours", async () => {
      await assertThemed(tableOf(phone).locator('#bs-actionbar').getByRole('button', { name: 'Take stones', exact: true }), 'Take stones');
    });
    await check('phone, touch: a board scrolled to its end stays put when the Close actions tab closes the panel (#2175)', async () => {
      const board = () => shell(phone).evaluate((root) => ({
        closed: root.querySelector('.actionbar-frame') === null,
        end: root.querySelector('[data-bs-tall-board]').getBoundingClientRect().bottom,
      }));
      await shell(phone).evaluate((root) => {
        const tall = root.ownerDocument.createElement('div');
        tall.dataset.bsTallBoard = '';
        tall.style.height = '2000px';
        root.querySelector('.game-shell__board-content').append(tall);
        const region = root.querySelector('[data-testid="bs-board"]');
        region.scrollTop = region.scrollHeight;
      });
      const before = (await board()).end;
      await tableOf(phone).locator('[data-testid="bs-actionbar-close"]').click();
      const after = (await waitUntil(board, (now) => now.closed)).end;
      await shell(phone).evaluate((root) => root.querySelector('[data-bs-tall-board]').remove());
      assert(Math.abs(after - before) < 0.5, `closing the panel moved the board's end from ${before}px to ${after}px`);
    });

    const landscape = await open(browser, hostUrl, 1, { width: 844, height: 390 }, true);
    await check("short landscape phone: the rail draws none of a game's player details (#2197)", async () => {
      // The stats show that the view the details would draw from has come.
      await tableOf(landscape).locator('.side-scroll .seat-strip').getByText('Some stats').first().waitFor();
      assert((await tableOf(landscape).locator('[data-testid="details"]').count()) === 0, 'the rail draws the details');
    });
    await check('short landscape phone: the sidebar is its rail, and its themed Log button opens the log over the board', async () => {
      const opener = tableOf(landscape).locator('.sidebar [aria-controls="bs-stepped-log"]');
      await assertThemed(opener, 'the Log button');
      await opener.click();
      const log = tableOf(landscape).locator('#bs-stepped-log');
      await assertThemed(log.getByRole('button', { name: 'Close message log' }), "the log's close button");
      assert(await log.getByText('Seat 1 took 3.').isVisible(), 'the opened log does not show the move made');
      const box = await log.boundingBox();
      assert(box.width >= 200, `the opened log is ${box.width}px wide, too narrow to read`);
    });
    await check('short landscape phone: Escape closes the log opened from the rail and puts focus back on its Log button', async () => {
      await landscape.keyboard.press('Escape');
      const log = tableOf(landscape).locator('#bs-stepped-log');
      await log.waitFor({ state: 'detached' });
      const opener = tableOf(landscape).locator('.sidebar [aria-controls="bs-stepped-log"]');
      assert(await opener.evaluate((button) => button === document.activeElement), 'focus did not return to the Log button');
    });
    await check('short landscape phone: Escape still closes the log after a click on its text', async () => {
      await tableOf(landscape).locator('.sidebar [aria-controls="bs-stepped-log"]').click();
      const log = tableOf(landscape).locator('#bs-stepped-log');
      await log.getByText('Seat 1 took 3.').click();
      await landscape.keyboard.press('Escape');
      await log.waitFor({ state: 'detached' });
    });
    await check('short landscape phone turned to portrait: focus on the open log moves to the menu button, not the page (#2160)', async () => {
      await tableOf(landscape).locator('.sidebar [aria-controls="bs-stepped-log"]').click();
      await tableOf(landscape).getByRole('button', { name: 'Close message log' }).waitFor();
      await landscape.setViewportSize({ width: 390, height: 844 });
      const toggle = tableOf(landscape).locator('[data-testid="bs-menu-toggle"]');
      const focused = await waitUntil(() => toggle.evaluate((button) => button === document.activeElement), (onToggle) => onToggle);
      assert(focused, `focus is on ${await tableOf(landscape).locator('body').evaluate(() => document.activeElement?.outerHTML.slice(0, 80))}, not the menu button`);
    });
    await check('phone turned back to short landscape: focus on the menu button, which the rail hides, moves to the rail\'s Actions button (#2160)', async () => {
      await landscape.setViewportSize({ width: 844, height: 390 });
      const actions = tableOf(landscape).locator('.side-footer [aria-controls="bs-actionbar"]');
      const focused = await waitUntil(() => actions.evaluate((button) => button === document.activeElement), (onActions) => onActions);
      assert(focused, `focus is on ${await tableOf(landscape).locator('body').evaluate(() => document.activeElement?.outerHTML.slice(0, 80))}, not the Actions button`);
    });

    // Seat 2's turn, after seat 1 took 3. Each page reaches the dev host through a socket the check can cut.
    const cutOff = async (hold) => {
      const page = await browser.newPage({ viewport: DESKTOP });
      // Whether the table has shown this tab's seat, so a check can cut the host off once the page holds all it needs.
      const cut = { seated: 'no' };
      await page.routeWebSocket(/__boardsmith-stepped/, (socket) => {
        const server = socket.connectToServer();
        cut.close = () => socket.close();
        socket.onMessage((message) => {
          const sent = JSON.parse(message);
          if (hold(sent)) return (cut.held = message);
          if (sent.type === 'seat') cut.seated = 'asked';
          server.send(message);
        });
        server.onMessage((message) => {
          const told = JSON.parse(message);
          if (told.type === 'table' && cut.seated === 'asked') cut.seated = 'shown';
          socket.send(message);
        });
      });
      await page.goto(new URL('?seat=2', hostUrl).href);
      await tableOf(page).getByText('stones left').waitFor({ timeout: 60_000 });
      return { page, cut };
    };
    await check('desktop: a move on its way when the dev host stops says the table could not be reached (#2163)', async () => {
      const { page, cut } = await cutOff((message) => message.type === 'request' && message.op === 'play');
      await tableOf(page).getByRole('button', { name: 'Take 1' }).click();
      assert((await waitUntil(() => cut.held, (held) => held !== undefined)) !== undefined, 'the page never sent the move');
      cut.close();
      const unsure = 'The table could not be reached, so it may not have taken this. Try again.';
      const said = await waitUntil(() => tableOf(page).getByRole('alert').first().textContent({ timeout: 1000 }).catch(() => null), (text) => text === unsure);
      assert(said === unsure, `the page says ${JSON.stringify(said)}, not that the table could not be reached`);
      await page.close();
    });
    await check('desktop: a move made after the dev host stops says the table could not be reached (#2163)', async () => {
      const { page, cut } = await cutOff(() => false);
      assert(await waitUntil(() => cut.seated === 'shown', (shown) => shown), "the table never showed this tab's seat");
      cut.close();
      await page.getByText('The dev host stopped').waitFor();
      await tableOf(page).getByRole('button', { name: 'Take 1' }).click();
      const lost = 'The table could not be reached. Try again.';
      const said = await waitUntil(() => tableOf(page).getByRole('alert').first().textContent({ timeout: 1000 }).catch(() => null), (text) => text === lost);
      assert(said === lost, `the page says ${JSON.stringify(said)}, not that the table could not be reached`);
      await page.close();
    });
    await check("desktop: across a seat change, neither an answer owed to the old table page nor a request it sends reaches the other seat (#2167)", async () => {
      const page = await browser.newPage({ viewport: DESKTOP });
      const asked = new Set();
      const plays = new Set();
      const held = [];
      let toPage;
      await page.routeWebSocket(/__boardsmith-stepped/, (socket) => {
        const server = socket.connectToServer();
        toPage = (message) => socket.send(message);
        socket.onMessage((message) => {
          const request = JSON.parse(message);
          if (request.type === 'request') asked.add(request.requestId);
          if (request.type === 'request' && request.op === 'play') plays.add(request.requestId);
          server.send(message);
        });
        // Each move's answer is held, and told apart from the other by a refusal of its own.
        server.onMessage((message) => {
          const told = JSON.parse(message);
          if (told.type !== 'answer' || !plays.has(told.requestId)) return socket.send(message);
          held.push(JSON.stringify({ ...told, result: { ok: false, reason: held.length === 0 ? 'The answer for seat 2.' : 'The answer for seat 1.' } }));
        });
      });
      await page.goto(new URL('?seat=2', hostUrl).href);
      await tableOf(page).getByRole('button', { name: 'Take 1' }).click();
      assert((await waitUntil(() => held.length, (count) => count === 1)) === 1, "seat 2's move was never answered");
      // The old page asks as the seat changes, before its frame reloads.
      await page.locator('[aria-controls="dev-seat-menu"]').click();
      const old = await (await page.locator('iframe').elementHandle()).contentFrame();
      await old.evaluate(() => {
        [...parent.document.querySelectorAll('#dev-seat-menu button')].find((item) => item.textContent.trim().startsWith('Seat 1')).click();
        parent.postMessage({ boardsmith: 1, type: 'request', requestId: 'old-page-r1', op: 'nextPick', payload: { move: 'take', picks: {} } }, '*');
      });
      const take = tableOf(page).getByRole('button', { name: 'Take 1' });
      await waitUntil(() => take.isEnabled({ timeout: 1000 }).catch(() => false), (enabled) => enabled);
      await take.click();
      assert((await waitUntil(() => held.length, (count) => count === 2)) === 2, "seat 1's move was never answered");
      held.forEach(toPage);
      const said = await waitUntil(() => tableOf(page).getByRole('alert').first().textContent({ timeout: 1000 }).catch(() => null), (text) => text === 'The answer for seat 1.');
      assert(said === 'The answer for seat 1.', `seat 1's page says ${JSON.stringify(said)}, not its own answer`);
      assert(!asked.has('old-page-r1'), "the old page's request reached the table as seat 1's");
      await page.close();
    });
  } finally {
    await browser.close();
  }
  return summarise('for a @boardsmith/engine/stepped table page');
});
