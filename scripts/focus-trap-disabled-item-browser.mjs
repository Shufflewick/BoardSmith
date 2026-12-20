#!/usr/bin/env node
import { assert, check, openTableSample, runBrowserRegression, setPhoneMenu, summarise } from './browser-harness.mjs';

await runBrowserRegression({ script: 'focus-trap-disabled-item-browser.mjs', table: true, engines: ['chromium', 'webkit'] }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    const page = await browser.newPage();
    const frame = await openTableSample(page, hostUrl);
    const trigger = frame.getByRole('button', { name: 'Game controls' });
    const menu = frame.getByRole('menu', { name: 'Game controls' });
    const focusedItem = frame.locator('.menu button:focus');
    const focused = () => frame.locator('body').evaluate((body) => {
      const el = body.ownerDocument.activeElement;
      return el?.getAttribute('aria-label') || el?.textContent?.trim() || el?.tagName;
    });

    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await setPhoneMenu(frame, true);
      await trigger.focus();
      await page.keyboard.press('Enter');
      await focusedItem.waitFor({ timeout: 5_000 });
      const items = await menu.evaluate((el) => Array.from(el.querySelectorAll('[role^="menuitem"]'), (item) => item.getAttribute('aria-label') || item.textContent.trim()));
      const firstItem = await focused();
      await page.keyboard.press('ArrowDown');
      const second = await focused();
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('ArrowUp');
      const wrapped = await focused();
      await page.keyboard.press('ArrowDown');
      const back = await focused();
      await check(`Down and Up move between the menu items and wrap at ${viewport.width}px`, async () => {
        assert(firstItem === items[0], `the menu opened with focus on "${firstItem}", not its first item "${items[0]}"`);
        assert(second === items[1], `Down moved focus to "${second}", not the next item "${items[1]}"`);
        assert(wrapped === items.at(-1), `Up from the first item moved focus to "${wrapped}", not the last item "${items.at(-1)}"`);
        assert(back === items[0], `Down from the last item moved focus to "${back}", not the first item "${items[0]}"`);
      });
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'detached', timeout: 5_000 });

      // The table sample can undo its opening draw, so Undo is disabled by hand as if there were nothing to undo.
      await trigger.focus();
      await page.keyboard.press('Enter');
      await focusedItem.waitFor({ timeout: 5_000 });
      const disabledAt = await menu.evaluate((el) => {
        const all = Array.from(el.querySelectorAll('[role^="menuitem"]'));
        const undo = all.find((item) => item.textContent.trim() === 'Undo last action');
        undo?.setAttribute('aria-disabled', 'true');
        return all.indexOf(undo);
      });
      for (let i = 0; i < disabledAt; i++) await page.keyboard.press('ArrowDown');
      const onDisabled = await focused();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Space');
      const afterChoosing = await focused();
      const openAfterChoosing = await menu.isVisible();
      await check(`Down lands on a disabled item, and Enter and Space on it do nothing at ${viewport.width}px`, async () => {
        assert(disabledAt > 0, 'the controls menu has no "Undo last action" item after its first, so this run cannot check a disabled one');
        assert(onDisabled === items[disabledAt], `Down moved focus to "${onDisabled}", not the disabled "${items[disabledAt]}"`);
        assert(openAfterChoosing, `Enter or Space on the disabled "${onDisabled}" closed the menu`);
        assert(afterChoosing === onDisabled, `Enter or Space on the disabled "${onDisabled}" moved focus to "${afterChoosing}"`);
      });
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'detached', timeout: 5_000 });

      for (const how of ['disabled', 'removed']) {
        const at = `when ${how} at ${viewport.width}px`;
        await page.setViewportSize(viewport);
        await trigger.focus();
        await page.keyboard.press('Enter');
        await focusedItem.waitFor({ timeout: 5_000 });

        const after = await focusedItem.evaluate(async (button, how) => {
          const doc = button.ownerDocument;
          const menuEl = button.closest('[role="menu"]');
          let dropped = false;
          doc.addEventListener('focusout', (e) => { dropped ||= e.target === button && e.relatedTarget === null; });
          if (how === 'disabled') button.disabled = true;
          else {
            button.remove();
            // WebKit fires no focusout for a removal (#1618), so the drop is focus on the body before the trap's microtask.
            dropped = doc.activeElement === doc.body;
          }
          // The browser moves focus off a disabled element when it next renders.
          await new Promise((settle) => requestAnimationFrame(() => requestAnimationFrame(settle)));
          const active = doc.activeElement;
          return { dropped, inMenu: active !== button && active !== menuEl && menuEl.contains(active), on: active === doc.body ? 'the page body' : active?.getAttribute('aria-label') || active?.textContent?.trim() };
        }, how);
        await check(`the focused menu item drops its focus ${at}`, async () => {
          assert(after.dropped, how === 'disabled' ? 'the browser fired no focusout with an empty relatedTarget, so this run does not reproduce #1453' : 'focus was not on the page body right after the item was removed, so this run does not reproduce #1453');
        });
        await check(`focus moves to another item in the menu ${at}`, async () => {
          assert(after.inMenu, `focus is on "${after.on}", not on an enabled item in the controls menu`);
        });

        await page.keyboard.press('Escape');
        await check(`Escape closes the menu ${at}`, async () => {
          await menu.waitFor({ state: 'detached', timeout: 5_000 }).catch(() => {
            throw new Error('the controls menu stayed open after Escape');
          });
        });
        await check(`closing the menu hands focus back to its trigger ${at}`, async () => {
          const now = await focused();
          assert(now === 'Game controls', `focus is on "${now}", not the Game controls button`);
        });
      }
    }
  } finally {
    await browser.close();
  }
  return summarise('with a focused controls menu item disabled or removed');
});
