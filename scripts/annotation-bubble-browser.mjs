#!/usr/bin/env node
import { assert, check, playTableSampleToTheEnd, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

const EDGE_MARGIN = 8;

const TEXT = 'This bubble is long enough to need shifting back inside the screen, so its caret must move to keep pointing here.';

const TARGETS = [
  { name: 'edge-left', side: 'the left edge', caret: 'top' },
  { name: 'edge-right', side: 'the right edge', caret: 'top' },
  { name: 'edge-bottom', side: 'the bottom', caret: 'bottom' },
];

const MODAL_ANNOTATION = { text: 'Inside the modal.', target: { kind: 'element', ref: { name: 'in-modal' } } };

const RULES = `export { TableFixtureGame, TableFixturePlayer } from './game.js';
export * from './elements.js';
export * from './actions.js';
export { createGameFlow } from './flow.js';

import { TableFixtureGame } from './game.js';

export const gameDefinition = {
  gameClass: TableFixtureGame,
  gameType: 'table-fixture',
  displayName: 'Table Fixture',
  minPlayers: 2,
  maxPlayers: 4,
  bot: {},
  tutorial: {
    learnerSeat: 1,
    steps: [{
      id: 'edges',
      // Every move passes, and the step never advances, so the game can be played to its end under it (#1346).
      gate: { anyMove: () => true },
      content: ${JSON.stringify([...TARGETS.map(({ name }) => ({ text: TEXT, target: { kind: 'element', ref: { name } } })), MODAL_ANNOTATION])},
    }],
  },
};
`;

const EDGES_BOARD = `<template>
  <Teleport to="body">
    <div class="edge" data-bs-el-name="edge-left" style="left: 0; top: 15%"></div>
    <div class="edge" data-bs-el-name="edge-right" style="right: 0; top: 40%"></div>
    <div class="edge" data-bs-el-name="edge-bottom" style="left: calc(50% - 24px); bottom: 0"></div>
  </Teleport>
</template>

<style>
.edge { position: fixed; width: 48px; height: 32px; background: rebeccapurple; }
</style>
`;

const UIS = `import { defineGameUIs, defaultUI } from 'boardsmith/ui';
import Edges from './components/Edges.vue';

export default defineGameUIs({ Edges: defaultUI(Edges) });
`;

function measure(frame) {
  return frame.locator('body').evaluate((body, names) => {
    const doc = body.ownerDocument;
    const layer = doc.querySelector('.bsg-annotation-layer');
    if (!layer) return null;
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, centre: r.left + r.width / 2 };
    };
    const bubbles = [...layer.querySelectorAll('.bsg-board-message__content--annotation')];
    return {
      frameWidth: doc.defaultView.innerWidth,
      layer: { ...box(layer), width: layer.clientWidth },
      shown: names.map((name, i) => {
        const caret = bubbles[i]?.querySelector('.bsg-board-message__caret');
        const target = doc.querySelector(`[data-bs-el-name="${name}"]`);
        const r = bubbles[i]?.getBoundingClientRect();
        const points = r ? [[r.left + 6, r.top + 6], [r.right - 6, r.top + 6], [r.left + 6, r.bottom - 6], [r.right - 6, r.bottom - 6], [r.left + r.width / 2, r.top + r.height / 2]] : [];
        const cover = points.map(([x, y]) => doc.elementFromPoint(x, y)).find((el) => el && !bubbles[i].contains(el));
        return {
          coveredBy: cover ? `${cover.tagName}.${cover.className}` : null,
          target: target ? box(target) : null,
          bubble: bubbles[i] ? box(bubbles[i]) : null,
          caret: caret ? { ...box(caret), side: caret.className.match(/caret--(\w+)/)?.[1] } : null,
        };
      }),
    };
  }, TARGETS.map(({ name }) => name));
}

function misses(seen, i) {
  const { target, bubble, caret } = seen.shown[i];
  if (!target) return [`the board shows no target named ${TARGETS[i].name}`];
  if (!bubble || !caret) return ['no bubble with a caret is shown'];
  const minLeft = seen.layer.left + EDGE_MARGIN;
  const maxRight = seen.layer.left + seen.layer.width - EDGE_MARGIN;
  const want = TARGETS[i].caret;
  const tipClear = want === 'top' ? caret.top >= target.bottom - 0.5 : caret.bottom <= target.top + 0.5;
  return [
    [bubble.left >= minLeft - 0.5, `its left edge is at ${bubble.left.toFixed(1)}px, inside the ${minLeft}px margin`],
    [bubble.right <= maxRight + 0.5, `its right edge is at ${bubble.right.toFixed(1)}px, past the ${maxRight}px margin`],
    [Math.abs(caret.centre - target.centre) <= 1, `its caret is at x=${caret.centre.toFixed(1)}px, the target's centre at x=${target.centre.toFixed(1)}px`],
    [caret.side === want, `its caret is on its ${caret.side} side, not its ${want} side`],
    [tipClear, want === 'top'
      ? `its caret's tip (y=${caret.top.toFixed(1)}) is not below the target (bottom y=${target.bottom.toFixed(1)})`
      : `its caret's tip (y=${caret.bottom.toFixed(1)}) is not above the target (top y=${target.top.toFixed(1)})`],
  ].filter(([ok]) => !ok).map(([, why]) => why);
}

function topmost(frame) {
  return frame.locator('body').evaluate((body) => {
    const doc = body.ownerDocument;
    // The game-over card makes the page inert, and hit testing skips inert elements, so lift it while probing.
    const inert = [...doc.querySelectorAll('[inert]')];
    for (const el of inert) el.removeAttribute('inert');
    const onTop = (el, down = 0.5) => {
      if (!el) return 'nothing (it is not shown)';
      const r = el.getBoundingClientRect();
      const top = doc.elementFromPoint(r.left + r.width / 2, r.top + r.height * down);
      return top && el.contains(top) ? 'itself' : `${top?.tagName}.${top?.className}`;
    };
    const placement = (bubble, modal) => {
      const box = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      };
      const [b, m] = [box(bubble), box(modal)];
      const [x, y] = b ? [(b.left + b.right) / 2, (b.top + b.bottom) / 2] : [];
      return { boxes: { board: b, modal: m }, boardInModal: Boolean(b && m && x >= m.left && x < m.right && y >= m.top && y < m.bottom) };
    };
    const bubbles = doc.querySelectorAll('.bsg-annotation-layer .bsg-board-message__content--annotation');
    const seen = {
      bubble: onTop(bubbles[3]),
      board: onTop(bubbles[1]),
      bar: onTop(doc.querySelector('[data-testid="bs-actionbar"]')),
      rings: doc.querySelectorAll('.bsg-tutorial-ring').length,
      ...placement(bubbles[1], doc.querySelector('.test-modal')),
    };
    for (const el of inert) el.setAttribute('inert', '');
    return seen;
  });
}

function assertUnderModal(seen) {
  const boxes = `the bubble's box is ${JSON.stringify(seen.boxes.board)}, the modal's ${JSON.stringify(seen.boxes.modal)}`;
  assert(seen.boardInModal, `the middle of the right edge's bubble never came inside the modal's box: ${boxes}`);
  assert(seen.board === 'DIV.test-modal', `the middle of the right edge's bubble shows ${seen.board}, not the modal, though it is inside the modal's box: ${boxes}`);
}

// Watches the shut Debug drawer every frame until it rests off the right of a widened page, noting each frame it shows on screen.
function watchShutDrawer(frame) {
  return frame.locator('.debug-drawer').evaluate((drawer) => {
    const win = drawer.ownerDocument.defaultView;
    win.__shutDrawer = new Promise((done) => {
      const shown = [];
      const look = () => {
        const box = drawer.getBoundingClientRect();
        const resting = drawer.getAnimations().length === 0 && box.left >= win.innerWidth;
        if (win.getComputedStyle(drawer).visibility !== 'hidden' && box.left < win.innerWidth && box.top < win.innerHeight) shown.push(`${Math.round(box.left)},${Math.round(box.top)}`);
        if (resting) done(shown);
        else win.requestAnimationFrame(look);
      };
      win.requestAnimationFrame(look);
    });
  });
}

function remeasure(frame) {
  return frame.locator('[data-testid="bs-board"]').evaluate((region) => region.dispatchEvent(new Event('scroll')));
}

const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];

await runBrowserRegression(
  {
    script: 'annotation-bubble-browser.mjs',
    engines: ['chromium', 'webkit'],
    table: { files: { 'src/rules/index.ts': RULES, 'src/ui/uis.ts': UIS, 'src/ui/components/Edges.vue': EDGES_BOARD }, devFlags: ['--tutorial'] },
  },
  async ({ launch, hostUrl }) => {
    const browser = await launch();
    try {
      // One page throughout: the dev host gives seat 1 to the first browser only.
      const page = await browser.newPage({ viewport: VIEWPORTS[0] });
      await page.goto(hostUrl);
      await page.locator('.dev-host__frame').waitFor({ timeout: 60_000 });
      const frame = page.frameLocator('.dev-host__frame');
      await frame.locator('[data-bs-el-name="edge-left"]').waitFor({ timeout: 60_000 });

      for (const viewport of VIEWPORTS) {
        await page.setViewportSize(viewport);
        const seen = await waitUntil(
          () => measure(frame),
          (now) => now !== null && now.frameWidth <= viewport.width
            && TARGETS.every((_, i) => misses(now, i).length === 0 && now.shown[i].coveredBy === null),
        );
        for (const [i, { side }] of TARGETS.entries()) {
          await check(`the bubble for a target at ${side} stays 8px inside the layer and points at it at ${viewport.width}px`, async () => {
            assert(seen !== null, 'the tutorial never showed its annotation layer');
            const found = misses(seen, i);
            assert(found.length === 0, found.join('; '));
          });
          await check(`the bubble for a target at ${side} is drawn above the action bar and the rest of the shell at ${viewport.width}px (#1341)`, async () => {
            assert(seen !== null, 'the tutorial never showed its annotation layer');
            const { coveredBy } = seen.shown[i];
            assert(coveredBy === null, `part of the bubble is covered by ${coveredBy}`);
          });
        }
      }

      await watchShutDrawer(frame);
      await page.setViewportSize(VIEWPORTS[0]);
      const shutDrawerShown = await frame.locator('body').evaluate((body) => body.ownerDocument.defaultView.__shutDrawer);
      await check('the shut Debug panel stays out of sight as the page widens past the phone breakpoint', async () => {
        assert(shutDrawerShown.length === 0, `the shut drawer crossed the game at ${shutDrawerShown.join(' ')}`);
      });
      await frame.locator('#bs-game-modal').evaluate((host) => {
        const modal = host.ownerDocument.createElement('div');
        modal.className = 'test-modal';
        modal.style.cssText = 'position: absolute; inset: 0; background: teal';
        host.append(modal);
      });
      const underModal = await waitUntil(
        () => topmost(frame),
        (now) => now.bubble === 'DIV.test-modal' && now.bar === 'itself' && now.boardInModal,
      );
      await check('a bubble about the board is drawn under an open game modal (#1346)', async () => {
        assert(underModal.bubble === 'DIV.test-modal', `the middle of the bubble shows ${underModal.bubble}, not the modal`);
        assertUnderModal(underModal);
      });
      await check('the action bar is drawn above an open game modal (#1346)', async () => {
        assert(underModal.bar === 'itself', `the middle of the action bar shows ${underModal.bar}`);
      });

      await frame.locator('.test-modal').evaluate((modal) => {
        modal.innerHTML = '<div data-bs-el-name="in-modal" style="position: absolute; left: 40%; top: 30%; width: 60px; height: 40px; background: gold"></div>';
      });
      await remeasure(frame);
      const inModal = await waitUntil(() => topmost(frame), (now) => now.bubble === 'itself' && now.rings === 4 && now.boardInModal);
      await check('a target inside an open game modal gets its ring and a bubble drawn above the modal (#1346)', async () => {
        assert(inModal.rings === 4, `${inModal.rings} rings show, not one for each of the 4 targets`);
        assert(inModal.bubble === 'itself', `the middle of the bubble shows ${inModal.bubble}`);
      });
      await check('a bubble about the board stays under the modal while another target is inside it (#1346)', async () => {
        assertUnderModal(inModal);
      });

      await frame.locator('.test-modal').evaluate((modal) => modal.remove());
      await remeasure(frame);
      const ended = await playTableSampleToTheEnd(frame);
      const underScrim = await waitUntil(() => topmost(frame), (now) => now.bubble.startsWith('DIV.game-over'));
      await check('the game-over scrim covers a bubble about the board, and the action bar stays above it (#1346)', async () => {
        assert(ended, 'the game-over card never appeared');
        assert(underScrim.bubble.startsWith('DIV.game-over'), `the middle of the bubble shows ${underScrim.bubble}, not the game-over scrim`);
        assert(underScrim.bar === 'itself', `the middle of the action bar shows ${underScrim.bar}`);
      });
    } finally {
      await browser.close();
    }
    return summarise('for where the annotation bubble lands');
  },
);
