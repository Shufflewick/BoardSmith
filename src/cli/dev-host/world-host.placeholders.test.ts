// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';

import { Game, Piece, Player, Space, type GameOptions } from '../../engine/index.js';
import { worldAction, worldBudgets, type WorldDefinition } from '../../world/index.js';
import type { WorldHostClock } from '../../world/host/index.js';
import { createTestWorld, TEST_WORLD_EPOCH } from '../../testing/test-world.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { useWorldHost } from '../../ui/world/useWorldHost.js';
import { createOrderBook } from '../../ui/world/orderBook.js';
import { WORLD_HOST_SOURCE } from '../../ui/world/worldProtocol.js';
import { LocalWorldHost } from './world-host.js';
import { openWorldStore, worldStorePath } from './world-store.js';
import { leaveNothing } from '../../world/departure.test-helper.js';

class Plaza extends Space<DeckWorld> {}
class Deck extends Space<DeckWorld> {}
class Card extends Piece<DeckWorld> {}

class DeckWorld extends Game<DeckWorld, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Plaza, Deck, Card]);
  }
}

const PLAZA = 'plaza';
const CARDS = 3;

const wave = worldAction<DeckWorld>('wave')
  .prompt('Wave')
  .needs(() => [PLAZA])
  .execute(() => {});

function deckBundle() {
  return {
    gameClass: DeckWorld,
    gameType: 'deck-world',
    displayName: 'Deck World',
    world: {
      maxPlayers: 2,
      actions: [wave, leaveNothing],
      vacate: 'leave',
      view: () => [PLAZA],
      genesis: (game: Game) => {
        const plaza = game.create(Plaza, PLAZA);
        const deck = plaza.create(Deck, 'deck');
        deck.contentsCountOnly();
        for (let card = 0; card < CARDS; card += 1) deck.create(Card, `card-${card}`);
        return { [PLAZA]: plaza };
      },
    } as WorldDefinition,
  };
}

const pinnedClock = (): WorldHostClock => ({
  now: () => TEST_WORLD_EPOCH,
  arm: () => {},
  yieldTurn: () => Promise.resolve(),
});

async function hostFrames(): Promise<{ frames: Map<string, Record<string, unknown>>; elementIdKey: string }> {
  const budgets = worldBudgets();
  // Named, because temp-tree.test-helper asserts every caller keeps the path it was given.
  const dir = tempTree('bs-world-placeholders-');
  const store = openWorldStore(worldStorePath(dir), budgets);
  const frames = new Map<string, Record<string, unknown>>();
  const host = new LocalWorldHost({
    definition: deckBundle(),
    worldName: 'Deck World',
    seed: 'deck-world',
    budgets,
    store,
    clock: pinnedClock(),
    send: (clientId, message) => {
      const frame = message as Record<string, unknown>;
      if (frame['type'] === 'world_state') frames.set(clientId, frame);
    },
    isOpen: () => true,
  });
  await host.start();
  for (const [clientId, seat] of [['c1', 1], ['c2', 2]] as const) {
    await host.handleMessage(clientId, { type: 'hello' });
    await host.handleMessage(clientId, { type: 'attach', seat });
  }
  const elementIdKey = store.elementIdKey();
  await host.close();
  return { frames, elementIdKey };
}

function pageView(frame: Record<string, unknown>): unknown {
  const page = useWorldHost({ post: () => {}, orders: createOrderBook({ storage: null }) });
  page.handleMessage({ origin: window.location.origin, source: window.parent, data: { ...frame, source: WORLD_HOST_SOURCE } } as MessageEvent);
  return page.view.value;
}

describe('a world state frame carries the shared body and the seat its own placeholder ids (#1326)', () => {
  it('sends both seats the same body, and each page fills in exactly what the harness projects for it', async () => {
    const { frames, elementIdKey } = await hostFrames();
    const one = frames.get('c1')!;
    const two = frames.get('c2')!;

    expect(JSON.stringify(one['view'])).toBe(JSON.stringify(two['view']));
    expect(one['placeholders']).toHaveLength(CARDS);
    expect(two['placeholders']).toHaveLength(CARDS);
    expect(one['placeholders']).not.toEqual(two['placeholders']);

    const world = await createTestWorld({ definition: deckBundle(), seed: 'deck-world', elementIdKey, now: TEST_WORLD_EPOCH, watching: [1, 2] });
    expect(pageView(one)).toEqual((await world.getPlayerView(1)).view);
    expect(pageView(two)).toEqual((await world.getPlayerView(2)).view);
    await world.close();
  });
});
