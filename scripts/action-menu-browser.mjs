#!/usr/bin/env node
import {
  assert,
  check,
  recordWorldFrames,
  runBrowserRegression,
  summarise,
  surfaceOf,
  waitForAction,
  waitUntil,
} from './browser-harness.mjs';

const RULES = `import { Game, Player, Space } from 'boardsmith';
import type { GameElement, GameOptions } from 'boardsmith';
import type { GameDefinition } from 'boardsmith/session';
import { worldAction } from 'boardsmith/world';

class Empire extends Space<Realm> {
  ore = 4;
  water = 3;
  /** Whether the shared registry is open, which is what gates the settings. */
  registryOpen = true;
  buildings = 0;
  name = 'Kalinor';
}

export class Realm extends Game<Realm, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Empire]);
  }
}

const EMPIRE = 'empire';
const empireOf = (game: Realm): Empire => {
  const found = game.first(Empire, 'empire');
  if (!found) throw new Error('this realm has no empire');
  return found;
};

const construct = worldAction<Realm>('construct')
  .prompt('Construct building')
  .order(10)
  .needs(() => [EMPIRE])
  .execute((_args, ctx) => {
    empireOf(ctx.game).buildings += 1;
    ctx.world.emit(EMPIRE, { built: true }, 'A building went up.');
  });

const closeRegistry = worldAction<Realm>('closeRegistry')
  .prompt('Close the registry')
  .order(20)
  .needs(() => [EMPIRE])
  .condition({ open: ({ game }) => empireOf(game as Realm).registryOpen })
  .execute((_args, ctx) => {
    empireOf(ctx.game).registryOpen = false;
    ctx.world.emit(EMPIRE, { registryOpen: false }, 'The registry closed.');
  });

const dumpOre = worldAction<Realm>('dumpOre')
  .prompt('Dump ore')
  .group('Dump')
  .order(30)
  .needs(() => [EMPIRE])
  .condition({ any: ({ game }) => empireOf(game as Realm).ore > 0 })
  .execute((_args, ctx) => {
    empireOf(ctx.game).ore = 0;
    ctx.world.emit(EMPIRE, { ore: 0 }, 'The ore went over the side.');
  });

const dumpWater = worldAction<Realm>('dumpWater')
  .prompt('Dump water')
  .group('Dump')
  .order(31)
  .needs(() => [EMPIRE])
  .condition({ any: ({ game }) => empireOf(game as Realm).water > 0 })
  .execute((_args, ctx) => {
    empireOf(ctx.game).water = 0;
    ctx.world.emit(EMPIRE, { water: 0 }, 'The water went over the side.');
  });

const skipMission = worldAction<Realm>('skipMission')
  .prompt('Skip mission')
  .group('More')
  .order(80)
  .needs(() => [EMPIRE])
  .execute((_args, ctx) => {
    ctx.world.emit(EMPIRE, { skipped: true }, 'The mission was skipped.');
  });

const readLog = worldAction<Realm>('readLog')
  .prompt('Read the log')
  .group('More')
  .order(81)
  .needs(() => [EMPIRE])
  .execute((_args, ctx) => {
    ctx.world.emit(EMPIRE, { read: true }, 'The log was read.');
  });

const renamePlanet = worldAction<Realm>('renamePlanet')
  .prompt((ctx) => 'Rename planet for seat ' + ctx.player.seat)
  .group('More', 'Empire settings')
  .order(90)
  .needs(() => [EMPIRE])
  .condition({ registry: ({ game }) => empireOf(game as Realm).registryOpen })
  .enterText('name', { prompt: 'New name', minLength: 1, maxLength: 24 })
  .execute((args, ctx) => {
    empireOf(ctx.game).name = args.name;
    ctx.world.emit(EMPIRE, { name: args.name }, \`The planet is now \${args.name}.\`);
  });

const describeEmpire = worldAction<Realm>('describeEmpire')
  .prompt('Describe empire')
  .group('More', 'Empire settings')
  .order(91)
  .needs(() => [EMPIRE])
  .condition({ registry: ({ game }) => empireOf(game as Realm).registryOpen })
  .execute((_args, ctx) => {
    ctx.world.emit(EMPIRE, { described: true }, 'The empire was described.');
  });

export const gameDefinition: GameDefinition = {
  gameClass: Realm,
  gameType: 'action-menu-realm',
  displayName: 'Action Menu Realm',
  world: {
    maxPlayers: 2,
    genesis: (game) => {
      const realm = game as Realm;
      const empire = realm.create(Empire, 'empire');
      return { [EMPIRE]: empire as GameElement };
    },
    view: () => [EMPIRE],
    actions: [
      construct,
      closeRegistry,
      dumpOre,
      dumpWater,
      skipMission,
      readLog,
      renamePlanet,
      describeEmpire,
      worldAction('leave').needs(() => []).execute(() => {}),
    ],
    vacate: 'leave',
  },
};
`;

const BOARD = `import { defineComponent, h } from 'vue';

export default defineComponent({
  name: 'RealmBoard',
  setup() {
    return () => h('div', { class: 'realm-board', 'data-fixture': 'board' }, 'The realm is here.');
  },
});
`;

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function frameOf(page) {
  const element = await page.$('.world-dev__frame');
  const frame = element === null ? null : await element.contentFrame();
  if (!frame) throw new Error('the dev chrome is not showing a world frame');
  return frame;
}

async function shownActions(page) {
  return (await frameOf(page)).evaluate(() =>
    [...document.querySelectorAll('[data-bs-action]')].map((el) =>
      el.getAttribute('data-bs-action'),
    ),
  );
}

async function shownGroups(page) {
  return (await frameOf(page)).evaluate(() =>
    [...document.querySelectorAll('[data-bs-action-group]')].map((el) =>
      el.getAttribute('data-bs-action-group'),
    ),
  );
}

async function levelLabel(page) {
  return (await frameOf(page)).evaluate(
    () => document.querySelector('.action-menu-label')?.textContent?.trim() ?? null,
  );
}

async function announcement(page) {
  return (await frameOf(page)).evaluate(
    () => document.querySelector('[data-bs-menu-announcement]')?.textContent?.trim() ?? '',
  );
}

const CONTROL_NAMES = [
  (control) => control.action,
  (control) => (control.group === null ? null : `group:${control.group}`),
  (control) => (control.back ? 'back' : null),
];

const nameOf = (control) =>
  CONTROL_NAMES.map((name) => name(control)).find((name) => name !== null) ?? control.tag;

async function focused(page) {
  const control = await (await frameOf(page)).evaluate(() => {
    const el = document.activeElement;
    if (el === null || el === document.body) return null;
    return {
      action: el.getAttribute('data-bs-action'),
      group: el.getAttribute('data-bs-action-group'),
      back: el.hasAttribute('data-bs-menu-back'),
      tag: el.tagName.toLowerCase(),
    };
  });
  return control === null ? null : nameOf(control);
}

async function until(read, want, what) {
  const seen = await waitUntil(read, (value) => same(value, want));
  assert(same(seen, want), `${what}: saw ${JSON.stringify(seen)}, wanted ${JSON.stringify(want)}`);
}

async function tabTo(page, target, limit = 25) {
  // WebKit's Tab skips buttons, as Safari's does by default; Option-Tab is how a Safari player reaches them.
  const tab = page.context().browser().browserType().name() === 'webkit' ? 'Alt+Tab' : 'Tab';
  for (let step = 0; step < limit; step += 1) {
    if ((await focused(page)) === target) return;
    await page.keyboard.press(tab);
  }
  assert(
    (await focused(page)) === target,
    `${limit} tabs never reached ${target}; the keyboard stopped on ${await focused(page)}`,
  );
}

async function drive({ launch, hostUrl }) {
  const browser = await launch();
  try {
    // Order matters: the world is durable, and each session inherits what the previous one did to it.
    await theMenuInsideTheCollapsibleBar({ browser, hostUrl });
    await oneSeatWalksTheMenu({ browser, hostUrl });
    await anotherSeatMovesTheLevel({ browser, hostUrl });
    await theMenuOnANarrowScreen({ browser, hostUrl });
  } finally {
    await browser.close();
  }
  return summarise('through the real action panel in a real browser.');
}

async function oneSeatWalksTheMenu({ browser, hostUrl }) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const { sent } = recordWorldFrames(page);
  await page.goto(hostUrl);
  await waitForAction(page, 'construct');
  const sentBeforeNavigating = sent.length;

  await check("a world's declared hierarchy reaches the shared panel", async () => {
    await until(
      () => shownActions(page),
      ['construct', 'closeRegistry'],
      'the top level drew the wrong actions',
    );
    await until(() => shownGroups(page), ['Dump', 'More'], 'the top level drew the wrong groups');
    assert((await levelLabel(page)) === null, 'the top level drew a current-group label');
  });

  await check("a group's screen-reader text is in the page but not on screen", async () => {
    const box = await surfaceOf(page).locator('[data-bs-action-group="Dump"] .sr-only').boundingBox();
    assert(box !== null && box.width <= 1 && box.height <= 1, `the group's screen-reader text took ${JSON.stringify(box)}`);
  });

  await check('a group occupies one button, and its members appear only on opening', async () => {
    await surfaceOf(page).locator('[data-bs-action-group="Dump"]').click();
    await until(() => shownActions(page), ['dumpOre', 'dumpWater'], 'the Dump level');
    await until(() => shownGroups(page), [], 'the Dump level drew a group it should not');
    assert((await levelLabel(page)) === 'Dump', `the level said "${await levelLabel(page)}"`);
  });

  await check('a nested group opens to its own level, and the label says where', async () => {
    await surfaceOf(page).locator('[data-bs-menu-back]').click();
    await surfaceOf(page).locator('[data-bs-action-group="More"]').click();
    await until(() => shownActions(page), ['skipMission', 'readLog'], 'the More level');
    await until(() => shownGroups(page), ['Empire settings'], 'the More level');
    await surfaceOf(page).locator('[data-bs-action-group="Empire settings"]').click();
    await until(() => shownActions(page), ['renamePlanet', 'describeEmpire'], 'the settings level');
    assert(
      (await levelLabel(page)) === 'More / Empire settings',
      `the nested level said "${await levelLabel(page)}"`,
    );
  });

  await check('none of that navigation put a single frame on the socket', () => {
    const during = sent.slice(sentBeforeNavigating);
    assert(
      during.length === 0,
      `navigating the menu sent ${during.length} frame(s): ${during.map((frame) => JSON.stringify(frame)).join(' | ')}`,
    );
  });

  await check('Tab reaches a group button and Enter opens its level', async () => {
    await surfaceOf(page).locator('[data-bs-menu-back]').click();
    await surfaceOf(page).locator('[data-bs-menu-back]').click();
    await until(() => shownGroups(page), ['Dump', 'More'], 'back at the top level');
    await surfaceOf(page).locator('[data-bs-action="construct"]').focus();
    await tabTo(page, 'group:Dump');
    await page.keyboard.press('Enter');
    await until(() => shownActions(page), ['dumpOre', 'dumpWater'], 'Enter did not open Dump');
  });

  await check('opening a level moves focus into it, not onto Back', async () => {
    await until(() => focused(page), 'dumpOre', 'focus after opening a level');
  });

  await check('Escape leaves the level and restores focus to the button that opened it', async () => {
    await page.keyboard.press('Escape');
    await until(() => shownGroups(page), ['Dump', 'More'], 'Escape did not leave the level');
    await until(() => focused(page), 'group:Dump', 'focus after Escape');
  });

  await check('the keyboard walk sent nothing either', () => {
    const during = sent.slice(sentBeforeNavigating);
    assert(during.length === 0, `the keyboard walk sent ${during.length} frame(s)`);
  });

  await check('a grouped leaf starts the real action and the world takes it', async () => {
    await surfaceOf(page).locator('[data-bs-action-group="Dump"]').click();
    await surfaceOf(page).locator('[data-bs-action="dumpOre"]').click();
    await surfaceOf(page).locator('text=/over the side/').first().waitFor({ timeout: 20_000 });
    assert(
      sent.length > sentBeforeNavigating,
      'taking the action sent nothing, so nothing was submitted',
    );
  });

  await check('the panel comes back to the level the action was taken from', async () => {
    await until(() => shownActions(page), ['dumpWater'], 'the level after the action');
    assert((await levelLabel(page)) === 'Dump', `the level said "${await levelLabel(page)}"`);
  });

  await check('emptying the open group lands the player on the top level and says so', async () => {
    await surfaceOf(page).locator('[data-bs-action="dumpWater"]').click();
    await until(() => shownGroups(page), ['More'], 'the top level after Dump emptied');
    assert((await levelLabel(page)) === null, 'the panel stayed inside a group that is gone');
    const said = await announcement(page);
    assert(
      said.includes('Dump') && said.includes('no longer available'),
      `the live region said "${said}"`,
    );
  });

  await check('focus is not stranded when the level goes away underneath it', async () => {
    const at = await focused(page);
    assert(at !== null, 'focus fell to the document body when the group emptied');
  });

  await context.close();
}

async function anotherSeatMovesTheLevel({ browser, hostUrl }) {
  const watcher = await browser.newContext();
  const other = await browser.newContext();
  const page = await watcher.newPage();
  const second = await other.newPage();
  await page.goto(hostUrl);
  await waitForAction(page, 'construct');
  await second.goto(hostUrl);
  await waitForAction(second, 'construct');

  await check('a leaf with a selection walks the ordinary controller', async () => {
    await surfaceOf(page).locator('[data-bs-action-group="More"]').click();
    await surfaceOf(page).locator('[data-bs-action-group="Empire settings"]').click();
    const rename = surfaceOf(page).locator('[data-bs-action="renamePlanet"]');
    const title = (await rename.textContent()).trim();
    assert(/Rename planet for seat [12]/.test(title), 'the menu lost the dynamic action prompt: ' + title);
    await rename.click();
    await surfaceOf(page).locator('.action-config input[type="text"]').waitFor({ timeout: 15_000 });
    assert((await surfaceOf(page).locator('.config-title').textContent()).trim() === title,
      'the open action lost the dynamic action prompt');
  });

  await check('cancelling returns the player to the level they started from', async () => {
    await surfaceOf(page).locator('.action-config .cancel-btn').click();
    await until(
      () => shownActions(page),
      ['renamePlanet', 'describeEmpire'],
      'the level after cancelling',
    );
    assert(
      (await levelLabel(page)) === 'More / Empire settings',
      `the level said "${await levelLabel(page)}"`,
    );
  });

  await check("another seat's action truncates the open level to its surviving parent", async () => {
    await surfaceOf(page).locator('[data-bs-action="renamePlanet"]').focus();
    await surfaceOf(second).locator('[data-bs-action="closeRegistry"]').click();
    await until(() => shownActions(page), ['skipMission', 'readLog'], 'the level seat one was moved to');
    assert((await levelLabel(page)) === 'More', `the level said "${await levelLabel(page)}"`);
    const said = await announcement(page);
    assert(
      said.includes('Empire settings') && said.includes('no longer available'),
      `the live region said "${said}"`,
    );
  });

  await check('the keyboard is left somewhere operable, not on the body', async () => {
    await until(() => focused(page), 'skipMission', 'focus after being moved a level up');
  });

  await watcher.close();
  await other.close();
}

async function theMenuOnANarrowScreen({ browser, hostUrl }) {
  const context = await browser.newContext({ viewport: { width: 360, height: 640 } });
  const page = await context.newPage();
  await page.goto(hostUrl);
  await waitForAction(page, 'construct');

  await check('the menu is usable at 360px: the group button is hittable', async () => {
    const group = surfaceOf(page).locator('[data-bs-action-group="More"]');
    const box = await group.boundingBox();
    assert(box !== null, 'the group button has no box at all on a narrow screen');
    assert(box.width >= 44 && box.height >= 44, `the group button is ${box.width}x${box.height}`);
    await group.click();
    await until(() => shownActions(page), ['skipMission', 'readLog'], 'the More level on a narrow screen');
  });

  await check('nothing in the open level is off-screen or scrolls the page sideways', async () => {
    const overflow = await (await frameOf(page)).evaluate(() => {
      const root = document.scrollingElement;
      const wide = root.scrollWidth > root.clientWidth + 1;
      const outside = [
        ...document.querySelectorAll('[data-bs-action], [data-bs-action-group], [data-bs-menu-back]'),
      ]
        .map((el) => {
          const box = el.getBoundingClientRect();
          return { text: el.textContent.trim().slice(0, 24), left: box.left, right: box.right };
        })
        .filter((box) => box.left < -1 || box.right > root.clientWidth + 1);
      return { wide, outside, width: root.clientWidth };
    });
    assert(!overflow.wide, 'the panel made the page scroll sideways at 360px');
    assert(
      overflow.outside.length === 0,
      `controls sat outside the ${overflow.width}px viewport: ${JSON.stringify(overflow.outside)}`,
    );
  });

  await check('the current-level label and Back are both on screen at 360px', async () => {
    await surfaceOf(page).locator('.action-menu-label').waitFor({ timeout: 10_000 });
    await surfaceOf(page).locator('[data-bs-menu-back]').waitFor({ timeout: 10_000 });
    assert((await levelLabel(page)) === 'More', `the label read "${await levelLabel(page)}"`);
  });

  await context.close();
}

async function theMenuInsideTheCollapsibleBar({ browser, hostUrl }) {
  const context = await browser.newContext({ viewport: { width: 420, height: 720 } });
  const page = await context.newPage();
  await page.goto(hostUrl);
  await waitForAction(page, 'construct');

  const measure = async () => {
    const shot = await (await frameOf(page)).evaluate(() => {
      const box = (el) => {
        const { top, bottom, left, right, width, height } = el.getBoundingClientRect();
        return { top, bottom, left, right, width, height };
      };
      const boxOf = (selector) => {
        const el = document.querySelector(selector);
        return el === null ? null : box(el);
      };
      const bar = document.querySelector('[data-testid="bs-actionbar"]');
      const label = document.querySelector('.action-menu-label');
      return {
        bar: bar === null ? null : box(bar),
        ceiling: bar === null ? Number.NaN : parseFloat(getComputedStyle(bar).maxHeight),
        toggle: boxOf('[data-testid="bs-actionbar-toggle"]'),
        label: label === null ? null : label.textContent.trim(),
        controls: [
          ...document.querySelectorAll(
            '[data-bs-action], [data-bs-action-group], [data-bs-menu-back], .action-menu-label',
          ),
        ].map((el) => ({
          action: el.getAttribute('data-bs-action'),
          group: el.getAttribute('data-bs-action-group'),
          back: el.hasAttribute('data-bs-menu-back'),
          tag: el.tagName.toLowerCase(),
          ...box(el),
        })),
      };
    });
    return { ...shot, controls: shot.controls.map((c) => ({ ...c, what: nameOf(c) })) };
  };

  const collapse = async () => {
    await surfaceOf(page).locator('[data-testid="bs-actionbar-toggle"]').click();
    // One frame for the class, one for the transition-free relayout.
    await page.waitForTimeout(200);
  };

  await surfaceOf(page).locator('[data-bs-action-group="More"]').click();
  await surfaceOf(page).locator('[data-bs-action-group="Empire settings"]').click();
  await until(() => shownActions(page), ['renamePlanet', 'describeEmpire'], 'the settings level');
  await page.waitForTimeout(200);
  const open = await measure();

  await check('an open level lays out inside the restored bar\'s ceiling', () => {
    assert(open.bar !== null, 'there is no action bar in the document');
    assert(
      open.bar.height <= open.ceiling + 0.5,
      `the bar is ${open.bar.height}px against a ${open.ceiling}px ceiling`,
    );
  });

  await check("Back, the label and the level's actions are all drawn", () => {
    const drawn = open.controls.map((control) => control.what);
    const missing = ['back', 'span', 'renamePlanet', 'describeEmpire']
      .filter((one) => !drawn.includes(one));
    assert(
      missing.length === 0,
      `the level did not draw ${missing.join(', ')} (it drew ${drawn.join(', ')})`,
    );
  });

  await check('every control in the level has a box, inside the bar it sits in', () => {
    const boxless = open.controls.filter((one) => one.width <= 0 || one.height <= 0);
    assert(boxless.length === 0, `no box: ${boxless.map((one) => one.what).join(', ')}`);
    const spilled = open.controls.filter(
      (one) => one.left < open.bar.left - 0.5 || one.right > open.bar.right + 0.5,
    );
    assert(
      spilled.length === 0,
      `outside the bar (${open.bar.left}..${open.bar.right}): `
        + spilled.map((one) => `${one.what} at ${one.left}..${one.right}`).join(', '),
    );
  });

  await collapse();
  const down = await measure();

  await check('collapsing with a menu open leaves no orphan menu chrome', () => {
    const drawn = down.controls.map((control) => control.what);
    assert(drawn.length === 0, `the collapsed bar still draws ${drawn.join(', ')}`);
    assert(down.label === null, `the collapsed bar still says the level is "${down.label}"`);
    assert(down.toggle !== null && down.toggle.height >= 24, 'the restore control is not hittable');
    assert(
      down.bar.height < open.bar.height,
      `the bar measured ${down.bar.height}px down and ${open.bar.height}px up`,
    );
  });

  await collapse();
  await until(
    () => shownActions(page),
    ['renamePlanet', 'describeEmpire'],
    'the level after the bar came back',
  );

  await check('restoring the bar puts the player back in the level they left', async () => {
    const restored = await measure();
    assert(
      restored.label === 'More / Empire settings',
      `the restored bar reopened inside "${restored.label}"`,
    );
    await until(
      () => shownActions(page),
      ['renamePlanet', 'describeEmpire'],
      'the level the player was standing in',
    );
  });

  await context.close();
}

await runBrowserRegression(
  {
    script: 'action-menu-browser.mjs',
    engines: ['chromium', 'webkit'],
    fixture: {
      slug: 'action-menu-realm',
      displayName: 'Action Menu Realm',
      gameClass: 'Realm',
      rules: RULES,
      boardFile: 'RealmBoard',
      board: BOARD,
    },
  },
  drive,
);
