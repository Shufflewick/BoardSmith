#!/usr/bin/env node
import {
  assert,
  check,
  runBrowserRegression,
  summarise,
  surfaceOf,
  waitUntil,
} from './browser-harness.mjs';

const RULES = `import { Game, Piece, Player, Space } from 'boardsmith';
import type { GameElement, GameOptions } from 'boardsmith';
import type { GameDefinition } from 'boardsmith/session';
import { worldAction } from 'boardsmith/world';

class Ember extends Piece<Hearth> {}

class Fire extends Space<Hearth> {
  lit = false;
}

export class Hearth extends Game<Hearth, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Fire, Ember]);
  }

  fire(): Fire {
    const found = this.first(Fire, 'fire');
    if (!found) throw new Error('This hearth has no fire in it.');
    return found;
  }
}

const HEARTH = 'hearth';

/** The one verb a new world has, with a selection so the panel draws a form. */
const kindle = worldAction<Hearth>('kindle')
  .prompt('Kindle the fire')
  .needs(() => [HEARTH])
  .chooseFrom('ember', {
    prompt: 'Which ember?',
    choices: ({ game }) => game.all(Ember).map((ember) => ember.name!),
  })
  .execute(({ ember }, ctx) => {
    ctx.game.fire().lit = true;
    ctx.world.emit(
      HEARTH,
      { kindled: ember },
      \`Seat \${ctx.player.seat} kindles the fire with \${ember as string}.\`,
    );
  });

export const gameDefinition: GameDefinition = {
  gameClass: Hearth,
  gameType: 'offers-latch-hearth',
  displayName: 'Offers Latch Hearth',
  world: {
    maxPlayers: 2,
    genesis: (game) => {
      const hearth = game as Hearth;
      const fire = hearth.create(Fire, 'fire');
      for (const name of ['birch', 'oak']) fire.create(Ember, name);
      return { [HEARTH]: fire as GameElement };
    },
    view: () => [HEARTH],
    actions: [kindle, worldAction('leave').needs(() => []).execute(() => {})],
    vacate: 'leave',
  },
};
`;

const BOARD = `import { defineComponent, h } from 'vue';

export default defineComponent({
  name: 'HearthBoard',
  setup() {
    return () => h('div', { class: 'hearth-board' }, 'the hearth');
  },
});
`;

async function verbs(page) {
  return await surfaceOf(page)
    .locator('[data-bs-action]')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-bs-action')));
}

// Polled: the panel is drawn from the push's second message, so a single read races it.
async function verbsOnScreen(page) {
  return await waitUntil(() => verbs(page), (seen) => seen.length > 0, 25_000);
}

async function boardOnScreen(page) {
  await surfaceOf(page).locator('.hearth-board').waitFor({ timeout: 30_000 });
}

function typeOf(message) {
  try {
    return JSON.parse(String(message)).type;
  } catch {
    return null;
  }
}

async function withOffersFirst(page) {
  await page.routeWebSocket(/__boardsmith\/world/, (ws) => {
    const server = ws.connectToServer();
    const held = [];
    ws.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      const type = typeOf(message);
      if (type === 'world_state') {
        held.push(message);
        return;
      }
      ws.send(message);
      if (type === 'world_offers') for (const state of held.splice(0)) ws.send(state);
    });
  });
}

const SCENES = [
  {
    name: 'a freshly loaded world offers its verb in the action panel',
    prepare: null,
    note: 'on a plain fresh load -- a world with no way into it',
  },
  {
    name: 'the verb is there when the offers reach the page before their state',
    prepare: withOffersFirst,
    note: 'after an offers-first delivery',
  },
];

await runBrowserRegression(
  {
    script: 'world-offers-latch-browser.mjs',
    fixture: {
      slug: 'offers-latch-hearth',
      displayName: 'Offers Latch Hearth',
      gameClass: 'Hearth',
      rules: RULES,
      boardFile: 'HearthBoard',
      board: BOARD,
    },
  },
  driveThrough,
);

async function driveThrough({ launch, hostUrl }) {
  const browser = await launch();
  try {
    for (const scene of SCENES) {
      const page = await (await browser.newContext()).newPage();
      if (scene.prepare !== null) await scene.prepare(page);
      await page.goto(hostUrl);
      await boardOnScreen(page);
      await check(scene.name, async () => {
        const seen = await verbsOnScreen(page);
        assert(seen.includes('kindle'), `the panel offered ${JSON.stringify(seen)} ${scene.note}`);
      });
      await page.context().close();
    }
  } finally {
    await browser.close();
  }
  return summarise('through the real dev bridge in a real browser');
}
