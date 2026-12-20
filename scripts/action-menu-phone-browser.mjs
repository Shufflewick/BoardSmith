#!/usr/bin/env node
import {
  assert,
  barGeometry,
  check,
  onEachPhone,
  onFreshPage,
  runBrowserRegression,
  summarise,
  surfaceOf,
  waitForAction,
} from './browser-harness.mjs';

const RULES = `import { Game, Player, Space } from 'boardsmith';
import type { GameElement, GameOptions } from 'boardsmith';
import type { GameDefinition } from 'boardsmith/session';
import { worldAction } from 'boardsmith/world';

class Camp extends Space<Caravan> {}

export class Caravan extends Game<Caravan, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Camp]);
  }
}

const FIELD = 'field';

const verb = (name: string, prompt: string, ...group: string[]) => {
  const action = worldAction<Caravan>(name).prompt(prompt);
  return (group.length > 0 ? action.group(...group) : action)
    .needs(() => [FIELD])
    .execute((_args, ctx) => ctx.world.emit(FIELD, { done: name }, prompt));
};

export const gameDefinition: GameDefinition = {
  gameClass: Caravan,
  gameType: 'action-menu-phone-caravan',
  displayName: 'Action Menu Phone Caravan',
  world: {
    maxPlayers: 2,
    genesis: (game) => ({ [FIELD]: (game as Caravan).create(Camp, 'camp') as GameElement }),
    view: () => [FIELD],
    actions: [
      verb('haul', 'Put your shoulder to the wagon and move it on'),
      verb('forage', 'Work the reed beds for stores the caravan can eat'),
      verb('mend', 'Take wear off the wagon before it stops moving at all'),
      verb('look', 'Look around the room you are standing in', 'Wander'),
      verb('walk', 'Walk into another room', 'Wander'),
      verb('say', 'Say something to whoever is in the room with you', 'Wander'),
      verb('note', 'Leave a note for another wanderer', 'Wander'),
      verb('draw', 'Draw a weapon', 'Wander', 'Ford'),
      verb('stop', 'Stop and take 5 damage', 'Wander', 'Ford'),
      verb('sing', 'Sing by the fire', 'Camp'),
      verb('rest', 'Rest the oxen', 'Camp'),
      verb('cook', 'Cook the evening meal', 'Camp'),
      verb('fish', 'Fish the river', 'Camp'),
      verb('pray', 'Pray for fair weather', 'Camp'),
      verb('sleep', 'Sleep until dawn', 'Camp'),
      verb('scout', 'Scout the next ford', 'Camp'),
      ...['Buy salt', 'Sell hides', 'Barter', 'Haggle', 'Give a gift'].map((prompt, i) => verb('trade' + i, prompt, 'Trade')),
      worldAction('leave').needs(() => []).execute(() => {}),
    ],
    vacate: 'leave',
  },
};
`;

const BOARD = `import { defineComponent, h } from 'vue';

export default defineComponent({
  name: 'CaravanBoard',
  props: { gameView: { type: Object, default: null } },
  setup: () => () => h('div', { class: 'caravan-board', style: 'height: 1600px; width: 300px; position: relative' }, [
    h('div', { class: 'board-foot', style: 'position: absolute; bottom: 0; height: 20px; width: 100%' }, 'The road ends'),
  ]),
});
`;

const TOP = ['haul', 'forage', 'mend'].map((name) => `[data-bs-action="${name}"]`)
  .concat(['Wander', 'Camp', 'Trade'].map((group) => `[data-bs-action-group="${group}"]`));
const WANDER = ['[data-bs-menu-back]', ...['look', 'walk', 'say', 'note'].map((name) => `[data-bs-action="${name}"]`), '[data-bs-action-group="Ford"]'];
const FORD = ['draw', 'stop'].map((name) => `[data-bs-action="${name}"]`);
const CAMP = ['[data-bs-menu-back]', ...['sing', 'rest', 'cook', 'fish', 'pray', 'sleep', 'scout'].map((name) => `[data-bs-action="${name}"]`)];
const TRADE = ['[data-bs-menu-back]', ...[0, 1, 2, 3, 4].map((i) => `[data-bs-action="trade${i}"]`)];
const MORE = '[data-testid="bs-actionbar-more"]';
const LEVELS = {
  top: ['the top level', TOP],
  wander: ['the Wander level', WANDER, 'Wander'],
  camp: ['the seven-action Camp level', CAMP, 'Camp'],
  trade: ['the five-action Trade level', TRADE, 'Trade'],
};

await runBrowserRegression(
  {
    script: 'action-menu-phone-browser.mjs',
    engines: ['chromium', 'webkit'],
    fixture: {
      slug: 'action-menu-phone',
      displayName: 'Action Menu Phone',
      gameClass: 'Caravan',
      rules: RULES,
      boardFile: 'CaravanBoard',
      board: BOARD,
    },
  },
  driveThrough,
);

async function driveThrough({ launch, hostUrl }) {
  const browser = await launch();
  try {
    const ready = (page) => waitForAction(page, 'haul');
    const all = Object.values(LEVELS);
    const player = await onEachPhone(browser, hostUrl, ready, async (page, size) => {
      await everyLevelInView(surfaceOf(page), size, all);
      const { width, height } = page.viewportSize();
      if (width < height) await rowShares(surfaceOf(page), size);
    });
    for (const [viewport, levels] of [[{ width: 360, height: 740 }, all], [{ width: 568, height: 320 }, [LEVELS.trade]]]) {
      const phone = { viewport, hasTouch: true, isMobile: true, reducedMotion: 'reduce', storageState: player };
      const size = `${viewport.width}x${viewport.height}`;
      await onFreshPage(browser, hostUrl, phone, ready, async (page) => {
        await everyLevelInView(surfaceOf(page), size, levels);
        if (viewport.width < viewport.height) await rowShares(surfaceOf(page), size);
      });
    }
    const shortLandscape = { viewport: { width: 568, height: 320 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce', storageState: player };
    await onFreshPage(browser, hostUrl, shortLandscape, ready, (_page, surface) => moreShownUntilTheEnd(surface));
    await onFreshPage(browser, hostUrl, { viewport: { width: 1440, height: 900 } }, ready, async (_page, surface) => {
      await check('1440x900: the top level stays inside the two-row strip', async () => {
        const bar = await barGeometry(surface, TOP);
        assert(bar.outside.length === 0, `not in view inside the bar: ${bar.outside.join(', ')}`);
        assert(bar.top >= bar.strip - 1, `the bar's top is at ${bar.top}, above the strip at ${bar.strip}`);
      });
    });
  } finally {
    await browser.close();
  }
  return summarise('for a menu level in the Action Panel on a phone');
}

function controlBoxes(surface, selectors) {
  return surface.locator('[data-testid="bs-actionbar"]').evaluate((bar, selectors) => selectors.map((selector) => {
    const control = bar.querySelector(selector).closest('.action-btn-group');
    let row = control.parentElement;
    while (getComputedStyle(row).display === 'contents') row = row.parentElement;
    const style = getComputedStyle(row);
    const box = control.getBoundingClientRect();
    const rowRight = row.getBoundingClientRect().right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth);
    return { left: Math.round(box.left), right: Math.round(box.right), top: Math.round(box.top), width: Math.round(box.width), rowRight: Math.round(rowRight) };
  }), selectors);
}

async function rowShares(surface, size) {
  await check(`${size}: a level of two actions shares the whole row between them`, async () => {
    let entered = 0;
    try {
      for (const group of ['Wander', 'Ford']) {
        await surface.locator(`[data-bs-action-group="${group}"]`).click();
        entered += 1;
      }
      for (const selector of FORD) await surface.locator(selector).waitFor({ timeout: 15_000 });
      const [draw, stop] = await controlBoxes(surface, FORD);
      assert(draw.top === stop.top, `the two actions sit on different rows (${draw.top} and ${stop.top})`);
      assert(Math.abs(draw.width - stop.width) <= 1, `the two actions differ in width (${draw.width} and ${stop.width})`);
      assert(Math.abs(stop.right - stop.rowRight) <= 1, `the row ends at ${stop.rowRight} but its last action ends at ${stop.right}, leaving the rest empty`);
    } finally {
      for (; entered > 0; entered -= 1) await surface.locator('[data-bs-menu-back]').click();
    }
  });
  await check(`${size}: the last row of a five-action level keeps the thirds of the rows above it`, async () => {
    await surface.locator('[data-bs-action-group="Trade"]').click();
    try {
      const trades = TRADE.slice(1);
      for (const selector of trades) await surface.locator(selector).waitFor({ timeout: 15_000 });
      const widths = (await controlBoxes(surface, trades)).map((box) => box.width);
      assert(widths.every((width) => Math.abs(width - widths[0]) <= 1), `the actions differ in width: ${widths.join(', ')}`);
    } finally {
      await surface.locator('[data-bs-menu-back]').click();
    }
  });
}

async function moreShownUntilTheEnd(surface) {
  const bar = surface.locator('[data-testid="bs-actionbar"]');
  await check('568x320: the top level runs past its two rows, and the bar says there is more below its edge', async () => {
    assert((await barGeometry(surface, TOP)).scrolls, 'the top level fits its cap here, so this check proves nothing');
    await surface.locator(MORE).waitFor({ timeout: 15_000 });
    const [cue, edge] = await Promise.all([surface.locator(MORE).boundingBox(), bar.boundingBox()]);
    assert(cue.y >= edge.y && cue.y + cue.height <= edge.y + edge.height + 1, `the cue (${cue.y}..${cue.y + cue.height}) is not inside the bar (${edge.y}..${edge.y + edge.height}), so it covers the board`);
  });
  await check('568x320: the cue goes once the bar is scrolled to its end, and comes back scrolled up', async () => {
    await bar.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await surface.locator(MORE).waitFor({ state: 'hidden', timeout: 15_000 });
    await bar.evaluate((el) => { el.scrollTop = 0; });
    await surface.locator(MORE).waitFor({ timeout: 15_000 });
  });
  await check('568x320: content that grows with nothing in the bar changing, as an image loading does, brings the cue back', async () => {
    await bar.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await surface.locator(MORE).waitFor({ state: 'hidden', timeout: 15_000 });
    await bar.evaluate((el) => {
      const taller = el.ownerDocument.head.appendChild(el.ownerDocument.createElement('style'));
      taller.textContent = '[data-bs-action] { height: 120px !important; max-height: none !important; }';
    });
    await surface.locator(MORE).waitFor({ timeout: 15_000 });
  });
  await check('568x320: the cue is gone while the Action Panel is OFF', async () => {
    await surface.locator('[data-testid="bs-actionbar-close"]').click();
    await surface.locator(MORE).waitFor({ state: 'detached', timeout: 15_000 });
  });
}

async function everyLevelInView(surface, size, levels) {
  for (const [name, selectors, group] of levels) {
    await check(`${size}: every button of ${name} is in view without scrolling, its labels whole`, async () => {
      if (group) await surface.locator(`[data-bs-action-group="${group}"]`).click();
      try {
        for (const selector of selectors) await surface.locator(selector).waitFor({ timeout: 15_000 });
        const bar = await barGeometry(surface, selectors);
        assert(bar.outside.length === 0, `not in view inside the bar (${bar.height}px tall, top at ${bar.top}): ${bar.outside.join(', ')}`);
        assert(!bar.scrolls, `the bar scrolls (${bar.height}px tall), so part of the level sits below its edge`);
        const cut = await surface.locator('[data-testid="bs-actionbar"]').evaluate((root, wanted) =>
          wanted.filter((selector) => {
            const el = root.querySelector(selector);
            return el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
          }), selectors);
        assert(cut.length === 0, `labels cut short: ${cut.join(', ')}`);
        await surface.locator(MORE).waitFor({ state: 'hidden', timeout: 15_000 });
      } finally {
        if (group) await surface.locator('[data-bs-menu-back]').click();
      }
    });
  }

  await check(`${size}: the foot of the board scrolls clear of the bar the top level grew`, async () => {
    const gap = await surface.locator('.boardregion').evaluate((region) => {
      region.scrollTop = region.scrollHeight;
      const foot = region.querySelector('.board-foot').getBoundingClientRect();
      const bar = document.querySelector('[data-testid="bs-actionbar"]').getBoundingClientRect();
      return { foot: Math.round(foot.bottom), bar: Math.round(bar.top) };
    });
    assert(gap.foot <= gap.bar + 1, `the board's foot ends at ${gap.foot}, under the bar's top at ${gap.bar}`);
  });
}
