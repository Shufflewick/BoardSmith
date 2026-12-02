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

// Mirrors the pick timeout in worldProtocol.ts.
const WORLD_COMMAND_TIMEOUT_MS = 20_000;

// Six operatives so a sixth is refused at the Dory's cap of five; the Kestrel is impounded to test a refusal.
const RULES = `import { Game, Piece, Player, Space } from 'boardsmith';
import type { GameElement, GameOptions } from 'boardsmith';
import type { GameDefinition } from 'boardsmith/session';
import { worldAction } from 'boardsmith/world';

class Operative extends Piece<Fleet> {}

class Ship extends Space<Fleet> {
  /** Paid cargo hold, which is what the crew cap is derived from. */
  hold = 0;
  /** A ship the port will not let anybody board. */
  impounded = false;
}

class Dock extends Space<Fleet> {}

export class Fleet extends Game<Fleet, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Dock, Ship, Operative]);
  }

  ship(name: string): Ship {
    const found = this.first(Ship, name);
    if (!found) throw new Error(\`No ship called "\${name}" is in this dock.\`);
    return found;
  }
}

const FLEET = 'fleet';
const HOLD_PER_OPERATIVE = 350;

const crewCap = (ship: Ship): number => Math.floor(ship.hold / HOLD_PER_OPERATIVE);

/**
 * Choose a ship, then a crew whose SIZE and PROMPT come from that ship.
 *
 * Neither can be known when the offer is enumerated, because nothing is bound
 * then, so the offer leaves both to the re-ask (#1350) -- which is exactly why
 * the panel re-asks this selection, and exactly what the dev bridge has to relay.
 */
const deploy = worldAction<Fleet>('deploy')
  .prompt('Deploy operatives')
  .needs(() => [FLEET])
  .chooseFrom('ship', {
    prompt: 'Ship',
    choices: ({ game }) => game.all(Ship).map((ship) => ship.name!),
  })
  .chooseFrom('crew', {
    prompt: ({ args }) => \`Operatives for the \${(args.ship as string).toUpperCase()}\`,
    choices: ({ game }) => game.all(Operative).map((one) => one.name!),
    multiSelect: ({ game, args }) => {
      const chosen = args.ship as string;
      const ship = game.ship(chosen);
      if (ship.impounded) {
        throw new Error(\`The \${chosen} is impounded, so nobody may be loaded onto her.\`);
      }
      return { min: 1, max: crewCap(ship) };
    },
  })
  .execute(({ ship, crew }, ctx) => {
    const aboard = crew as string[];
    ctx.world.emit(
      FLEET,
      { ship, crew: aboard },
      \`Seat \${ctx.player.seat} sent \${aboard.length} operative(s) aboard the \${ship as string}.\`,
    );
  });

export const gameDefinition: GameDefinition = {
  gameClass: Fleet,
  gameType: 'pick-bridge-fleet',
  displayName: 'Pick Bridge Fleet',
  world: {
    maxPlayers: 2,
    genesis: (game) => {
      const fleet = game as Fleet;
      const dock = fleet.create(Dock, 'dock');
      const dory = dock.create(Ship, 'dory');
      dory.hold = 1750;
      const skiff = dock.create(Ship, 'skiff');
      skiff.hold = 700;
      const kestrel = dock.create(Ship, 'kestrel');
      kestrel.hold = 1050;
      kestrel.impounded = true;
      for (const name of ['ash', 'vale', 'brin', 'corr', 'dane', 'esk']) {
        dock.create(Operative, name);
      }
      return { [FLEET]: dock as GameElement };
    },
    view: () => [FLEET],
    actions: [deploy, worldAction('leave').needs(() => []).execute(() => {})],
    vacate: 'leave',
  },
};
`;

const BOARD = `import { defineComponent, h } from 'vue';

export default defineComponent({
  name: 'FleetBoard',
  props: {
    actionController: { type: Object, required: true },
  },
  setup(props) {
    const deployFrom = (ship: string) => {
      void (props.actionController as {
        start(name: string, options: { prefill: Record<string, unknown> }): Promise<unknown>;
      }).start('deploy', { prefill: { ship } });
    };
    return () =>
      h('div', { class: 'fleet-board' }, [
        h('button', { 'data-fixture': 'prefill-dory', onClick: () => deployFrom('dory') },
          'Deploy from the Dory'),
        h('button', { 'data-fixture': 'prefill-kestrel', onClick: () => deployFrom('kestrel') },
          'Deploy from the Kestrel'),
      ]);
  },
});
`;

async function panelDeploy(page, ship) {
  const surface = surfaceOf(page);
  await surface.locator('[data-bs-action="deploy"]').click();
  await surface.locator('.action-config .choice-btn', { hasText: ship }).click();
}

async function crewCount(page) {
  const count = surfaceOf(page).locator('.multi-select-count');
  await count.waitFor({ timeout: 10_000 });
  return (await count.textContent())?.trim();
}

// Polled: the panel draws the count only when the re-ask lands, so one read races the round trip (#1345).
async function expectCrewCount(page, expected) {
  const seen = await waitUntil(() => crewCount(page), (read) => read === expected, 15_000);
  assert(seen === expected, `the crew pick read "${seen}" rather than "${expected}"`);
}

async function expectCrewPrompt(page, expected) {
  await surfaceOf(page).locator('.selection-prompt', { hasText: expected }).first().waitFor({ timeout: 15_000 });
}

async function settledCrewCounts(page) {
  await new Promise((settle) => setTimeout(settle, 1000));
  return surfaceOf(page).locator('.multi-select-count').count();
}

await runBrowserRegression(
  {
    script: 'world-pick-bridge-browser.mjs',
    fixture: {
      slug: 'pick-bridge-fleet',
      displayName: 'Pick Bridge Fleet',
      gameClass: 'Fleet',
      rules: RULES,
      boardFile: 'FleetBoard',
      board: BOARD,
    },
  },
  driveThrough,
);

async function driveThrough({ launch, hostUrl }) {
  const browser = await launch();

  try {
    {
      const context = await browser.newContext();
      const page = await context.newPage();
      const { sent, received } = recordWorldFrames(page);
      const asked = () => sent.filter((frame) => frame.type === 'pick');
      const answered = () => received.filter((frame) => frame.type === 'world_pick_result');
      await page.goto(hostUrl);
      await waitForAction(page, 'deploy');
      await panelDeploy(page, 'dory');

      await check('the action panel resolves the cap the chosen ship decides', async () => {
        await expectCrewCount(page, 'Selected: 0/5');
      });

      await check('the action panel asks with the prompt the chosen ship decides (#1350)', async () => {
        await expectCrewPrompt(page, 'Operatives for the DORY');
      });

      await check('the re-ask crosses the socket with its id, action, selection and bound args', () => {
        assert(asked().length >= 1, 'no pick request reached the world host at all');
        const [first] = asked();
        assert(first.action === 'deploy', `the request named "${first.action}"`);
        assert(first.selection === 'crew', `the request re-asked "${first.selection}"`);
        assert(
          JSON.stringify(first.args) === JSON.stringify({ ship: 'dory' }),
          `the request carried ${JSON.stringify(first.args)} rather than the bound ship`,
        );
        assert(typeof first.requestId === 'string' && first.requestId.length > 0, 'the request carried no id');
      });

      await check('the reply comes back on the same socket, under the same id', () => {
        assert(answered().length >= 1, 'the received frames contain no pick reply');
        const reply = answered().find((frame) => frame.requestId === asked()[0].requestId);
        assert(reply !== undefined, "no reply carried the request's own id");
        assert(reply.ok === true, `the world refused: ${reply.message}`);
        assert(
          reply.selection?.multiSelect?.max === 5,
          `the reply capped the crew at ${JSON.stringify(reply.selection?.multiSelect)}`,
        );
      });

      await check('the cap is enforced on screen: a sixth operative is refused', async () => {
        const boxes = surfaceOf(page).locator('.multi-select-choice input[type="checkbox"]');
        assert((await boxes.count()) === 6, `the form offered ${await boxes.count()} operatives, not six`);
        for (let i = 0; i < 5; i++) await boxes.nth(i).click();
        await expectCrewCount(page, 'Selected: 5/5');
        assert(
          (await boxes.nth(5).getAttribute('aria-disabled')) === 'true',
          'the sixth operative was still offered with five already aboard',
        );
      });

      await check('changing the ship re-asks, and the cap follows the new one', async () => {
        const surface = surfaceOf(page);
        await surface.locator('.selected-values .clear-selection-btn').first().click();
        await surface.locator('.action-config .choice-btn', { hasText: 'skiff' }).click();
        await expectCrewCount(page, 'Selected: 0/2');
        assert(asked().length >= 2, 'changing the ship asked the world nothing');
        assert(
          asked().some((frame) => frame.args?.ship === 'skiff'),
          'no re-ask carried the newly chosen ship',
        );
      });

      await context.close();
    }

    {
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.goto(hostUrl);
      await waitForAction(page, 'deploy');

      await check('a custom UI that prefills the ship lands on the resolved cap and prompt', async () => {
        await surfaceOf(page).locator('[data-fixture="prefill-dory"]').click();
        await expectCrewCount(page, 'Selected: 0/5');
        await expectCrewPrompt(page, 'Operatives for the DORY');
      });

      await check('a refused pick says why, and presents no cap at all', async () => {
        const surface = surfaceOf(page);
        await surface.locator('.action-config .cancel-btn').click();
        await surface.locator('[data-fixture="prefill-kestrel"]').click();
        await surface.locator('text=/impounded/').first().waitFor({ timeout: 15_000 });
        const drawn = await settledCrewCounts(page);
        assert(drawn === 0, `a refused pick drew ${drawn} crew count(s) -- a pick the world never answered`);
      });

      await context.close();
    }

    {
      const context = await browser.newContext();
      const page = await context.newPage();
      // The bridge as it was before #227: everything relayed except the pick's answer.
      await page.routeWebSocket(/__boardsmith\/world/, (ws) => {
        const server = ws.connectToServer();
        ws.onMessage((message) => server.send(message));
        server.onMessage((message) => {
          try {
            if (JSON.parse(String(message)).type === 'world_pick_result') return;
          } catch {
            // not JSON: relay it untouched, like the bar does
          }
          ws.send(message);
        });
      });
      await page.goto(hostUrl);
      await waitForAction(page, 'deploy');
      await panelDeploy(page, 'dory');

      await check('a dropped reply times out and says so, rather than showing a cap', async () => {
        const surface = surfaceOf(page);
        await surface
          .locator('text=/did not answer what "crew" may be/')
          .first()
          .waitFor({ timeout: WORLD_COMMAND_TIMEOUT_MS + 15_000 });
        const drawn = await settledCrewCounts(page);
        assert(drawn === 0, `an unanswered pick drew ${drawn} crew count(s) -- a pick nothing answered`);
      });

      await context.close();
    }
  } finally {
    await browser.close();
  }

  return summarise('through the real dev bridge in a real browser.');
}

