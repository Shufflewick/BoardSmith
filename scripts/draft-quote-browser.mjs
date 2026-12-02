#!/usr/bin/env node
// One line, not a stacked list, so two scripts importing these helpers are not a clone group the gate holds.
import { assert, check, recordWorldFrames, runBrowserRegression, summarise, surfaceOf, waitForAction, waitUntil } from './browser-harness.mjs';

const CONDITIONS =
  'Sabotage can still prevent the boost from starting; a blocked guarantee is not charged.';
const LEDGER = 'UNDERWRITINGLEDGERREFERENCE000000000000042';

const RULES = `import { Game, PlayerFacingError, Player, Space } from 'boardsmith';
import type { GameElement, GameOptions } from 'boardsmith';
import type { GameDefinition } from 'boardsmith/session';
import { worldAction } from 'boardsmith/world';

class Empire extends Space<Realm> {
  /** Genuinely earned, and the reason a preview may not be a guess. */
  essentia = 16;
  /** When the boost already paid for runs out, or 0 for none. */
  boostUntil = 0;
}

export class Realm extends Game<Realm, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Empire]);
  }

  empire(): Empire {
    const found = this.first(Empire, 'empire');
    if (!found) throw new Error('This realm has no empire resident.');
    return found;
  }
}

const EMPIRE = 'empire';
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const PER_WEEK = 5;

/** The operation's rule in ONE place, so the quote and the purchase cannot
 *  disagree: an omitted quantity is one week, and zero is zero. */
const weeksOf = (weeks: number | undefined): number => (weeks === undefined ? 1 : weeks);

const CONDITIONS = '${CONDITIONS}';
const LEDGER = '${LEDGER}';

const expiryAfter = (from: number, saved: number, weeks: number): number =>
  Math.max(from, saved) + weeks * WEEK_MS;
const day = (at: number): string => new Date(at).toISOString().slice(0, 10);

const boost = worldAction<Realm>('boost')
  .prompt('Purchase boost')
  .needs(() => [EMPIRE])
  .chooseFrom('resource', { prompt: 'Resource', choices: ['food', 'storage'] })
  .enterNumber('weeks', {
    prompt: 'Weeks',
    min: 0,
    integer: true,
    optional: 'skip for one week',
  })
  .quote(({ weeks, resource }, { game, world }) => {
    if (resource === undefined) return null;
    const paid = weeksOf(weeks);
    const empire = game.empire();
    return [
      \`\${paid * PER_WEEK} Essentia\`,
      paid === 0
        ? 'adds no time'
        : \`until \${day(expiryAfter(world.now, empire.boostUntil, paid))}\`,
      CONDITIONS,
      \`Recorded against \${LEDGER}\`,
    ];
  })
  .execute(({ weeks, resource }, ctx) => {
    const paid = weeksOf(weeks);
    const empire = (ctx.game as Realm).empire();
    const price = paid * PER_WEEK;
    if (empire.essentia < price) {
      throw new PlayerFacingError(
        \`That costs \${price} Essentia and you have \${empire.essentia}.\`,
      );
    }
    empire.essentia -= price;
    empire.boostUntil = expiryAfter(ctx.world.now, empire.boostUntil, paid);
    ctx.world.emit(
      EMPIRE,
      { resource, weeks: paid },
      \`Paid \${price} Essentia to boost \${resource as string} for \${paid} week(s).\`,
    );
  });

export const gameDefinition: GameDefinition = {
  gameClass: Realm,
  gameType: 'draft-quote-realm',
  displayName: 'Draft Quote Realm',
  world: {
    maxPlayers: 2,
    genesis: (game) => {
      const realm = game as Realm;
      const empire = realm.create(Empire, 'empire');
      empire.essentia = 16;
      empire.boostUntil = 0;
      return { [EMPIRE]: empire as GameElement };
    },
    view: () => [EMPIRE],
    actions: [boost, worldAction('leave').needs(() => []).execute(() => {})],
    vacate: 'leave',
  },
};
`;

const BOARD = `import { computed, defineComponent, h } from 'vue';

export default defineComponent({
  name: 'RealmBoard',
  props: {
    gameView: { type: Object, default: null },
    actionController: { type: Object, required: true },
  },
  setup(props) {
    const controller = props.actionController as {
      actionQuote: { value: readonly string[] | null };
      start(name: string, options?: Record<string, unknown>): Promise<unknown>;
    };
    // THE VIEW IS A SERIALIZED TREE, so the balance is found rather than read off
    // the root: what the world projects for this seat is the game with the
    // partitions it can see beneath it.
    const essentia = computed(() => {
      const found = (node: any): number | undefined => {
        if (node === null || typeof node !== 'object') return undefined;
        const mine = node.attributes?.essentia;
        if (typeof mine === 'number') return mine as number;
        for (const child of (node.children ?? []) as unknown[]) {
          const deeper = found(child);
          if (deeper !== undefined) return deeper;
        }
        return undefined;
      };
      return found(props.gameView) ?? '?';
    });
    const quote = computed(() => (controller.actionQuote.value ?? []).join(' · '));
    return () =>
      h('div', { class: 'realm-board' }, [
        h('p', { 'data-fixture': 'balance' }, ['Essentia: ', String(essentia.value)]),
        h('p', { 'data-fixture': 'custom-quote' }, quote.value),
        h(
          'button',
          { 'data-fixture': 'start-boost', onClick: () => void controller.start('boost', {}) },
          'Purchase boost',
        ),
      ]);
  },
});
`;

async function quoteText(page) {
  const quote = surfaceOf(page).locator('[data-bs-quote]');
  await quote.waitFor({ timeout: 15_000 });
  return (await quote.textContent())?.trim() ?? '';
}

async function expectQuote(page, accept, what) {
  const seen = await waitUntil(() => quoteText(page), accept, 20_000);
  assert(accept(seen), `the bar read "${seen}" rather than ${what}`);
  return seen;
}

async function quoteLayout(page) {
  return surfaceOf(page)
    .locator('[data-bs-quote]')
    .evaluate((quote) => {
      const bar = quote.closest('.actionbar');
      const edge = bar.getBoundingClientRect().right - parseFloat(getComputedStyle(bar).paddingRight);
      return {
        viewport: window.innerWidth,
        edge,
        overflow: bar.scrollWidth - bar.clientWidth,
        lines: Array.from(quote.querySelectorAll('.quote-line')).map((line) => ({
          text: (line.textContent ?? '').trim(),
          right: line.getBoundingClientRect().right,
          height: line.getBoundingClientRect().height,
        })),
      };
    });
}

async function draftTwoWeeksOfStorage(page) {
  const surface = surfaceOf(page);
  await surface.locator('[data-bs-action="boost"]').click();
  await surface.locator('.action-config .choice-btn', { hasText: 'storage' }).click();
  await surface.locator('.number-input input').fill('2');
}

async function balance(page) {
  return (await surfaceOf(page).locator('[data-fixture="balance"]').textContent())?.trim();
}

await runBrowserRegression(
  {
    script: 'draft-quote-browser.mjs',
    engines: ['chromium', 'webkit'],
    fixture: {
      slug: 'draft-quote-realm',
      displayName: 'Draft Quote Realm',
      gameClass: 'Realm',
      rules: RULES,
      boardFile: 'RealmBoard',
      board: BOARD,
    },
  },
  driveThrough,
);

function recordFrames(page) {
  const { sent, received } = recordWorldFrames(page);
  return {
    asked: () => sent.filter((frame) => frame.type === 'quote'),
    answered: () => received.filter((frame) => frame.type === 'world_quote_result'),
    commands: () => sent.filter((frame) => frame.type === 'action'),
  };
}

async function driveThrough({ launch, hostUrl }) {
  const browser = await launch();

  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const { asked, answered, commands } = recordFrames(page);
    await page.goto(hostUrl);
    await waitForAction(page, 'boost');

    await check('the standard panel shows the price of a typed draft before Done', async () => {
      await draftTwoWeeksOfStorage(page);
      await expectQuote(page, (text) => text.includes('10 Essentia'), 'the total for two weeks');
      const shown = await quoteText(page);
      assert(/until \d{4}-\d{2}-\d{2}/.test(shown), `the bar named no resulting expiry: "${shown}"`);
      assert(
        (await surfaceOf(page).locator('.number-input input').inputValue()) === '2',
        'the field lost the value it was quoted for',
      );
    });

    await check('the quote request crossed the socket with the typed draft in it', () => {
      assert(asked().length >= 1, 'no quote request reached the world host at all');
      const typed = asked().find((frame) => frame.args?.weeks === 2);
      assert(typed !== undefined, `no request carried the typed weeks: ${JSON.stringify(asked())}`);
      assert(typed.action === 'boost', `the request named "${typed.action}"`);
      assert(typed.args.resource === 'storage', 'the request dropped the bound resource');
      const reply = answered().find((frame) => frame.requestId === typed.requestId);
      assert(reply !== undefined, "no reply carried the request's own id");
      assert(reply.ok === true, `the world refused: ${reply.message}`);
      assert(reply.quote?.[0] === '10 Essentia', `the reply priced it ${JSON.stringify(reply.quote)}`);
    });

    await check('nothing was spent by being quoted', async () => {
      assert(commands().length === 0, 'a command was sent while the player was still drafting');
      assert(
        (await balance(page)) === 'Essentia: 16',
        `the balance moved while drafting: ${await balance(page)}`,
      );
    });

    await check('the price follows the field as it changes', async () => {
      await surfaceOf(page).locator('.number-input input').fill('3');
      await expectQuote(page, (text) => text.includes('15 Essentia'), 'the total for three weeks');
      const shown = await quoteText(page);
      assert(!shown.includes('10 Essentia'), `the old price is still on the bar: "${shown}"`);
    });

    await check('the custom board shows the same price as the bar', async () => {
      const custom = await surfaceOf(page)
        .locator('[data-fixture="custom-quote"]')
        .textContent();
      assert(
        (custom ?? '').includes('15 Essentia'),
        `the custom UI read "${custom}" while the bar read the price of three weeks`,
      );
    });

    await check('submitting the last field offers a confirmation instead of buying', async () => {
      const surface = surfaceOf(page);
      await surface.locator('.number-input button', { hasText: 'Done' }).click();
      await surface.locator('[data-bs-confirm]').waitFor({ timeout: 15_000 });
      assert(commands().length === 0, 'the world was charged by the last field being submitted');
      const shown = await quoteText(page);
      assert(shown.includes('15 Essentia'), `the confirmation showed no price: "${shown}"`);
      assert(
        (await balance(page)) === 'Essentia: 16',
        'the balance moved before the confirmation was pressed',
      );
    });

    await check('confirming sends the order, and the world charges what it quoted', async () => {
      await surfaceOf(page).locator('[data-bs-confirm]').click();
      const paid = await waitUntil(() => balance(page), (read) => read === 'Essentia: 1', 20_000);
      assert(paid === 'Essentia: 1', `the balance read "${paid}" rather than sixteen less fifteen`);
      assert(commands().length === 1, `${commands().length} commands were sent for one purchase`);
      assert(commands()[0].args.weeks === 3, `the order carried ${JSON.stringify(commands()[0].args)}`);
    });

    await check('skipping the quantity quotes the game\'s default, not a zero', async () => {
      const surface = surfaceOf(page);
      await surface.locator('[data-bs-action="boost"]').click();
      await surface.locator('.action-config .choice-btn', { hasText: 'food' }).click();
      await surface.locator('[data-bs-skip-editor]').click();
      await expectQuote(page, (text) => text.includes('5 Essentia'), 'one week at five');
      await surface.locator('[data-bs-confirm]').click();
      await surface.locator('text=/That costs 5 Essentia and you have 1/').first().waitFor({
        timeout: 20_000,
      });
      assert(
        (await balance(page)) === 'Essentia: 1',
        'a refused purchase moved the balance anyway',
      );
    });

    await check('a line that fits still occupies one row on a wide screen', async () => {
      await draftTwoWeeksOfStorage(page);
      await expectQuote(page, (text) => text.includes(LEDGER), 'the whole of its conditions');

      const laid = await quoteLayout(page);
      // The shortest line is one row by construction, so it is the ruler for what counts as folded.
      const row = Math.min(...laid.lines.map((line) => line.height));
      const folded = laid.lines.filter((line) => line.height > row * 1.5);
      assert(
        folded.length === 0,
        `${folded.length} lines wrapped in a ${laid.viewport}px window with room to spare: ` +
          folded.map((line) => `"${line.text}" is ${line.height.toFixed(0)}px tall`).join('; '),
      );
    });

    await check('every quote line stays inside the panel at 390 x 844 (#279)', async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await surfaceOf(page).locator('[data-bs-quote]').waitFor({ timeout: 15_000 });

      const laid = await quoteLayout(page);
      assert(
        laid.lines.some((line) => line.text.includes(CONDITIONS)),
        'the conditions sentence never reached the bar, so nothing long was measured',
      );
      assert(
        laid.lines.some((line) => line.text.includes(LEDGER)),
        'the unbroken reference never reached the bar, so nothing unbreakable was measured',
      );
      const ran = laid.lines.filter((line) => line.right > laid.edge + 0.5);
      assert(
        ran.length === 0,
        `${ran.length} of ${laid.lines.length} quote lines run past the panel's content edge ` +
          `(${laid.edge.toFixed(0)}px, in a ${laid.viewport}px viewport): ` +
          ran.map((line) => `"${line.text}" ends at ${line.right.toFixed(0)}px`).join('; '),
      );
      assert(
        laid.overflow <= 1,
        `the bar itself is ${laid.overflow.toFixed(0)}px wider than it can show, ` +
          'so part of the price is off the side of the screen',
      );
    });

    await check('the confirmation is reachable on that screen, after the price', async () => {
      const surface = surfaceOf(page);
      await surface.locator('.number-input button', { hasText: 'Done' }).click();
      const confirm = surface.locator('[data-bs-confirm]');
      await confirm.waitFor({ timeout: 15_000 });
      await confirm.click({ trial: true, timeout: 10_000 });
      const box = await confirm.boundingBox();
      assert(box !== null, 'the confirmation has no box at all on a 390px screen');
      assert(
        box.x >= -0.5 && box.x + box.width <= 390.5,
        `the confirmation spans ${box.x.toFixed(0)}px to ${(box.x + box.width).toFixed(0)}px ` +
          'on a 390px screen',
      );
      assert(
        box.y >= -0.5 && box.y + box.height <= 844.5,
        `the confirmation sits at ${box.y.toFixed(0)}px on an 844px screen`,
      );
    });

    await context.close();
  } finally {
    await browser.close();
  }

  return summarise('through the real dev bridge in a real browser.');
}
