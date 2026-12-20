#!/usr/bin/env node
import {
  assert,
  barGeometry,
  check,
  onFreshPage,
  runBrowserRegression,
  summarise,
  surfaceOf,
  turnTheActionPanelOn,
  waitForAction,
  waitUntil,
} from './browser-harness.mjs';

const RULES = `import { Game, Piece, Player, Space } from 'boardsmith';
import type { GameElement, GameOptions } from 'boardsmith';
import type { GameDefinition } from 'boardsmith/session';
import { worldAction } from 'boardsmith/world';

class Ground extends Space<Garden> {}

class Plot extends Space<Garden> {
  tended = 0;
}

class Bed extends Space<Garden> {}

export class Garden extends Game<Garden, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Ground, Plot, Bed]);
  }
}

const GROUND = 'ground';

const tend = worldAction<Garden>('tend')
  .prompt('Tend a plot')
  .needs(() => [GROUND])
  .chooseFrom('plot', {
    prompt: 'Which plot?',
    choices: ({ game }) => game.all(Plot).map((plot) => plot.name!),
  })
  .execute(({ plot }, ctx) => {
    ctx.world.emit(GROUND, { plot }, \`Seat \${ctx.player.seat} tended \${plot as string}.\`);
  });

/**
 * A unit chosen, then a bed handed to the board, under the action prompt given.
 *
 * \`plant\` uses Windup Warfare's wording, where #444 was found: the panel's fit
 * depends on the length of what it says, so the measured case uses the real
 * one. \`muster\` has an action prompt far longer than one line, which must wrap
 * rather than be cut short, since a prompt can carry rules text. It is offered
 * to seat 2 only, so seat 1's resting bar -- which the one-row checks measure
 * -- is not a different bar because of it.
 */
const packPick = (name: string, prompt: string, seat: number) =>
  worldAction<Garden>(name)
    .prompt(prompt)
    .condition({ [\`seat \${seat} only\`]: ({ player }) => player.seat === seat })
    .needs(() => [GROUND])
    .chooseFrom('crop', {
      prompt: 'Which unit?',
      choices: () => ['Scuttlers', 'Rollers'],
    })
    .chooseElement('bed', {
      prompt: 'Choose where the middle of the front row goes',
      elements: ({ game }) => game.all(Bed),
    })
    .execute(({ crop }, ctx) => {
      ctx.world.emit(GROUND, { crop }, \`Seat \${ctx.player.seat} placed \${crop as string}.\`);
    });

const plant = packPick('plant', 'Buy and place a pack', 1);
const muster = packPick(
  'muster',
  'Wind up every soldier in a fresh pack, pay for it from the war chest, and march it onto the field',
  2,
);

export const gameDefinition: GameDefinition = {
  gameClass: Garden,
  gameType: 'collapse-garden',
  displayName: 'Collapse Garden',
  world: {
    maxPlayers: 2,
    genesis: (game) => {
      const ground = game.create(Ground, 'ground');
      for (let i = 1; i <= 9; i++) ground.create(Plot, \`plot-\${i}\`);
      // More than the panel lists (MAX_FLAT_CHOICE_CANDIDATES), so the pick
      // goes to the board.
      for (let i = 1; i <= 30; i++) ground.create(Bed, \`bed-\${i}\`);
      return { [GROUND]: ground as GameElement };
    },
    view: () => [GROUND],
    actions: [tend, plant, muster, worldAction('leave').needs(() => []).execute(() => {})],
    vacate: 'leave',
  },
};
`;

const BOARD = `import { defineComponent, h } from 'vue';
import { anchorAttrs, candidateAttrs, useBoardInteraction } from 'boardsmith/ui';

export default defineComponent({
  name: 'GardenBoard',
  props: {
    actionController: { type: Object, required: true },
  },
  setup(props) {
    const controller = props.actionController as { start(name: string, options?: Record<string, unknown>): Promise<unknown> };
    const board = useBoardInteraction();
    return () =>
      h('div', {
        'data-fixture': 'garden',
        style: 'width: 900px; height: 1600px; background: linear-gradient(#dfe7d8, #b7c9a8);',
      }, [
        'garden',
        h('button', {
          'data-fixture': 'start-tend',
          style: 'display: block; margin: 40px;',
          onClick: () => void controller.start('tend', {}),
        }, 'Tend from the board'),
        ...board.validElements.map(({ ref }) => h('button', { ...anchorAttrs(ref), ...candidateAttrs(board.candidateLabel(ref)) })),
      ]);
  },
});
`;

async function measure(page) {
  return page.frameLocator('.world-dev__frame').locator('body').evaluate(async () => {
    // Two frames: the bar's ResizeObserver sets --bsg-bar-clearance on the next rendering step.
    await new Promise((frame) => requestAnimationFrame(() => requestAnimationFrame(frame)));
    const box = (selector) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const { top, bottom, left, right, width, height } = el.getBoundingClientRect();
      return { top, bottom, left, right, width, height };
    };
    const region = document.querySelector('[data-testid="bs-board"]');
    const probe = document.createElement('div');
    probe.style.cssText = 'position: absolute; height: var(--bsg-panel-overlap);';
    region?.append(probe);
    const overlap = probe.getBoundingClientRect().height;
    probe.remove();
    const zoomProbe = document.createElement('div');
    zoomProbe.style.cssText = 'position: absolute; zoom: 0.5; --board-zoom: 0.5; height: calc(var(--bsg-panel-overlap) / var(--board-zoom));';
    document.querySelector('.game-shell__zoom-container')?.append(zoomProbe);
    const zoomedOverlap = zoomProbe.getBoundingClientRect().height;
    zoomProbe.remove();
    return {
      overlap,
      zoomedOverlap,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      bar: box('[data-testid="bs-actionbar"]'),
      close: box('[data-testid="bs-actionbar-close"]'),
      footer: box('.side-footer'),
      choice: box('.action-config .choice-btn'),
      region: region ? (() => {
        const cs = getComputedStyle(region);
        const top = region.getBoundingClientRect().top + region.clientTop + parseFloat(cs.paddingTop);
        const height = region.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
        const width = region.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
        return { width, height, bottom: top + height, scrollTop: region.scrollTop };
      })() : null,
    };
  });
}

function assertOverlap(shot, where) {
  const reach = shot.region.bottom - Math.min(shot.bar.top, shot.close?.top ?? Infinity);
  assert(Math.abs(shot.overlap - reach) <= 0.5,
    `${where}: --bsg-panel-overlap is ${shot.overlap}px, but the bar reaches ${reach}px above the board region`);
  assert(Math.abs(shot.zoomedOverlap - shot.overlap) <= 0.5,
    `${where}: inside a board at zoom 0.5, --bsg-panel-overlap divided by the zoom renders ${shot.zoomedOverlap}px, not ${shot.overlap}px`);
}

function assertNoBottomChrome(shot, where) {
  assert(shot.bar === null, `${where}: the Action Panel is in the page while OFF`);
  assert(shot.overlap === 0, `${where}: --bsg-panel-overlap is ${shot.overlap}px with no bar`);
  assert(Math.abs(shot.region.bottom - shot.viewport.height) <= 0.5,
    `${where}: the board region's content box ends at ${shot.region.bottom} in a ${shot.viewport.height}px frame, so something still takes room at the bottom`);
}

const ONE_ROW = 44 + 2 * 9;

async function drive({ launch, hostUrl }) {
  const browser = await launch();

  const VIEWPORTS = [
    { name: 'desktop 1280x800', viewport: { width: 1280, height: 800 } },
    { name: 'phone 375x667', viewport: { width: 375, height: 667 } },
  ];

  try {
    for (const { name, viewport } of VIEWPORTS) {
      await onFreshPage(browser, hostUrl, { viewport }, (page) => surfaceOf(page).locator('[data-fixture="start-tend"]').waitFor(), async (page, surface) => {
        const off = await measure(page);
        await check(`${name}: a custom board starts with the Action Panel OFF and no bottom chrome`, () => {
          assertNoBottomChrome(off, name);
        });

        await turnTheActionPanelOn(surface);
        const on = await measure(page);
        await check(`${name}: Actions turns the panel ON, docked at the foot of the board`, () => {
          assert(on.bar !== null, 'the bar is not in the page');
          assert(Math.abs(on.bar.bottom - on.viewport.height) <= 0.5, `the bar ends at ${on.bar.bottom} in a ${on.viewport.height}px frame`);
          assert(on.region.bottom >= on.bar.top - 0.5, `the board region ends at ${on.region.bottom}, short of the bar's top at ${on.bar.top}`);
          assert(on.close !== null && on.close.width >= 24 && on.close.height >= 24, `the close button is ${JSON.stringify(on.close)}, under a 24px target`);
          assert(on.close.bottom <= on.bar.top + 0.5, `the close button reaches ${on.close.bottom}, into the bar that starts at ${on.bar.top}`);
          assertOverlap(on, `${name} ON`);
        });
        if (on.footer !== null) {
          await check(`${name}: the open panel leaves the sidebar's footer, with Actions in it, uncovered`, () => {
            assert(on.bar.left >= on.footer.right - 0.5, `the bar starts at x ${on.bar.left}, over the footer that ends at ${on.footer.right}`);
          });
        }

        await surface.locator('[data-testid="bs-actionbar-close"]').click();
        await surface.locator('#bs-actionbar').waitFor({ state: 'detached' });
        await check(`${name}: X turns it OFF again, giving the board back its room`, async () => {
          assertNoBottomChrome(await measure(page), `${name} closed`);
        });

        await surface.locator('[data-fixture="start-tend"]').click();
        const asked = await waitUntil(() => measure(page), (shot) => shot.choice !== null && shot.choice.height > 0, 5_000);
        await check(`${name}: a question the board does not answer brings the panel up by itself, with no X to close it`, () => {
          assert(asked.choice !== null && asked.choice.height > 0, 'the plot choices are not on screen');
          assert(asked.close === null, 'the panel offers X while only it can answer');
          assertOverlap(asked, `${name} held open`);
        });
        await surface.locator('.action-config .cancel-btn').click();
        await surface.locator('#bs-actionbar').waitFor({ state: 'detached' });
        await check(`${name}: the panel goes away once the question ends, as the player left it`, async () => {
          assertNoBottomChrome(await measure(page), `${name} after the question`);
        });
      });
    }

    for (const viewport of [{ width: 1440, height: 900 }, { width: 844, height: 390 }]) {
      await oneRowReserve(browser, hostUrl, viewport);
    }

    for (const viewport of [{ width: 375, height: 812 }, { width: 844, height: 390 }]) {
      for (const colorScheme of ['light', 'dark']) {
        await pickAfterAChoice(browser, hostUrl, viewport, colorScheme);
      }
    }
  } finally {
    await browser.close();
  }

  return summarise('measured on screen in a real browser at both widths.');
}

async function panelOn(page) {
  await surfaceOf(page).locator('[data-fixture="start-tend"]').waitFor();
  await turnTheActionPanelOn(surfaceOf(page));
  await waitForAction(page, 'tend');
}

async function musterAsSeat2(page, surface) {
  await page.locator('[data-testid="world-seat-switcher"]').click();
  await page.locator('[data-testid="world-take-seat"][data-seat="2"]').click();
  await surface.locator('[data-bs-action="muster"]').click();
  await surface.locator('.action-config .choice-btn', { hasText: 'Scuttlers' }).click();
  await surface.locator('.board-handoff-btn').waitFor({ timeout: 15_000 });
}

async function oneRowReserve(browser, hostUrl, viewport) {
  const size = `${viewport.width}x${viewport.height}`;
  await onFreshPage(browser, hostUrl, { viewport }, panelOn, async (page, surface) => {
    const rest = await measure(page);
    await check(`${size}: the board is fitted exactly above a one-row bar, not under it and not short of it (#1517)`, () => {
      assert(rest.bar.height <= ONE_ROW + 1, `the bar at rest is ${rest.bar.height}px tall, more than one row, so this proves nothing`);
      assert(Math.abs(rest.region.bottom - rest.bar.top) <= 0.5,
        `the board region's content box ends at ${rest.region.bottom} and the one-row bar's top is at ${rest.bar.top}`);
      assertOverlap(rest, `${size} at rest`);
    });

    if (viewport.height > 600) await check(`${size}: the board keeps its size with a one-row bar and a taller bar (#1517)`, async () => {
      await musterAsSeat2(page, surface);
      const pick = await measure(page);
      assert(pick.bar.height > ONE_ROW + 1, `the bar during the pick is ${pick.bar.height}px tall, one row, so this proves nothing`);
      assertOverlap(pick, `${size} wrapped`);
      assert(pick.region.width === rest.region.width && pick.region.height === rest.region.height,
        `the board region is ${pick.region.width}x${pick.region.height} with the bar taller and ` +
        `${rest.region.width}x${rest.region.height} with one row`);
    });
  });
}

const PICK_PARTS = [
  '.config-title',
  '.selected-value',
  '.selection-input > .selection-prompt',
  '.board-handoff-btn',
];

async function pickAfterAChoice(browser, hostUrl, viewport, colorScheme) {
  const size = `${viewport.width}x${viewport.height} ${colorScheme}`;
  await onFreshPage(browser, hostUrl, { viewport, colorScheme }, panelOn, async (page, surface) => {
    await check(`${size}: an element pick after an earlier choice sits inside the cap, without scrolling or resizing the board`, async () => {
      const atRest = await barGeometry(surface);
      await surface.locator('[data-bs-action="plant"]').click();
      await surface.locator('.action-config .choice-btn', { hasText: 'Scuttlers' }).click();
      await surface.locator('.board-handoff-btn').waitFor({ timeout: 15_000 });
      const bar = await barGeometry(surface, PICK_PARTS);
      assert(bar.top >= bar.strip - 1, `the bar's top is at ${bar.top}, above the strip at ${bar.strip}`);
      assert(!bar.scrolls, `the bar scrolls during the pick (${bar.height}px tall): it does not fit the strip`);
      assert(bar.regionHeight === atRest.regionHeight,
        `the board region is ${bar.regionHeight}px tall during the pick and ${atRest.regionHeight}px at rest`);
      assert(bar.outside.length === 0, `not in view inside the bar: ${bar.outside.join(', ')}`);
      assert(bar.clipped.length === 0, `cut off sideways: ${bar.clipped.join(', ')}`);
      await surface.locator('.action-config .cancel-btn').click();
      await surface.locator('.action-config').waitFor({ state: 'detached', timeout: 10_000 });
    });

    await check(`${size}: a long action prompt wraps whole, and the handoff stays reachable`, async () => {
      await musterAsSeat2(page, surface);
      const handoff = surface.locator('.board-handoff-btn');
      const bar = await barGeometry(surface, PICK_PARTS);
      assert(bar.top >= bar.strip - 1, `the bar's top is at ${bar.top}, above the strip at ${bar.strip}`);
      assert(bar.clipped.length === 0, `cut off sideways: ${bar.clipped.join(', ')}`);
      await handoff.scrollIntoViewIfNeeded();
      const scrolled = await barGeometry(surface, ['.board-handoff-btn']);
      assert(scrolled.outside.length === 0, 'the board handoff cannot be scrolled into view inside the bar');
    });
  });
}

await runBrowserRegression(
  {
    script: 'action-panel-browser.mjs',
    engines: ['chromium', 'webkit'],
    actionPanel: 'never chosen',
    fixture: {
      slug: 'collapse-garden',
      displayName: 'Collapse Garden',
      gameClass: 'Garden',
      rules: RULES,
      boardFile: 'GardenBoard',
      board: BOARD,
    },
  },
  drive,
);
