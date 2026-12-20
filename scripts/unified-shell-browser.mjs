#!/usr/bin/env node
import { assert, check, runBrowserRegression, settle, summarise } from './browser-harness.mjs';

// PlayShell alone, so a check can hand it the host's bar the way an adapter will (#2084).
const APP = `<script setup lang="ts">
import { PlayShell, applyTheme } from 'boardsmith/ui';
import { onScopeDispose, ref, shallowRef } from 'vue';

applyTheme();
const chrome = shallowRef(null);
const expanded = ref(false);
const rail = ref(false);
const minimized = ref(false);
const hidden = ref(false);
const query = window.matchMedia('(width < 640px)');
const compact = ref(query.matches);
const read = () => { compact.value = query.matches; };
query.addEventListener('change', read);
onScopeDispose(() => query.removeEventListener('change', read));
const chosen = [];
Object.assign(window, { bsShell: { chosen, setChrome: (next) => { chrome.value = next; }, setHidden: (next) => { hidden.value = next; } } });
const players = [{ seat: 1, name: 'Ivy', color: '#b5544e' }, { seat: 2, name: 'Rook', color: '#5a7fa8' }];
</script>

<template>
  <PlayShell
    :players="players"
    :player-seat="1"
    :messages="['Ivy drew a card.']"
    :may-act="true"
    :board-failed="false"
    :is-compact="compact"
    :host-chrome="chrome"
    :chrome-hidden="hidden"
    v-model:mobile-expanded="expanded"
    v-model:sidebar-rail="rail"
    v-model:action-bar-minimized="minimized"
    @host-action="chosen.push($event)"
  >
    <template #board><div style="width: 280px; height: 280px; background: gray"></div></template>
    <template #action-panel><button type="button" class="choice-btn">Draw</button></template>
    <template #controls><button type="button" class="menubtn" aria-label="Game controls" style="width: 44px; height: 44px">G</button></template>
  </PlayShell>
</template>
`;

const SEATED = { items: ['home', 'help', 'chat', 'leave', 'report_bug'], unread: { chat: 1 }, theme: { '--bsg-surface': '#f4e8d3', '--bsg-ink': '#2c1e12' } };

// The dev host seats each new browser, so every context after the first comes back as the same player.
let player;
async function openShell(browser, hostUrl, options) {
  const context = await browser.newContext({ ...options, storageState: player });
  const page = await context.newPage();
  await page.goto(hostUrl);
  await page.locator('.dev-host__frame').waitFor({ timeout: 60_000 });
  const frame = page.frameLocator('.dev-host__frame');
  await frame.locator('[data-testid="bs-actionbar"] .choice-btn').waitFor({ timeout: 60_000 });
  player ??= await context.storageState();
  return { context, page, frame };
}

const setChrome = (frame, chrome) => frame.locator('body').evaluate((body, next) => body.ownerDocument.defaultView.bsShell.setChrome(next), chrome);

// Every control a player can see in the area, by accessible name, with its box; the hidden measuring row is left out.
function shown(frame, within) {
  return frame.locator('body').evaluate((body, within) => {
    const doc = body.ownerDocument;
    return [...doc.querySelectorAll(`${within} :is(button, a)`)]
      .filter((el) => !el.closest('[inert]') && el.checkVisibility())
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { name: el.getAttribute('aria-label') ?? el.textContent.trim(), left: r.left, right: r.right, top: r.top, width: r.width, height: r.height, dot: !!el.querySelector('[data-bs-unread]') };
      });
  }, within);
}

function sideways(frame) {
  return frame.locator('body').evaluate((body) => {
    const doc = body.ownerDocument;
    const strip = doc.querySelector('.mobile-strip');
    return { page: doc.scrollingElement.scrollWidth - doc.scrollingElement.clientWidth, strip: strip.scrollWidth - strip.clientWidth };
  });
}

const sidebar = (frame) => frame.locator('body').evaluate((body) => {
  const doc = body.ownerDocument;
  return { width: doc.querySelector('[data-testid="bs-seats"]').getBoundingClientRect().width, edge: doc.querySelector('.side-edge').checkVisibility() };
});
const names = (controls) => controls.map((c) => c.name);
const small = (controls) => controls.filter((c) => c.width < 44 || c.height < 44).map((c) => `${c.name} ${c.width}x${c.height}`);

async function openMenu(frame) {
  await frame.locator('[data-testid="bs-menu-toggle"]').click();
  await settle(frame);
}

async function onPhone(browser, hostUrl, width, height) {
  const { context, frame } = await openShell(browser, hostUrl, { viewport: { width, height }, hasTouch: true, isMobile: true });
  await setChrome(frame, SEATED);
  return { context, frame };
}

await runBrowserRegression({ script: 'unified-shell-browser.mjs', engines: ['chromium', 'webkit'], table: { files: { 'src/ui/App.vue': APP } } }, async ({ launch, hostUrl }) => {
  player = undefined;
  const browser = await launch();
  try {
    {
      const { context, frame } = await onPhone(browser, hostUrl, 390, 844);
      const closed = await shown(frame, '.mobile-strip');
      await check('at 390px the closed strip has one 44x44 menu button at the far right, counting unread chat, with no host gutter', async () => {
        const buttons = closed.filter((c) => c.name.startsWith('Open menu'));
        assert(buttons.length === 1 && small(buttons).length === 0, JSON.stringify(closed));
        assert(buttons[0].name === 'Open menu, players and log, 1 new', buttons[0].name);
        assert(390 - buttons[0].right <= 8, `the button ends ${390 - buttons[0].right}px from the edge`);
      });

      await openMenu(frame);
      const open = await shown(frame, '.mobile-strip');
      await check('at 390px the open bar fits Home, Actions, Help, Chat, Leave, More and Close at 44x44, with Bug and Controls in More (#2084)', async () => {
        assert(JSON.stringify(names(open)) === JSON.stringify(['Back to Shufflewick', 'Actions', 'Rules and tutorials', 'Table chat, 1 unread', 'Leave table', 'More', 'Close menu']), JSON.stringify(names(open)));
        assert(small(open).length === 0, `smaller than 44x44: ${small(open).join(', ')}`);
        const scroll = await sideways(frame);
        assert(scroll.page <= 0 && scroll.strip <= 0, `scrolls sideways: ${JSON.stringify(scroll)}`);
      });

      await check('the close button sits where the open button was', async () => {
        const before = closed.find((c) => c.name.startsWith('Open menu'));
        const after = open.find((c) => c.name === 'Close menu');
        assert(Math.abs(before.left - after.left) <= 1 && Math.abs(before.top - after.top) <= 1, JSON.stringify({ before, after }));
      });

      await check('More opens below the bar with Report a bug and Game controls, and Escape closes it and then the menu, focus going back each time', async () => {
        await frame.getByRole('button', { name: 'More' }).click();
        const rows = await shown(frame, '[role="dialog"]');
        assert(JSON.stringify(names(rows)) === JSON.stringify(['Report a bug', 'Game controls']), JSON.stringify(names(rows)));
        assert(small(rows).length === 0, `smaller than 44x44: ${small(rows).join(', ')}`);
        await frame.locator('body').press('Escape');
        const afterMore = await frame.locator('body').evaluate((body) => body.ownerDocument.activeElement?.getAttribute('aria-label'));
        assert(afterMore === 'More', `focus went to ${afterMore}`);
        await frame.locator('body').press('Escape');
        await settle(frame);
        const afterMenu = await frame.locator('body').evaluate((body) => body.ownerDocument.activeElement?.getAttribute('aria-label'));
        assert(afterMenu?.startsWith('Open menu'), `focus went to ${afterMenu}`);
      });

      await check('choosing Leave sends leave to the host and closes the menu', async () => {
        await openMenu(frame);
        await frame.getByRole('button', { name: 'Leave table' }).click();
        const chosen = await frame.locator('body').evaluate((body) => body.ownerDocument.defaultView.bsShell.chosen.slice());
        assert(JSON.stringify(chosen) === '["leave"]', JSON.stringify(chosen));
        assert(await frame.locator('[data-testid="bs-menu-toggle"]').getAttribute('aria-expanded') === 'false', 'the menu stayed open');
      });

      await check('the menu button stays reachable while the board hides the chrome, and opening the menu never moves the board', async () => {
        await frame.locator('body').evaluate((body) => body.ownerDocument.defaultView.bsShell.setHidden(true));
        const boardTop = () => frame.locator('.board-viewport').evaluate((el) => el.getBoundingClientRect().top);
        const before = await boardTop();
        const toggle = frame.locator('[data-testid="bs-menu-toggle"]');
        await toggle.click();
        assert(await toggle.getAttribute('aria-expanded') === 'true', 'the hidden chrome left no way to open the menu');
        const open = await boardTop();
        assert(open === before, `the board moved from ${before}px to ${open}px as the menu opened`);
        await toggle.click();
        await frame.locator('body').evaluate((body) => body.ownerDocument.defaultView.bsShell.setHidden(false));
      });

      await check('the host corner is zero while the shell draws the host bar, and back without it', async () => {
        const corner = () => frame.locator('.game-shell__game').evaluate((el) => getComputedStyle(el).getPropertyValue('--bsg-host-corner-width').trim());
        const owned = await corner();
        await setChrome(frame, null);
        const legacy = await corner();
        assert(owned === '0px' && legacy === '48px', JSON.stringify({ owned, legacy }));
      });
      await context.close();
    }

    {
      const { context, frame } = await onPhone(browser, hostUrl, 320, 640);
      await openMenu(frame);
      await check('at 320px Chat moves into More with its unread dot, with 44x44 targets and no sideways scroll (WCAG 1.4.10)', async () => {
        const open = await shown(frame, '.mobile-strip');
        assert(JSON.stringify(names(open)) === JSON.stringify(['Back to Shufflewick', 'Actions', 'Rules and tutorials', 'More, 1 unread', 'Close menu']), JSON.stringify(names(open)));
        assert(open.find((c) => c.name.startsWith('More')).dot, 'More carries no unread dot');
        assert(small(open).length === 0, `smaller than 44x44: ${small(open).join(', ')}`);
        const scroll = await sideways(frame);
        assert(scroll.page <= 0 && scroll.strip <= 0, `scrolls sideways: ${JSON.stringify(scroll)}`);
        await frame.getByRole('button', { name: 'More, 1 unread' }).click();
        const rows = await shown(frame, '[role="dialog"]');
        assert(names(rows)[0] === 'Table chat, 1 unread', JSON.stringify(names(rows)));
        assert(rows.every((r) => r.right <= 320 && r.left >= 0), `a row leaves the screen: ${JSON.stringify(rows)}`);
      });
      await context.close();
    }

    {
      const { context, frame } = await openShell(browser, hostUrl, { viewport: { width: 1440, height: 900 } });
      await setChrome(frame, SEATED);
      await check('from 640px the sidebar footer holds Actions, Game controls and the host items, and the action bar stays under the board, clear of it', async () => {
        const footer = await shown(frame, '.side-footer');
        assert(JSON.stringify(names(footer)) === JSON.stringify(['Actions', 'Game controls', 'Back to Shufflewick', 'Rules and tutorials', 'Table chat, 1 unread', 'Report a bug', 'Leave table']), JSON.stringify(names(footer)));
        const { sidebar, bar } = await frame.locator('body').evaluate((body) => {
          const doc = body.ownerDocument;
          return { sidebar: doc.querySelector('[data-testid="bs-seats"]').getBoundingClientRect().right, bar: doc.querySelector('[data-testid="bs-actionbar"]').getBoundingClientRect().left };
        });
        assert(bar >= sidebar - 1, `the action bar starts at ${bar}px, under the sidebar that ends at ${sidebar}px`);
      });

      await check('on the rail the host items sit behind one button whose popover stays on screen', async () => {
        await frame.getByRole('button', { name: 'Collapse panel' }).click();
        await settle(frame);
        const footer = await shown(frame, '.side-footer');
        assert(JSON.stringify(names(footer)) === JSON.stringify(['Actions', 'Game controls', 'Shufflewick menu, 1 unread']), JSON.stringify(names(footer)));
        await frame.getByRole('button', { name: 'Shufflewick menu, 1 unread' }).click();
        const rows = await shown(frame, '[role="dialog"]');
        assert(rows.length === 5 && rows.every((r) => r.top >= 0 && r.top + r.height <= 900), JSON.stringify(rows));
        await frame.locator('body').press('Escape');
      });
      await context.close();
    }

    {
      const { context, frame } = await openShell(browser, hostUrl, { viewport: { width: 1280, height: 580 } });
      await check('a short desktop window keeps the full sidebar and its toggle', async () => {
        const { width, edge } = await sidebar(frame);
        assert(width > 200 && edge, JSON.stringify({ width, edge }));
      });
      await context.close();
    }

    {
      const { context, frame } = await openShell(browser, hostUrl, { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
      await check('a short landscape phone gets the rail with no way to widen it', async () => {
        const { width, edge } = await sidebar(frame);
        assert(width <= 66 && !edge, JSON.stringify({ width, edge }));
      });
      await context.close();
    }
  } finally {
    await browser.close();
  }
  return summarise('for the unified shell bar');
});
