#!/usr/bin/env node
import { assert, check, openTableSample, runBrowserRegression, settle, summarise, waitUntil } from './browser-harness.mjs';

const APP = `<script setup lang="ts">
import { GameShell } from 'boardsmith/ui';
import uis from './uis.js';
</script>

<template>
  <GameShell :uis="uis">
    <template #player-strip-extra>
      <span class="extra" style="display: block; width: 32px; height: 32px; background: gray"></span>
    </template>
  </GameShell>
</template>
`;

const PHONES = [320, 375, 390];

function readStrip(frame, strip) {
  return frame.locator(strip).evaluate((root) => {
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    };
    const status = root.querySelector('.strip-status');
    const acting = root.querySelector('.pt.strip-active > .tok');
    const outline = acting && acting.querySelector('.ring');
    const ring = outline && root.ownerDocument.getAnimations().find((a) => a.effect.target === outline);
    const tokens = root.querySelector('.strip-tokens');
    const scales = ring ? ring.effect.getKeyframes().map((k) => (k.transform && k.transform !== 'none' ? new DOMMatrix(k.transform).a : 1)) : [1];
    const side = outline && (outline.getBoundingClientRect().width + parseFloat(getComputedStyle(outline.querySelector('path')).strokeWidth)) * Math.max(...scales);
    return {
      reach: outline && (side - acting.getBoundingClientRect().width) / 2,
      actingSeat: acting && [...root.querySelectorAll('.strip-tokens .pt')].indexOf(acting.parentElement),
      tokens: { right: tokens.getBoundingClientRect().right, scrolls: tokens.scrollWidth > tokens.clientWidth },
      root: box(root),
      seats: [...root.querySelectorAll('.strip-tokens .pt')].map((pt) => ({ tok: box(pt.querySelector('.tok')), extra: box(pt.querySelector('.extra')) })),
      status: { text: status.textContent, shown: status.getBoundingClientRect().width > 1, inTree: getComputedStyle(status).display !== 'none' },
      acting: !!acting,
      ring: ring && {
        iterations: ring.effect.getTiming().iterations,
        properties: [...new Set(ring.effect.getKeyframes().flatMap((k) => Object.keys(k)))].filter((p) => !['offset', 'computedOffset', 'easing', 'composite'].includes(p)),
      },
      still: outline && { display: getComputedStyle(outline).display, opacity: getComputedStyle(outline).opacity },
    };
  });
}

await runBrowserRegression({ script: 'player-strip-browser.mjs', engines: ['chromium', 'webkit'], table: { files: { 'src/ui/App.vue': APP } } }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: PHONES[0], height: 800 } });
    const frame = await openTableSample(page, hostUrl);

    for (const width of PHONES) {
      await page.setViewportSize({ width, height: 800 });
      const read = await readStrip(frame, '.mobile-strip .seat-strip');
      const toggle = await frame.locator('.mobile-strip__toggle').evaluate((el) => el.getBoundingClientRect().left);
      await check(`at ${width}px the strip is one row, each extra beside its badge`, async () => {
        const rows = new Set(read.seats.map((s) => Math.round((s.tok.top + s.tok.bottom) / 2)));
        assert(read.seats.length > 1 && rows.size === 1, `the badges sit on ${rows.size} rows: ${JSON.stringify(read.seats)}`);
        for (const { tok, extra } of read.seats) {
          assert(extra.left >= tok.right && extra.top < tok.bottom && extra.bottom > tok.top, `an extra is not beside its badge: ${JSON.stringify({ tok, extra })}`);
        }
        assert(read.seats.at(-1).extra.right <= toggle, `the last extra runs under the toggle: ${read.seats.at(-1).extra.right} > ${toggle}`);
        assert(read.root.bottom - read.root.top <= 34 + 1, `the strip's players are ${read.root.bottom - read.root.top}px tall, more than one 34px row`);
      });
      await check(`at ${width}px the turn sentence is not drawn but stays for screen readers`, async () => {
        assert(read.status.text !== '' && !read.status.shown && read.status.inTree, JSON.stringify(read.status));
      });
      await check(`at ${width}px the acting badge has a looping outline animated on transform and opacity only`, async () => {
        assert(read.acting, 'no seat is acting');
        assert(read.ring && read.ring.iterations === Infinity, `the outline does not loop: ${JSON.stringify(read.ring)}`);
        assert(read.ring.properties.every((p) => p === 'transform' || p === 'opacity'), `the outline animates ${read.ring.properties.join(', ')}`);
      });
      await check(`at ${width}px the outline stays clear of the acting seat's extra`, async () => {
        const { tok, extra } = read.seats[read.actingSeat];
        assert(read.reach <= extra.left - tok.right, `the outline reaches ${read.reach}px past the badge, the extra is ${extra.left - tok.right}px away`);
      });
    }

    await check("the acting badge's outline takes its token's shape (#1646 review F7)", async () => {
      const shapes = await frame.locator('.mobile-strip .pt.strip-active > .tok').evaluate((tok) => ({
        outline: tok.querySelector('.ring path')?.getAttribute('d'),
        token: tok.querySelector('.shape path').getAttribute('d'),
      }));
      assert(shapes.outline === shapes.token, `outline ${shapes.outline}, token ${shapes.token}`);
    });

    await check('every badge is drawn at full strength, edged in its own shape opposite its colour (#1723)', async () => {
      const faults = await frame.locator('.mobile-strip .strip-tokens').evaluate((row) => [...row.querySelectorAll('.pt > .tok')].flatMap((tok) => {
        const edge = getComputedStyle(tok.querySelector('.shape path'));
        const ink = getComputedStyle(tok.querySelector('.ini')).color;
        const out = [];
        if (getComputedStyle(tok).opacity !== '1') out.push(`opacity ${getComputedStyle(tok).opacity}`);
        if (edge.strokeWidth !== '2px' || edge.paintOrder !== 'stroke') out.push(`edge ${edge.strokeWidth} painted ${edge.paintOrder}`);
        if (edge.stroke !== ink) out.push(`edge ${edge.stroke}, ink ${ink}`);
        return out;
      }));
      assert(faults.length === 0, faults.join('; '));
    });

    await check('with more seats than fit at 320px the strip stays one row and scrolls, clear of the toggle', async () => {
      await page.setViewportSize({ width: 320, height: 800 });
      await frame.locator('.mobile-strip .strip-tokens').evaluate((row) => {
        for (let i = 0; i < 4; i++) row.append(row.lastElementChild.cloneNode(true));
      });
      const read = await readStrip(frame, '.mobile-strip .seat-strip');
      const toggle = await frame.locator('.mobile-strip__toggle').evaluate((el) => el.getBoundingClientRect().left);
      assert(read.seats.length === 6 && read.root.bottom - read.root.top <= 34 + 1, `six seats make the strip ${read.root.bottom - read.root.top}px tall`);
      assert(read.tokens.right <= toggle && read.tokens.scrolls, `the seats run to ${read.tokens.right} (toggle at ${toggle}), scrolling: ${read.tokens.scrolls}`);
      await frame.locator('.mobile-strip .strip-tokens').evaluate((row) => {
        for (let i = 0; i < 4; i++) row.lastElementChild.remove();
      });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await frame.getByRole('button', { name: 'Collapse panel' }).click();
    await frame.locator('.side-scroll .seat-strip').waitFor();
    await check('the desktop rail keeps each extra under its badge', async () => {
      const read = await readStrip(frame, '.side-scroll .seat-strip');
      for (const { tok, extra } of read.seats) {
        assert(extra.top >= tok.bottom, `an extra is not under its badge: ${JSON.stringify({ tok, extra })}`);
      }
      const { tok, extra } = read.seats[read.actingSeat];
      assert(read.reach <= extra.top - tok.bottom, `the outline reaches ${read.reach}px past the badge, the extra is ${extra.top - tok.bottom}px below`);
    });

    await page.setViewportSize({ width: 390, height: 800 });
    await frame.locator('.mobile-strip__toggle').click();
    await settle(frame);
    await check("a phone's drawer opened from the desktop rail shows every name, the viewer's (You) and the log (#1935)", async () => {
      const drawer = await frame.locator('.side-scroll').evaluate((root) => {
        const shown = (el) => !!el && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0;
        return {
          cards: root.querySelectorAll('.player-name-row').length,
          hiddenNames: [...root.querySelectorAll('.player-name-row')].filter((el) => !shown(el)).length,
          you: shown(root.querySelector('.you-badge')),
          log: shown(root.querySelector('.sidebar-history')),
        };
      });
      assert(drawer.cards > 1 && drawer.hiddenNames === 0 && drawer.you && drawer.log, JSON.stringify(drawer));
    });
    await check("a table game's open drawer still puts its backdrop over the action bar (#1936)", async () => {
      const top = await frame.locator('[data-testid="bs-actionbar"]').evaluate((bar) => {
        const box = bar.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return `${hit?.tagName}.${[...(hit?.classList ?? [])].join('.')}`;
      });
      assert(top.startsWith('DIV.scrim'), `a tap on the action bar lands on ${top}, not the drawer's backdrop`);
    });
    await check("Tab from the open drawer never reaches the board or the action bar under its backdrop (#2036)", async () => {
      // From the game's first stop: WebKit's Tab leaves the frame after the drawer's toggle, its last, rather than wrapping.
      await frame.locator('.sr-skip').focus();
      // WebKit's Tab skips buttons unless Option is held, as Safari's own default does.
      const tab = browser.browserType().name() === 'webkit' ? 'Alt+Tab' : 'Tab';
      const reached = [];
      let moved = 0;
      for (let i = 0; i < 40; i++) {
        await page.keyboard.press(tab);
        const at = await frame.locator('body').evaluate(() => {
          const el = document.activeElement;
          if (!el || el === document.body) return null;
          return el.closest('[data-testid="bs-board"], .board-notice, .board-overlays, .touch-controls, #bs-game-modal, .actionbar-frame') ? `${el.tagName} ${el.textContent?.trim().slice(0, 30)}` : 'elsewhere';
        });
        if (at) moved++;
        if (at && at !== 'elsewhere') reached.push(at);
      }
      assert(moved > 0, 'Tab never moved focus to anything in the game, so this check tested nothing');
      assert(reached.length === 0, `Tab reached what the backdrop covers: ${reached.join('; ')}`);
    });
    await frame.locator('.mobile-strip__toggle').click();
    await settle(frame);

    await page.setViewportSize({ width: 375, height: 800 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await waitUntil(() => frame.locator('html').evaluate((el) => el.classList.contains('bs-reduce-motion')), Boolean, 5_000);
    await check('under reduced motion the acting badge keeps a still outline', async () => {
      const read = await readStrip(frame, '.mobile-strip .seat-strip');
      assert(read.acting && !read.ring, `the outline still animates: ${JSON.stringify(read.ring)}`);
      assert(read.still.display !== 'none' && read.still.opacity === '1', `no still outline: ${JSON.stringify(read.still)}`);
    });
  } finally {
    await browser.close();
  }
  return summarise('for the player strip');
});
