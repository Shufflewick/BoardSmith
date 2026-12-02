import { describe, expect, it, beforeEach } from 'vitest';

import {
  Game,
  Player,
  Space,
  type ActionDefinition,
  type GameElement,
  type GameOptions,
} from '../../engine/index.js';
import {
  worldAction,
  worldBudgets,
  type StoredPartition,
  type WorldDefinition,
} from '../../world/index.js';
import { openWorldStore, worldStorePath, type LocalWorldStore } from './world-store.js';
import type { WorldHostClock } from './node-world-clock.js';
import { LocalWorldHost } from './world-host.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { leaveNothing } from '../../world/departure.test-helper.js';

class Hearth extends Space<Hamlet> {
  logs = 0;
}

class Ledger extends Space<Hamlet> {
  entries = 0;
}

class Hamlet extends Game<Hamlet, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Hearth, Ledger]);
  }
}

const HEARTH = 'hearth';
const SEATS = [1, 2, 3, 4] as const;
const ledgerOf = (seat: number): string => `ledger-${seat}`;

const tally = worldAction<Hamlet>('tally')
  .prompt('Write a line in your own book')
  .needs(({ player }) => [ledgerOf(player.seat)])
  .execute((_args, ctx) => {
    (ctx.world.partition(ledgerOf(ctx.player.seat)) as Ledger).entries += 1;
  });

const HAMLET_ACTIONS: readonly ActionDefinition[] = [tally];

function hamletBlock(): WorldDefinition {
  return {
    maxPlayers: 4,
    genesis: (game) => ({
      [HEARTH]: game.create(Hearth, 'hearth') as GameElement,
      ...Object.fromEntries(
        SEATS.map((seat) => [ledgerOf(seat), game.create(Ledger, ledgerOf(seat)) as GameElement]),
      ),
    }),
    view: () => [HEARTH],
    actions: [...HAMLET_ACTIONS, leaveNothing],
    vacate: 'leave',
  } as WorldDefinition;
}

function bundle(): ConstructorParameters<typeof LocalWorldHost>[0]['definition'] {
  return {
    gameClass: Hamlet,
    gameType: 'hamlet',
    displayName: 'Hamlet',
    world: hamletBlock(),
  } as ConstructorParameters<typeof LocalWorldHost>[0]['definition'];
}

function testClock(): WorldHostClock {
  let now = 1_000_000;
  return {
    now: () => now,
    arm(delayMs) {
      if (delayMs !== null) now += 0;
    },
    yieldTurn: () =>
      new Promise<void>((resolve) => {
        setImmediate(resolve);
      }),
  };
}

interface GatedStore {
  readonly store: LocalWorldStore;
  hold(name: string): void;
  release(name: string): void;
}

function gated(store: LocalWorldStore): GatedStore {
  const held = new Map<string, { wait: Promise<void>; open: () => void }>();
  const wrapped: LocalWorldStore = {
    ...store,
    async read(name: string): Promise<StoredPartition | undefined> {
      await held.get(name)?.wait;
      return store.read(name);
    },
  };
  return {
    store: wrapped,
    hold(name) {
      let open = (): void => {};
      const wait = new Promise<void>((resolve) => {
        open = resolve;
      });
      held.set(name, { wait, open });
    },
    release(name) {
      const gate = held.get(name);
      held.delete(name);
      gate?.open();
    },
  };
}

// Several macrotask turns, since the host's work is a chain of awaits over SQLite reads.
async function settle(): Promise<void> {
  for (let turn = 0; turn < 10; turn++) await new Promise((resolve) => setImmediate(resolve));
}

interface Sent {
  clientId: string;
  message: Record<string, unknown>;
}

function openHost(dir: string): {
  host: LocalWorldHost;
  sent: Sent[];
  gate: GatedStore;
} {
  const budgets = worldBudgets();
  const gate = gated(openWorldStore(worldStorePath(dir), budgets));
  const sent: Sent[] = [];
  const host = new LocalWorldHost({
    definition: bundle(),
    worldName: 'Hamlet',
    seed: 'seed',
    budgets,
    store: gate.store,
    clock: testClock(),
    send: (clientId, message) => sent.push({ clientId, message: message as Record<string, unknown> }),
    isOpen: () => true,
  });
  return { host, sent, gate };
}

function framesOf(sent: readonly Sent[], clientId: string, type: string): Record<string, unknown>[] {
  return sent.filter((s) => s.clientId === clientId && s.message.type === type).map((s) => s.message);
}

function last(sent: readonly Sent[], clientId: string, type: string): Record<string, unknown> | undefined {
  return framesOf(sent, clientId, type).at(-1);
}

// Genesis leaves everything resident, so only a closed and reopened world shows what an offer reads.
async function launchedAndClosed(dir: string): Promise<void> {
  const opened = openHost(dir);
  await opened.host.start();
  await opened.host.close();
}

let dir: string;
beforeEach(async () => {
  dir = tempTree('bs-world-publication-');
  await launchedAndClosed(dir);
});

describe('#244: the committed projection does not wait on action-offer enumeration', () => {
  it('reaches every watcher while one seat\'s offers are still blocked', async () => {
    const { host, sent, gate } = openHost(dir);
    await host.start();
    await host.handleMessage('c1', { type: 'hello' });
    await host.handleMessage('c2', { type: 'attach', seat: 2 });
    const mark = sent.length;

    gate.hold(ledgerOf(3));
    let finished = false;
    const switching = host.handleMessage('c1', { type: 'attach', seat: 3 }).then(() => {
      finished = true;
    });
    await settle();

    expect(finished).toBe(false);
    const held = sent.slice(mark);
    expect(framesOf(held, 'c1', 'world_state')).toHaveLength(1);
    expect(framesOf(held, 'c2', 'world_state')).toHaveLength(1);
    expect(framesOf(held, 'c1', 'world_offers')).toHaveLength(0);

    gate.release(ledgerOf(3));
    await switching;

    for (const clientId of ['c1', 'c2']) {
      const state = last(sent, clientId, 'world_state');
      const offers = last(sent, clientId, 'world_offers');
      expect(offers).toBeDefined();
      expect(typeof state?.revision).toBe('number');
      expect(offers?.revision).toBe(state?.revision);
    }
    expect((last(sent, 'c1', 'world_offers')?.actions as Array<{ name: string }>).map((o) => o.name))
      .toEqual(['tally']);

    await host.close();
  });

  it('moves the revision when the world commits, so an earlier offer cannot answer for it', async () => {
    const { host, sent } = openHost(dir);
    await host.start();
    await host.handleMessage('c1', { type: 'hello' });

    const before = last(sent, 'c1', 'world_state')?.revision as number;
    const offeredBefore = last(sent, 'c1', 'world_offers')?.revision as number;
    expect(offeredBefore).toBe(before);

    await host.handleMessage('c1', {
      type: 'action',
      order: { id: 'order-1', at: 0 },
      requestId: 'r1',
      action: 'tally',
      args: {},
    });

    const after = last(sent, 'c1', 'world_state')?.revision as number;
    expect(after).toBeGreaterThan(before);
    expect(last(sent, 'c1', 'world_offers')?.revision).toBe(after);

    await host.close();
  });
});
