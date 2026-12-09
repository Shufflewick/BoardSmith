#!/usr/bin/env node
import {
  assert,
  check,
  recordWorldFrames,
  runBrowserRegression,
  summarise,
  surfaceOf,
  VIEW_FIELD_READER,
  waitForAction,
  waitUntil,
} from './browser-harness.mjs';

const RULES = `import { Game, Player, Space } from 'boardsmith';
import type { GameElement, GameOptions } from 'boardsmith';
import type { GameDefinition } from 'boardsmith/session';
import { worldAction } from 'boardsmith/world';

class Building extends Space<Yard> {
  /** A building the yard will not let anybody work on. */
  condemned = false;
}

class Ledger extends Space<Yard> {
  /** THE RESOLVER'S OWN ARGUMENT, joined in the order it arrived. */
  repaired = '';
  /** How many orders have been worked, so a second submission is visible. */
  orders = 0;
}

export class Yard extends Game<Yard, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Ledger, Building]);
  }

  ledger(): Ledger {
    const found = this.first(Ledger, 'ledger');
    if (!found) throw new Error('This yard has no ledger.');
    return found;
  }

  building(name: string): Building {
    const found = this.first(Building, name);
    if (!found) throw new Error(\`There is no building called "\${name}" in this yard.\`);
    return found;
  }
}

const YARD = 'yard';

/** "university" -> "University", which is what both surfaces label it with. */
const titleCase = (name: string): string => name[0]!.toUpperCase() + name.slice(1);

/**
 * REPAIR, IN ORDER -- the shape #249 added and #252 is about.
 *
 * A building may be named more than once: each entry spends what the one before
 * it left, so a second pass over the same building is a real instruction and not
 * a mistake. The bounds count entries.
 */
const repair = worldAction<Yard>('repair')
  .prompt('Order repairs')
  .needs(() => [YARD])
  .chooseFrom('buildings', {
    prompt: 'Repair, in order',
    choices: ({ game }) => game.all(Building).map((one) => one.name!),
    display: titleCase,
    disabled: (name, { game }) =>
      game.building(name).condemned ? \`The \${titleCase(name)} is condemned.\` : false,
    boardRefs: (name, { game }) => ({
      refs: [{ ref: { id: game.building(name).id }, role: 'target' }],
    }),
    orderedList: { min: 2, max: 4, limits: [{ value: 'foundry', max: 1 }] },
  })
  .execute(({ buildings }, ctx) => {
    const order = buildings as string[];
    const ledger = ctx.game.ledger();
    ledger.repaired = order.join(' > ');
    ledger.orders += 1;
    ctx.world.emit(
      YARD,
      { orders: ledger.orders },
      \`Worked \${order.length} repairs in order: \${ledger.repaired}.\`,
    );
  });

export const gameDefinition: GameDefinition = {
  gameClass: Yard,
  gameType: 'ordered-list-yard',
  displayName: 'Ordered List Yard',
  world: {
    maxPlayers: 2,
    genesis: (game) => {
      const yard = game as Yard;
      const ledger = yard.create(Ledger, 'ledger');
      for (const name of ['university', 'shipyard', 'foundry', 'spire']) {
        ledger.create(Building, name);
      }
      ledger.first(Building, 'spire')!.condemned = true;
      return { [YARD]: ledger as GameElement };
    },
    view: () => [YARD],
    actions: [repair, worldAction('leave').needs(() => []).execute(() => {})],
    vacate: 'leave',
  },
};
`;

const BOARD = `import { computed, defineComponent, h } from 'vue';
import { useBoardInteraction } from 'boardsmith/ui';

${VIEW_FIELD_READER}

export default defineComponent({
  name: 'YardBoard',
  props: {
    gameView: { type: Object, default: undefined },
  },
  setup(props) {
    const board = useBoardInteraction();
    const stored = computed(() =>
      String(findAttr(props.gameView as Node | undefined, 'repaired') ?? ''),
    );
    return () =>
      h('div', { class: 'yard-board' }, [
        h('pre', { 'data-fixture': 'stored-order' }, stored.value),
        h(
          'div',
          { class: 'yard-buildings' },
          board.validElements.map((candidate) =>
            h(
              'button',
              {
                key: candidate.id,
                'data-fixture': \`board-\${String(candidate.display ?? candidate.id).toLowerCase()}\`,
                onClick: () => board.triggerElementSelect(candidate.ref),
              },
              \`Work the \${candidate.display}\`,
            ),
          ),
        ),
      ]);
  },
});
`;

async function startRepair(page) {
  const surface = surfaceOf(page);
  await surface.locator('[data-bs-action="repair"]').click();
  await surface.locator('.ordered-list-add').first().waitFor({ timeout: 15_000 });
}

async function addFromPanel(page, building) {
  await surfaceOf(page).locator('.ordered-list-add', { hasText: building }).click();
}

// force skips Playwright's actionability wait, which would sit out the timeout on an aria-disabled control.
async function pressRefusedAdd(page, building) {
  await surfaceOf(page)
    .locator('.ordered-list-add', { hasText: building })
    .click({ force: true });
}

async function clickOnBoard(page, building) {
  await surfaceOf(page).locator(`[data-fixture="board-${building}"]`).click();
}

// Joined from its spans: the row's own text reads 1.University and would match even without numbering.
async function entries(page) {
  return surfaceOf(page)
    .locator('.ordered-list-entry')
    .evaluateAll((rows) =>
      rows.map((row) =>
        [
          row.querySelector('.ordered-list-position')?.textContent?.trim() ?? '(unnumbered)',
          row.querySelector('.ordered-list-label')?.textContent?.trim() ?? '(unlabelled)',
        ].join(' '),
      ),
    );
}

async function expectEntries(page, expected) {
  const seen = await waitUntil(
    () => entries(page),
    (read) => JSON.stringify(read) === JSON.stringify(expected),
    10_000,
  );
  assert(
    JSON.stringify(seen) === JSON.stringify(expected),
    `the list read ${JSON.stringify(seen)} rather than ${JSON.stringify(expected)}`,
  );
}

async function countLine(page) {
  return (await surfaceOf(page).locator('.ordered-list-count').textContent())?.trim();
}

async function expectStoredOrder(page, expected) {
  const stored = surfaceOf(page).locator('[data-fixture="stored-order"]');
  const seen = await waitUntil(
    async () => (await stored.textContent())?.trim() ?? '',
    (read) => read === expected,
    20_000,
  );
  assert(seen === expected, `the world stored ${JSON.stringify(seen)} rather than ${JSON.stringify(expected)}`);
}

async function submit(page) {
  await surfaceOf(page).locator('.ordered-list-choices .done-button').click();
}

// Read inside the frame: the outer page's activeElement is the iframe element itself.
async function focusedInSurface(page) {
  return page.frameLocator('.world-dev__frame').locator(':focus').first().evaluate((el) => ({
    class: el.className,
    label: el.getAttribute('aria-label'),
    text: el.textContent?.trim() ?? '',
  }));
}

await runBrowserRegression(
  {
    script: 'ordered-list-browser.mjs',
    fixture: {
      slug: 'ordered-list-yard',
      displayName: 'Ordered List Yard',
      gameClass: 'Yard',
      rules: RULES,
      boardFile: 'YardBoard',
      board: BOARD,
    },
  },
  driveThrough,
);

async function driveThrough({ launch, hostUrl }) {
  const browser = await launch();

  try {
    // One page, checks in written order: the world is persistent and each check builds on the last one's state.
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const { sent } = recordWorldFrames(page);
    const commanded = () => sent.filter((frame) => frame.action === 'repair');
    await page.goto(hostUrl);
    await waitForAction(page, 'repair');
    await startRepair(page);

    const surface = surfaceOf(page);

    await check('the panel draws an Add button per choice, not a row of checkboxes', async () => {
      const adds = surface.locator('.ordered-list-add');
      assert(
        JSON.stringify(await adds.allTextContents()) ===
          JSON.stringify(['University', 'Shipyard', 'Foundry', 'Spire']),
        `the panel offered ${JSON.stringify(await adds.allTextContents())}`,
      );
      assert(
        (await surface.locator('.multi-select-choice').count()) === 0,
        'a checkbox set is still there beside the list, so the wrong control was drawn',
      );
      assert((await countLine(page)) === 'Added: 0/4', `the count read ${await countLine(page)}`);
      assert(
        (await surface.locator('.ordered-list-entry').count()) === 0,
        'an empty list drew entries',
      );
    });

    await check('Done is held until the minimum number of ENTRIES, and says how short', async () => {
      const done = surface.locator('.ordered-list-choices .done-button');
      assert((await done.getAttribute('aria-disabled')) === 'true', 'Done was live with no entries');
      await addFromPanel(page, 'University');
      await expectEntries(page, ['1. University']);
      assert(
        (await done.getAttribute('data-bs-disabled-reason')) ===
          'Add 1 more to continue (at least 2 required).',
        `Done refused with ${JSON.stringify(await done.getAttribute('data-bs-disabled-reason'))}`,
      );
    });

    await check('pressing the SAME Add again repeats the identity, rather than deselecting it', async () => {
      await addFromPanel(page, 'University');
      await expectEntries(page, ['1. University', '2. University']);
      assert((await countLine(page)) === 'Added: 2/4', `the count read ${await countLine(page)}`);
      assert(
        (await surface.locator('.ordered-list-choices .done-button').getAttribute('aria-disabled'))
          === null,
        'two entries did not satisfy "at least 2" -- the bound is counting identities, not entries',
      );
    });

    await check("a choice the rules refuse cannot be added, and says why", async () => {
      const spire = surface.locator('.ordered-list-add', { hasText: 'Spire' });
      assert((await spire.getAttribute('aria-disabled')) === 'true', 'the condemned spire was offered');
      assert(
        (await spire.getAttribute('data-bs-disabled-reason')) === 'The Spire is condemned.',
        `the refusal read ${JSON.stringify(await spire.getAttribute('data-bs-disabled-reason'))}`,
      );
      await pressRefusedAdd(page, 'Spire');
      await expectEntries(page, ['1. University', '2. University']);
    });

    await check('a full list refuses every Add, including one already in it', async () => {
      await addFromPanel(page, 'Shipyard');
      await addFromPanel(page, 'Foundry');
      await expectEntries(page, ['1. University', '2. University', '3. Shipyard', '4. Foundry']);
      const university = surface.locator('.ordered-list-add', { hasText: 'University' });
      assert(
        (await university.getAttribute('data-bs-disabled-reason')) ===
          'The list is full at 4 entries. Remove one to add another.',
        `a full list refused with ${JSON.stringify(await university.getAttribute('data-bs-disabled-reason'))}`,
      );
      await pressRefusedAdd(page, 'University');
      await expectEntries(page, ['1. University', '2. University', '3. Shipyard', '4. Foundry']);
    });

    await check('removing entry 3 takes THAT entry, not the other copy of its value', async () => {
      await surface.locator('.ordered-list-remove').nth(2).click();
      await expectEntries(page, ['1. University', '2. University', '3. Foundry']);
      assert((await countLine(page)) === 'Added: 3/4', `the count read ${await countLine(page)}`);
    });

    await check('the sequence the resolver is handed is the sequence that was built', async () => {
      await addFromPanel(page, 'Shipyard');
      await expectEntries(page, ['1. University', '2. University', '3. Foundry', '4. Shipyard']);
      await submit(page);
      await expectStoredOrder(page, 'university > university > foundry > shipyard');
    });

    await check('the command crossed the socket carrying that same sequence', () => {
      const last = commanded().at(-1);
      assert(last !== undefined, 'no command frame reached the world host at all');
      assert(last.action === 'repair', `the command named "${last.action}"`);
      assert(
        JSON.stringify(last.args?.buildings) ===
          JSON.stringify(['university', 'university', 'foundry', 'shipyard']),
        `the wire carried ${JSON.stringify(last.args?.buildings)}`,
      );
    });

    await check('a board click appends through the same draft the panel is drawing', async () => {
      await startRepair(page);
      await clickOnBoard(page, 'university');
      await clickOnBoard(page, 'university');
      await expectEntries(page, ['1. University', '2. University']);
      assert((await countLine(page)) === 'Added: 2/4', `the count read ${await countLine(page)}`);
    });

    await check('a board click on a refused building does nothing, exactly as its Add does', async () => {
      await clickOnBoard(page, 'spire');
      await expectEntries(page, ['1. University', '2. University']);
    });

    await check('the panel can remove an entry a board click put there', async () => {
      await surface.locator('.ordered-list-remove').nth(0).click();
      await expectEntries(page, ['1. University']);
    });

    await check('a capped target is refused on the board and panel until an entry is removed', async () => {
      const add = surface.locator('.ordered-list-add', { hasText: 'Foundry' });
      await clickOnBoard(page, 'foundry');
      await expectEntries(page, ['1. University', '2. Foundry']);
      assert((await add.getAttribute('aria-disabled')) === 'true', 'the capped target is still addable');
      await clickOnBoard(page, 'foundry');
      await pressRefusedAdd(page, 'Foundry');
      await expectEntries(page, ['1. University', '2. Foundry']);
      await surface.locator('.ordered-list-remove').nth(1).click();
      await expectEntries(page, ['1. University']);
      assert((await add.getAttribute('aria-disabled')) === null, 'removing the capped target did not make it addable');
    });

    await check('a mixed board-and-panel list submits in the order it was built', async () => {
      await clickOnBoard(page, 'foundry');
      await addFromPanel(page, 'University');
      await expectEntries(page, ['1. University', '2. Foundry', '3. University']);
      await submit(page);
      await expectStoredOrder(page, 'university > foundry > university');
      const last = commanded().at(-1);
      assert(
        JSON.stringify(last.args?.buildings) ===
          JSON.stringify(['university', 'foundry', 'university']),
        `the wire carried ${JSON.stringify(last.args?.buildings)}`,
      );
    });

    await check('every Add and remove control is in the tab order, in reading order', async () => {
      await startRepair(page);
      await addFromPanel(page, 'University');
      await addFromPanel(page, 'Shipyard');
      await expectEntries(page, ['1. University', '2. Shipyard']);

      await surface.locator('.ordered-list-remove').nth(0).focus();
      const seen = [(await focusedInSurface(page)).label];
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press('Tab');
        const on = await focusedInSurface(page);
        seen.push(on.label ?? on.text);
      }
      const wanted = [
        'Remove entry 1, University',
        'Remove entry 2, Shipyard',
        'Add University',
        'Add Shipyard',
        'Add Foundry',
        'Add Spire',
        'Done',
      ];
      assert(
        JSON.stringify(seen) === JSON.stringify(wanted),
        `tabbing walked ${JSON.stringify(seen)} rather than ${JSON.stringify(wanted)}`,
      );
    });

    await check('the keyboard alone can add an entry, and the count says so out loud', async () => {
      const count = surface.locator('.ordered-list-count');
      assert(
        (await count.getAttribute('aria-live')) === 'polite',
        'the count is not a live region, so an Add is announced as nothing at all',
      );
      await surface.locator('.ordered-list-add', { hasText: 'Foundry' }).focus();
      await page.keyboard.press('Enter');
      await expectEntries(page, ['1. University', '2. Shipyard', '3. Foundry']);
      assert((await countLine(page)) === 'Added: 3/4', `the count read ${await countLine(page)}`);
    });

    await check('the entries list is named, so a reader is told what it is a list of', async () => {
      assert(
        (await surface.locator('.ordered-list-entries').getAttribute('aria-label')) ===
          'Entries added so far, in order',
        'the numbered list announces itself as an unnamed list of three items',
      );
    });

    await check('removing by keyboard keeps the keyboard in the list (#252)', async () => {
      await surface.locator('.ordered-list-remove').nth(1).focus();
      await page.keyboard.press('Enter');
      await expectEntries(page, ['1. University', '2. Foundry']);
      const on = await focusedInSurface(page);
      assert(
        on.class.includes('ordered-list-remove'),
        `after a removal the keyboard was on ${JSON.stringify(on.class || '(nothing)')}`,
      );
      assert(
        on.label === 'Remove entry 2, Foundry',
        `focus landed on ${JSON.stringify(on.label)} rather than the entry that took its place`,
      );
    });

    await check('emptying the list by keyboard leaves the keyboard on the Add row', async () => {
      await page.keyboard.press('Enter');
      await expectEntries(page, ['1. University']);
      await surface.locator('.ordered-list-remove').nth(0).focus();
      await page.keyboard.press('Enter');
      await expectEntries(page, []);
      const on = await focusedInSurface(page);
      assert(
        on.class.includes('ordered-list-add'),
        `with the list emptied the keyboard was on ${JSON.stringify(on.class || '(nothing)')}`,
      );
    });

    await page.close();
  } finally {
    await browser.close();
  }

  return summarise('through the real dev host in a real browser.');
}
