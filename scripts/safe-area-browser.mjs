#!/usr/bin/env node
import { assert, check, runBrowserRegression, setPhoneMenu, settle, step, summarise, waitUntil } from './browser-harness.mjs';

const ACTIONS = `import { Action, type ActionDefinition } from 'boardsmith';
import type { TableFixtureGame } from './game.js';
import { Card } from './elements.js';

export function createDrawAction(): ActionDefinition {
  return Action.create<TableFixtureGame>('draw')
    .prompt('Draw a card from the deck')
    .help('Take the top card of the deck into your hand.')
    .execute((args, ctx) => {
      ctx.game.deck.first(Card)?.putInto(ctx.player.hand);
      return { success: true };
    });
}

export function createPlayAction(): ActionDefinition {
  return Action.create<TableFixtureGame>('play')
    .prompt('Play a card from your hand')
    .help('Score a card from your hand.')
    .chooseFrom('card', {
      prompt: 'Select a card to play',
      choices: (ctx) => [...ctx.player.hand.all(Card)],
    })
    .chooseFrom('side', {
      prompt: 'Select a side to play it on',
      choices: () => ['left', 'right'],
    })
    .execute(({ card }, ctx) => {
      ctx.player.score += card.points;
      card.remove();
      return { success: true };
    });
}
`;

const FLOW = `import { loop, eachPlayer, actionStep, type FlowDefinition } from 'boardsmith';
import type { TableFixtureGame } from './game.js';

export function createGameFlow(): FlowDefinition<TableFixtureGame> {
  return {
    root: loop({
      name: 'game-loop',
      maxIterations: 100,
      do: eachPlayer({ name: 'player-turns', do: actionStep({ name: 'turn', actions: ['draw', 'play'] }) }),
    }),
  };
}
`;

async function openTable(page, hostUrl) {
  await page.goto(hostUrl);
  await page.locator('.dev-host__frame').waitFor({ timeout: 60_000 });
  const frame = page.frameLocator('.dev-host__frame');
  await frame.locator('button[aria-label="Help for Draw a card from the deck"]').waitFor({ timeout: 60_000 });
  return frame;
}

const PHONES = [
  { viewport: { width: 390, height: 844 }, page: { top: 47, right: 0, bottom: 34, left: 0 } },
  { viewport: { width: 844, height: 390 }, page: { top: 0, right: 47, bottom: 21, left: 47 } },
];

const SIDES = ['top', 'right', 'bottom', 'left'];

const CONTROLS = 'button, a[href], input, select, textarea, [role="button"], [tabindex]:not([tabindex="-1"])';

function taps(frame, insets) {
  return frame.locator('body').evaluate((body, { insets, controls }) => {
    const doc = body.ownerDocument;
    const width = doc.documentElement.clientWidth;
    const height = doc.documentElement.clientHeight;
    const name = (el) => (el ? `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}` : 'nothing');
    const half = 21.5;
    const within = (value, low, high) => Math.min(Math.max(value, low + half + 0.5), high - half - 0.5);
    const centre = (box) => [(box.left + box.right) / 2, (box.top + box.bottom) / 2];
    const inInset = (x, y) => y < insets.top || y > height - insets.bottom || x < insets.left || x > width - insets.right;

    const inInsets = new Map();
    for (let y = 0.5; y < height; y += 4) {
      for (let x = 0.5; x < width; x += 4) {
        const control = inInset(x, y) ? doc.elementFromPoint(x, y)?.closest(controls) : null;
        if (control && !inInsets.has(control)) inInsets.set(control, `${name(control)} at ${Math.round(x)},${Math.round(y)}`);
      }
    }

    const missed = (el, box) => {
      const [cx, cy] = centre(box);
      const x = within(cx, insets.left, width - insets.right);
      const y = within(cy, insets.top, height - insets.bottom);
      return [[x, y], [x - half, y], [x + half, y], [x, y - half], [x, y + half]]
        .filter(([px, py]) => px < box.left || px > box.right || py < box.top || py > box.bottom)
        .map(([px, py]) => doc.elementFromPoint(px, py))
        .filter((hit) => !el.contains(hit));
    };
    const board = doc.querySelector('.game-shell__zoom-container');
    const small = [...doc.querySelectorAll(controls)]
      .filter((el) => el.checkVisibility() && !board.contains(el))
      .map((el) => ({ el, box: el.getBoundingClientRect() }))
      .filter(({ el, box }) => el.contains(doc.elementFromPoint(...centre(box))))
      .map(({ el, box }) => ({ el, box, misses: missed(el, box) }))
      .filter(({ misses }) => misses.length > 0)
      .map(({ el, box, misses }) => `${name(el)} (${Math.round(box.width)}x${Math.round(box.height)}, a tap beside it lands on ${misses.map(name).join(', ')})`);
    return { inInsets: [...inInsets.values()], small };
  }, { insets, controls: CONTROLS });
}

async function checkTaps(frame, insets, state, size) {
  const found = await step(`measuring the taps with ${state} at ${size}`, async () => {
    await settle(frame);
    return taps(frame, insets);
  });
  await check(`no control sits inside an inset with ${state} at ${size}`, () => {
    assert(found.inInsets.length === 0, `inside ${JSON.stringify(insets)}: ${found.inInsets.join('; ')}`);
  });
  await check(`every shell control takes a 44px tap with ${state} at ${size}`, () => {
    assert(found.small.length === 0, `smaller than 44px: ${found.small.join('; ')}`);
  });
}

function overFrame(page, insets) {
  return page.locator('.dev-host__frame').evaluate((frame, insets) => {
    const box = frame.getBoundingClientRect();
    const gaps = { top: box.top, right: innerWidth - box.right, bottom: innerHeight - box.bottom, left: box.left };
    return Object.fromEntries(Object.entries(insets).map(([side, inset]) => [side, Math.max(0, inset - gaps[side])]));
  }, insets);
}

function shellInsets(frame) {
  return frame.locator('body').evaluate((body, sides) => {
    const root = getComputedStyle(body.ownerDocument.documentElement);
    return Object.fromEntries(sides.map((side) => [side, parseFloat(root.getPropertyValue(`--bsg-safe-${side}`))]));
  }, SIDES);
}

async function inState(frame, insets, size, state, { open, also, close }) {
  await step(`opening ${state} at ${size}`, open);
  await checkTaps(frame, insets, state, size);
  await also?.();
  await step(`closing ${state} at ${size}`, close);
}

await runBrowserRegression({ script: 'safe-area-browser.mjs', engines: ['chromium', 'webkit'], table: { files: { 'src/rules/actions.ts': ACTIONS, 'src/rules/flow.ts': FLOW } } }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  let player;
  try {
    for (const { viewport, page: notch } of PHONES) {
      const size = `${viewport.width}x${viewport.height}`;
      // One seat throughout: a later page reclaims the first page's client id; held the other way up first.
      const turned = { width: viewport.height, height: viewport.width };
      const context = await step(`opening a phone the other way up from ${size}`, () => browser.newContext({ viewport: turned, hasTouch: true, isMobile: true, reducedMotion: 'reduce', storageState: player }));
      try {
        const { page, frame } = await step(`opening the table held the other way up from ${size}`, async () => {
          const page = await context.newPage();
          const frame = await openTable(page, hostUrl);
          player ??= await context.storageState();
          return { page, frame };
        });

        const insets = await step(`turning the phone to ${size}`, async () => {
          await page.addStyleTag({ content: `.bsg-safe-area-probe { padding: ${notch.top}px ${notch.right}px ${notch.bottom}px ${notch.left}px !important; }` });
          await page.setViewportSize(viewport);
          return overFrame(page, notch);
        });
        await check(`the dev host sends the frame its safe areas, and the shell takes them, at ${size}: ${JSON.stringify(insets)}`, async () => {
          assert(SIDES.some((side) => insets[side] > 0), `the page's insets ${JSON.stringify(notch)} reach nowhere over the frame, so nothing is tested`);
          const read = await waitUntil(() => shellInsets(frame), (read) => SIDES.every((side) => read[side] === insets[side]));
          assert(SIDES.every((side) => read[side] === insets[side]), `the shell resolved ${JSON.stringify(read)}, not ${JSON.stringify(insets)}`);
        });
        await check(`what keeps clear of the action bar is told its height with the bottom inset at ${size}`, async () => {
          // The clearance follows the bar through a ResizeObserver and a render, a frame or more later (#1670).
          const { bar, clearance } = await waitUntil(
            () => frame.locator('[data-testid="bs-actionbar"]').evaluate((el) => ({
              bar: el.getBoundingClientRect().height,
              clearance: parseFloat(el.ownerDocument.querySelector('.board-viewport').style.getPropertyValue('--bsg-bar-clearance')),
            })),
            ({ bar, clearance }) => Math.abs(bar - clearance) < 0.5,
          );
          assert(Math.abs(bar - clearance) < 0.5, `--bsg-bar-clearance is ${clearance}px, but the bar is ${bar}px tall`);
        });

        await checkTaps(frame, insets, 'the action bar up', size);
        await inState(frame, insets, size, 'the controls menu open', {
          open: async () => {
            // A host page without the dev host's `* { box-sizing: border-box }`, so the menu's own CSS must size it (#1710).
            await frame.locator('head').evaluate((head) => head.append(Object.assign(head.ownerDocument.createElement('style'), { textContent: '.menu { box-sizing: content-box; }' })));
            await setPhoneMenu(frame, true);
            await frame.locator('.menubtn').click();
            await frame.locator('.menu').waitFor();
          },
          also: () => check(`the controls menu fits inside the safe areas at ${size}`, async () => {
            const { box, width, height } = await frame.locator('.menu').evaluate((el) => ({
              box: el.getBoundingClientRect().toJSON(),
              width: el.ownerDocument.documentElement.clientWidth,
              height: el.ownerDocument.documentElement.clientHeight,
            }));
            const inside = box.top >= insets.top && box.left >= insets.left && box.bottom <= height - insets.bottom && box.right <= width - insets.right;
            assert(inside, `the menu spans ${Math.round(box.left)},${Math.round(box.top)} to ${Math.round(box.right)},${Math.round(box.bottom)} in a ${width}x${height} frame with insets ${JSON.stringify(insets)}`);
          }),
          close: async () => {
            await page.keyboard.press('Escape');
            await frame.locator('.menu').waitFor({ state: 'detached' });
            await setPhoneMenu(frame, false);
          },
        });
        await inState(frame, insets, size, 'a pick made in an open action', {
          open: async () => {
            await frame.locator('.action-btn[data-bs-action="play"]').click();
            await frame.locator('[data-testid="bs-actionbar"] .choice-btn').first().click();
            await frame.locator('.clear-selection-btn').waitFor();
          },
          close: async () => {
            await frame.locator('.cancel-btn').click();
            await frame.locator('.action-config').waitFor({ state: 'detached' });
          },
        });
        if (viewport.width < 640) {
          await inState(frame, insets, size, 'the phone strip expanded', {
            open: async () => {
              await frame.locator('.mobile-strip__toggle').click();
              await frame.locator('.sidebar.mobile-expanded .side-scroll').waitFor();
            },
            close: async () => {
              await frame.locator('.mobile-strip__toggle').click();
              await frame.locator('.sidebar.mobile-expanded').waitFor({ state: 'detached' });
            },
          });
        }
        await inState(frame, insets, size, 'the action bar put down', {
          open: async () => {
            await frame.locator('.bar-edge').click();
            await frame.locator('.actionbar.collapsed').waitFor();
          },
          close: async () => {
            await frame.locator('.bar-edge').click();
            await frame.locator('.actionbar.collapsed').waitFor({ state: 'detached' });
          },
        });
      } finally {
        await step(`closing the phone at ${size}`, () => context.close());
      }
    }
  } finally {
    await step('closing the browser', () => browser.close());
  }
  return summarise('for the safe areas and touch target sizes');
});
