#!/usr/bin/env node
import { assert, check, onFreshPage, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

const HELP = 'Take the top card of the deck into your hand.';
const TALL_HELP = 'Score a card from your hand, adding its points to your total. '.repeat(40).trim();
const TALL_REASON = `${'This card is bound to the moor and cannot leave your hand while the wind howls. '.repeat(7)}Wait for the calm, then try another card.`;

const ACTIONS = `import { Action, type ActionDefinition } from 'boardsmith';
import type { TableFixtureGame } from './game.js';
import { Card } from './elements.js';

export function createDrawAction(): ActionDefinition {
  return Action.create<TableFixtureGame>('draw')
    .prompt('Draw a card from the deck')
    .help(${JSON.stringify(HELP)})
    .destructive()
    .execute((args, ctx) => {
      ctx.game.deck.first(Card)?.putInto(ctx.player.hand);
      return { success: true };
    });
}

export function createPlayAction(): ActionDefinition {
  return Action.create<TableFixtureGame>('play')
    .prompt('Play a card from your hand')
    .help(${JSON.stringify(TALL_HELP)})
    .chooseFrom('card', {
      prompt: 'Select a card to play',
      choices: (ctx) => [...ctx.player.hand.all(Card)],
      disabled: (card, ctx) => (card === ctx.player.hand.first(Card) ? ${JSON.stringify(TALL_REASON)} : false),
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

const TRIGGER = 'button[aria-label="Help for Draw a card from the deck"]';
const TALL_TRIGGER = 'button[aria-label="Help for Play a card from your hand"]';

const tipOf = async (frame, trigger) => frame.locator(`[id="${await trigger.getAttribute('aria-controls')}"]`);

const gameFrame = (page) => page.frameLocator('.dev-host__frame');
const triggerDrawn = (page) => gameFrame(page).locator(TRIGGER).waitFor({ timeout: 60_000 });

async function helpShows(frame, expected) {
  const tip = await tipOf(frame, frame.locator(TRIGGER));
  const read = async () => ({
    expanded: await frame.locator(TRIGGER).getAttribute('aria-expanded'),
    visible: await tip.isVisible(),
  });
  const seen = await waitUntil(read, (now) => now.expanded === String(expected) && now.visible === expected, 2_000);
  return { ...seen, text: seen.visible ? (await tip.innerText()).trim() : '' };
}

// Clear of the button's edge and of a destructive action's inset outline, which ends 5px in.
const OUTLINE_INSET = 5;

async function checkInsideOutline(frame, width, minTarget) {
  for (const [action, selector] of [['draw', TRIGGER], ['play', TALL_TRIGGER]]) {
    const button = frame.locator(`.action-btn[data-bs-action="${action}"]`);
    const help = frame.locator(selector);
    const [plate, target, icon] = await Promise.all([button, help, help.locator('svg')].map((el) => el.boundingBox()));
    const label = await button.evaluate((el) => {
      const range = document.createRange();
      const words = [...el.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
      range.setStartBefore(words[0]);
      range.setEndAfter(words.at(-1));
      const box = range.getBoundingClientRect();
      return { x: box.x, width: box.width };
    });
    const at = `"?" ${JSON.stringify(target)}, icon ${JSON.stringify(icon)}, button ${JSON.stringify(plate)}, label ${JSON.stringify(label)}`;
    await check(`at ${width}px, the ${action} action's "?" sits inside its button's outline, clear of its edge and inset outline (#1898)`, async () => {
      assert(icon.x >= plate.x + OUTLINE_INSET && icon.x + icon.width <= plate.x + plate.width - OUTLINE_INSET, `the "?" icon is not inside the outline across: ${at}`);
      assert(icon.y >= plate.y + OUTLINE_INSET && icon.y + icon.height <= plate.y + plate.height - OUTLINE_INSET, `the "?" icon is not inside the outline down: ${at}`);
      assert(label.x + label.width <= target.x, `the "?" covers the label: ${at}`);
      assert(target.width >= minTarget && target.height >= minTarget, `the "?" target is under ${minTarget}px: ${at}`);
    });
  }
}

async function checkOpenActionHelp(frame, width) {
  await frame.locator('.action-btn[data-bs-action="play"]').click();
  const trigger = frame.locator(`.config-header ${TALL_TRIGGER}`);
  // The header shows while the cards still load and moves once they arrive, so read its boxes after, all at one moment (#1963).
  await frame.locator('.selection-input .choice-btn').first().waitFor({ timeout: 10_000 });
  const { title, help, cancel } = await frame.locator('.config-header').evaluate((header, helpSelector) => {
    const box = (selector) => {
      const { x, y, width, height } = header.querySelector(selector).getBoundingClientRect();
      return { x, y, width, height };
    };
    return { title: box('.config-title'), help: box(helpSelector), cancel: box('.cancel-btn') };
  }, TALL_TRIGGER);
  await check(`at ${width}px, an open action's "?" sits between its prompt and its cancel (#1455)`, async () => {
    assert(help.x >= title.x + title.width, `the "?" covers the prompt: "?" ${JSON.stringify(help)}, prompt ${JSON.stringify(title)}`);
    assert(help.x + help.width <= cancel.x, `the "?" is not before the cancel: "?" ${JSON.stringify(help)}, cancel ${JSON.stringify(cancel)}`);
    const middle = help.y + help.height / 2;
    assert(middle > title.y && middle < title.y + title.height, `the "?" is off the prompt's line: "?" ${JSON.stringify(help)}, prompt ${JSON.stringify(title)}`);
  });
  await trigger.click();
  const tip = await tipOf(frame, trigger);
  const shown = await waitUntil(() => tip.isVisible(), (now) => now, 2_000);
  await check(`at ${width}px, clicking an open action's "?" shows its help (#1455)`, async () => {
    assert(shown, 'the help did not show');
  });
  await trigger.press('Escape');
  await frame.locator('.cancel-btn').click();
}

async function checkTallDisabledReason(page) {
  const frame = gameFrame(page);
  await frame.locator('.action-btn[data-bs-action="play"]').click();
  const card = frame.locator('[data-bs-disabled-reason]').first();
  await card.waitFor({ timeout: 10_000 });
  const cardBox = await card.boundingBox();
  // A plain move, not hover(): hover() retries while the reason covers the card, which it may now do.
  await page.mouse.move(cardBox.x + cardBox.width / 2, cardBox.y + cardBox.height / 2);
  const tip = frame.locator('#bs-disabled-reason-tip');
  const shown = await waitUntil(() => tip.isVisible(), (now) => now, 2_000);
  const frameBox = await page.locator('.dev-host__frame').boundingBox();
  const tipBox = shown ? await tip.boundingBox() : null;
  const text = tip.locator('.bs-disabled-tip__text');
  await check('a disabled reason taller than the room on either side of its control shows whole, inside the window (#1459)', async () => {
    assert(tipBox, 'hovering the disabled card did not show its reason');
    const roomAbove = cardBox.y - frameBox.y;
    const roomBelow = frameBox.y + frameBox.height - (cardBox.y + cardBox.height);
    const hidden = await text.evaluate((el) => el.scrollHeight - el.clientHeight);
    assert(hidden <= 0, `${hidden}px of the reason is cut off, and nothing can scroll it`);
    assert(tipBox.height > Math.max(roomAbove, roomBelow), `the reason fits beside the card, so this checks nothing: reason ${JSON.stringify(tipBox)}, card ${JSON.stringify(cardBox)}`);
    assert(tipBox.y >= frameBox.y && tipBox.y + tipBox.height <= frameBox.y + frameBox.height, `the reason runs off the window: reason ${JSON.stringify(tipBox)}, window ${JSON.stringify(frameBox)}`);
    assert((await text.innerText()).trim() === TALL_REASON, 'the reason shown is not the whole reason');
    assert((await tip.locator('.bs-disabled-tip__caret').count()) === 0, 'a caret shows on a reason over its card, pointing at nothing');
  });
  await check("a screen reader gets the whole reason from the control's aria-describedby (#1459)", async () => {
    const described = await card.evaluate((el) => document.getElementById(el.getAttribute('aria-describedby') ?? '')?.textContent);
    assert(described === TALL_REASON, `aria-describedby holds ${JSON.stringify(described)}`);
  });
}

await runBrowserRegression(
  { script: 'action-help-browser.mjs', engines: ['chromium', 'webkit'], table: { files: { 'src/rules/actions.ts': ACTIONS, 'src/rules/flow.ts': FLOW } } },
  async ({ launch, hostUrl }) => {
    const browser = await launch();
    try {
      let player;
      await onFreshPage(browser, hostUrl, { viewport: { width: 1440, height: 900 } }, triggerDrawn, async (page) => {
        // The touch page reclaims this seat with the same client id; a new one would be a second, unseated player.
        player = await page.context().storageState();
        const frame = gameFrame(page);
        await checkInsideOutline(frame, 1440, 24);
        await frame.locator(TRIGGER).hover();
        const hovered = await helpShows(frame, true);
        await check('with a mouse, hovering the "?" opens the help', async () => {
          assert(hovered.visible && hovered.text === HELP, `the help did not show on hover: ${JSON.stringify(hovered)}`);
        });
        await frame.locator('.action-btn[data-bs-action="draw"]').evaluate((el) => el.addEventListener('click', () => { el.dataset.pressed = 'yes'; }));
        await frame.locator(TRIGGER).click();
        const clicked = await helpShows(frame, true);
        await check('with a mouse, clicking the "?" after hovering it leaves the help open', async () => {
          assert(clicked.visible && clicked.expanded === 'true', `the click closed the help: ${JSON.stringify(clicked)}`);
        });
        const pressed = await frame.locator('.action-btn[data-bs-action="draw"]').evaluate((el) => el.dataset.pressed);
        await check('clicking the "?" inside its action\'s outline does not press the action (#1898)', async () => {
          assert(pressed === undefined, 'the click on the "?" reached its action button');
        });
        const look = (el) => ({ color: getComputedStyle(el).color, background: getComputedStyle(el).backgroundColor });
        const [open, plate] = await Promise.all([frame.locator(TRIGGER), frame.locator('.action-btn[data-bs-action="draw"]')].map((el) => el.evaluate(look)));
        await check('an open "?" inside its action is drawn in the action\'s ink, over a mark that shows it is open (#1898)', async () => {
          assert(open.color === plate.color, `the open "?" is ${open.color} on a button inked ${plate.color}`);
          assert(open.background !== 'rgba(0, 0, 0, 0)', 'the open "?" looks the same as a closed one');
        });
        await frame.locator(TRIGGER).click();
        const again = await helpShows(frame, false);
        await check('with a mouse, a second click on the "?" closes the help', async () => {
          assert(!again.visible && again.expanded === 'false', `the help stayed open: ${JSON.stringify(again)}`);
        });
        await frame.locator(TRIGGER).focus();
        await frame.locator(TRIGGER).press('Enter');
        const keyed = await helpShows(frame, true);
        await check('with the keyboard, Enter on the "?" opens the help', async () => {
          assert(keyed.visible && keyed.text === HELP, `Enter did not open the help: ${JSON.stringify(keyed)}`);
        });
        await frame.locator('body').evaluate(() => {
          window.escapesSeen = [];
          window.addEventListener('keydown', (event) => { if (event.key === 'Escape') window.escapesSeen.push(event.defaultPrevented); });
        });
        await frame.locator(TRIGGER).press('Escape');
        const escaped = await helpShows(frame, false);
        await check('with the keyboard, Escape closes the help', async () => {
          assert(!escaped.visible, `Escape left the help open: ${JSON.stringify(escaped)}`);
        });
        await frame.locator(TRIGGER).press('Escape');
        const seen = await frame.locator('body').evaluate(() => window.escapesSeen);
        await check('a page-wide listener sees the Escape that closed the help as handled, and one with nothing open as not (#1524)', async () => {
          assert(JSON.stringify(seen) === '[true,false]', `defaultPrevented of each Escape: ${JSON.stringify(seen)}`);
        });

        // Pointer off the "?", or the dialog making it inert would close the help by pointerleave.
        await page.mouse.move(2, 2);
        await frame.locator(TRIGGER).press('Enter');
        await helpShows(frame, true);
        await frame.locator('body').evaluate(() => {
          const dialog = document.createElement('dialog');
          dialog.id = 'game-dialog';
          dialog.innerHTML = '<button type="button">OK</button>';
          document.body.append(dialog);
          dialog.showModal();
        });
        await page.keyboard.press('Escape');
        const dialogOpen = await waitUntil(() => frame.locator('#game-dialog').evaluate((dialog) => dialog.open), (open) => !open, 2_000);
        await check("Escape closes a game's own modal <dialog> while the help is open (#1524)", async () => {
          assert(!dialogOpen, 'the help took the Escape, so the dialog stayed open');
        });
        await frame.locator('#game-dialog').evaluate((dialog) => dialog.remove());
        await frame.locator(TRIGGER).focus();
        await frame.locator(TRIGGER).press('Escape');
        await helpShows(frame, false);

        const tall = frame.locator(TALL_TRIGGER);
        const tallTip = await tipOf(frame, tall);
        const scroller = tallTip.locator('.ahp-scroll');
        const tallShows = (expected) => waitUntil(() => tallTip.isVisible(), (now) => now === expected, 2_000);
        const scrollTop = () => scroller.evaluate((el) => el.scrollTop);
        // A plain move, not hover(): hover() retries while the help covers the "?", which is the bug under test.
        const triggerBox = await tall.boundingBox();
        await page.mouse.move(triggerBox.x + triggerBox.width / 2, triggerBox.y + triggerBox.height / 2);
        const tallOpen = await tallShows(true);
        const tipBox = tallOpen ? await tallTip.boundingBox() : null;
        await check('help taller than the window opens clear of its "?", inside the window, and scrolls inside (#1454)', async () => {
          assert(tipBox, 'hovering the "?" did not leave the tall help open');
          const clear = tipBox.y + tipBox.height <= triggerBox.y || tipBox.y >= triggerBox.y + triggerBox.height;
          assert(clear, `the help covers its "?": help ${JSON.stringify(tipBox)}, "?" ${JSON.stringify(triggerBox)}`);
          assert(tipBox.y >= 0 && tipBox.y + tipBox.height <= 900, `the help runs off the window: ${JSON.stringify(tipBox)}`);
          const overflow = await scroller.evaluate((el) => el.scrollHeight - el.clientHeight);
          assert(overflow > 0, 'the help is not scrollable, so the end of the text is out of reach');
        });
        if (tipBox) {
          await page.mouse.move(tipBox.x + tipBox.width / 2, tipBox.y + tipBox.height / 2, { steps: 10 });
          await page.mouse.wheel(0, 200);
          const scrolled = await waitUntil(scrollTop, (top) => top > 0, 2_000);
          const stillOpen = await tallShows(true);
          await check('with a mouse, the tall help stays open while the pointer moves into it and scrolls it (#1454)', async () => {
            assert(stillOpen, 'the help closed when the pointer moved from the "?" into it');
            assert(scrolled > 0, `the wheel did not scroll the help (scrollTop ${scrolled})`);
          });
          await page.mouse.move(2, 2, { steps: 5 });
          const left = await tallShows(false);
          await check('with a mouse, leaving the tall help closes it (#1454)', async () => {
            assert(left === false, 'the help stayed open after the pointer left it');
          });
        }
        await tall.focus();
        await tall.press('Enter');
        await tallShows(true);
        await tall.press('PageDown');
        const keyScrolled = await waitUntil(scrollTop, (top) => top > 0, 2_000);
        await check('with the keyboard, Page Down on the "?" scrolls the tall help (#1454)', async () => {
          assert(keyScrolled > 0, `Page Down did not scroll the help (scrollTop ${keyScrolled})`);
        });
        await tall.press('Escape');
        await checkOpenActionHelp(frame, 1440);
      });
      // No mouse on the touch page, so a resting pointer cannot open the help the taps check.
      await onFreshPage(browser, hostUrl, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, storageState: player }, triggerDrawn, async (page) => {
        const frame = gameFrame(page);
        await checkInsideOutline(frame, 390, 44);
        await frame.locator(TRIGGER).tap();
        const tapped = await helpShows(frame, true);
        await check('on a touch screen, a tap on the "?" shows the help', async () => {
          assert(tapped.visible && tapped.text === HELP, `the tap did not leave the help showing: ${JSON.stringify(tapped)}`);
        });
        await frame.locator(TRIGGER).tap();
        const tappedAgain = await helpShows(frame, false);
        await check('on a touch screen, a second tap on the "?" closes the help', async () => {
          assert(!tappedAgain.visible && tappedAgain.expanded === 'false', `the help stayed open: ${JSON.stringify(tappedAgain)}`);
        });
        await checkOpenActionHelp(frame, 390);
      });
      await onFreshPage(browser, hostUrl, { viewport: { width: 390, height: 500 }, storageState: player }, triggerDrawn, checkTallDisabledReason);
    } finally {
      await browser.close();
    }
    return summarise('on the action help "?" in the dev host');
  },
);
