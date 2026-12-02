import { describe, expect, it, beforeEach } from 'vitest';

import {
  Game,
  Player,
  Space,
  type ActionDefinition,
  type GameOptions,
  type GameElement,
} from '../../engine/index.js';
import {
  worldAction,
  worldBudgets,
  worldClockAction,
  type WorldBudgets,
  type WorldDefinition,
} from '../../world/index.js';
import { openWorldStore, worldStorePath, type LocalWorldStore } from './world-store.js';
import type { WorldHostClock } from './node-world-clock.js';
import { LocalWorldHost, devWorldPlayer } from './world-host.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { leaveNothing } from '../../world/departure.test-helper.js';

const DAY = 86_400_000;

// Fills a tight partition budget, so the rollback case can make the host's write fail after the handler ran.
const KEEPSAKE = 'x'.repeat(512);

class Estate extends Space<Homestead> {
  holdings = 0;
  razed = 0;
  keepsake = '';
}

class Homestead extends Game<Homestead, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Estate]);
  }
}

const estate = (seat: number): string => `estate:${seat}`;

const build = worldAction<Homestead>('build')
  .prompt('Put something up')
  .needs(({ player }) => [estate(player.seat)])
  .execute((_args, ctx) => {
    (ctx.world.partition(estate(ctx.player.seat)) as Estate).holdings += 1;
  });

const abandon = worldAction<Homestead>('abandon')
  .prompt('Walk away and let the world take it')
  .needs(({ player }) => [estate(player.seat)])
  .execute((_args, ctx) => {
    ctx.world.schedule({
      key: `reap:${ctx.player.seat}`,
      delayMs: DAY,
      everyMs: DAY,
      action: 'reap',
      args: { chair: ctx.player.seat },
    });
  });

const reap = worldClockAction<Homestead>('reap')
  .prompt('Take the estate of whoever stopped playing')
  .about(({ args }) => Number(args.chair))
  .needs(({ args }) => [estate(Number(args.chair))])
  .execute((args, { world }) => {
    const seat = Number(args.chair);
    const held = world.partition(estate(seat)) as Estate;
    held.holdings = 0;
    held.razed += 1;
    held.keepsake = KEEPSAKE;
    world.vacate(seat);
  });

const arrivals: number[] = [];
const greet = worldClockAction<Homestead>('greet')
  .prompt('The clock tells the world a seat arrived')
  .needs(({ args }) => [estate(Number(args.seat))])
  .execute((args) => {
    arrivals.push(Number(args.seat));
  });

const joins: number[] = [];
const welcome = worldClockAction<Homestead>('welcome')
  .prompt('The clock tells the world a seat was assigned')
  .needs(({ args }) => [estate(Number(args.seat))])
  .execute((args) => {
    joins.push(Number(args.seat));
  });

const HOMESTEAD_ACTIONS: readonly ActionDefinition[] = [build, abandon, reap, greet, welcome];

function bundle(
  presence?: WorldDefinition['presence'],
  referral?: WorldDefinition['referral'],
): ConstructorParameters<typeof LocalWorldHost>[0]['definition'] {
  return {
    gameClass: Homestead,
    gameType: 'homestead',
    displayName: 'Homestead',
    world: {
      maxPlayers: 4,
      genesis: (game: Game) => {
        const roots: Record<string, GameElement> = {};
        for (const seat of [1, 2]) roots[estate(seat)] = game.create(Estate, `estate${seat}`);
        return roots;
      },
      view: (seat: number) => [estate(seat)],
      actions: [...HOMESTEAD_ACTIONS, leaveNothing],
      vacate: 'leave',
      vacateByClock: 'reap',
      presence,
      referral,
    } as WorldDefinition,
  } as ConstructorParameters<typeof LocalWorldHost>[0]['definition'];
}

function testClock(): WorldHostClock & { advance(ms: number): void } {
  let now = 1_000_000;
  let armed: { fire: () => void } | null = null;
  return {
    now: () => now,
    arm(delayMs, fire) {
      armed = delayMs === null ? null : { fire };
    },
    yieldTurn: () =>
      new Promise<void>((resolve) => {
        setImmediate(resolve);
      }),
    advance(ms) {
      now += ms;
      const pending = armed;
      armed = null;
      pending?.fire();
    },
  };
}

interface Sent {
  clientId: string;
  message: Record<string, unknown>;
}

let orderCounter = 0;
function nextOrder(): { id: string; at: number } {
  orderCounter += 1;
  return { id: `order-${orderCounter}`, at: 0 };
}

let dir: string;
beforeEach(() => {
  dir = tempTree('bs-world-vacancy-');
  arrivals.length = 0;
  joins.length = 0;
});

async function opened(
  budgets: WorldBudgets = worldBudgets(),
  presence?: WorldDefinition['presence'],
  referral?: WorldDefinition['referral'],
): Promise<{
  host: LocalWorldHost;
  store: LocalWorldStore;
  sent: Sent[];
  clock: ReturnType<typeof testClock>;
}> {
  const store = openWorldStore(worldStorePath(dir), budgets);
  const sent: Sent[] = [];
  const clock = testClock();
  const host = new LocalWorldHost({
    definition: bundle(presence, referral),
    worldName: 'Homestead',
    seed: 'seed',
    budgets,
    store,
    clock,
    send: (clientId, message) => sent.push({ clientId, message: message as Record<string, unknown> }),
    isOpen: () => true,
  });
  await host.start();
  await host.handleMessage('c1', { type: 'hello' });
  return { host, store, sent, clock };
}

async function send(host: LocalWorldHost, action: string): Promise<void> {
  await host.handleMessage('c1', {
    type: 'action',
    order: nextOrder(),
    requestId: `r-${action}-${orderCounter}`,
    action,
    args: {},
  });
}

function onDisk(): LocalWorldStore {
  return openWorldStore(worldStorePath(dir), worldBudgets());
}

async function storedEstate(
  store: LocalWorldStore,
  seat: number,
): Promise<{ holdings: number; razed: number }> {
  const stored = await store.read(estate(seat));
  const attributes = (stored?.json as { attributes?: Record<string, number> }).attributes ?? {};
  return { holdings: attributes.holdings ?? 0, razed: attributes.razed ?? 0 };
}

describe('#278: a scheduled vacancy releases the seat it finalized', () => {
  it('writes the release into the same checkpoint as the razing and the settlement', async () => {
    const { host, store, clock } = await opened();

    await send(host, 'build');
    await send(host, 'abandon');
    expect(store.seats()).toEqual([{ player: devWorldPlayer(1), seat: 1 }]);

    clock.advance(DAY);
    await host.settled();

    expect(await storedEstate(store, 1)).toEqual({ holdings: 0, razed: 1 });
    expect(store.pendingEvents().map((event) => event.due)).toEqual([clock.now() + DAY]);
    expect(store.seats()).toEqual([]);
    await host.close();
  });

  it('answers a point read about the freed chair as empty, so the next holder is a newcomer', async () => {
    const { host, store, clock } = await opened();

    await send(host, 'build');
    await send(host, 'abandon');
    clock.advance(DAY);
    await host.settled();

    expect(store.activityOf(1)).toMatchObject({ seat: 1, at: null, tenancy: 'empty' });
    expect(store.activityOf(2)).toMatchObject({ seat: 2, tenancy: 'empty' });
    await host.close();
  });

  it('keeps the release across a cold reopen, because a host builds its roster from the store', async () => {
    const first = await opened();
    await send(first.host, 'abandon');
    first.clock.advance(DAY);
    await first.host.settled();
    await first.host.close();

    const store = onDisk();
    expect(store.seats()).toEqual([]);
    expect(await storedEstate(store, 1)).toEqual({ holdings: 0, razed: 1 });
    store.close();
  });

  it('frees ONE chair when the same teardown is drained again', async () => {
    const { host, store, clock } = await opened();

    await send(host, 'abandon');
    clock.advance(DAY);
    await host.settled();
    clock.advance(DAY);
    await host.settled();

    expect(await storedEstate(store, 1)).toEqual({ holdings: 0, razed: 2 });
    expect(store.seats()).toEqual([]);
    await host.close();
  });

  it('leaves the chair HELD when the checkpoint carrying its release refuses', async () => {
    const { host, store, sent, clock } = await opened(worldBudgets({ partitionMaxBytes: 512 }));

    await send(host, 'build');
    await send(host, 'abandon');
    clock.advance(DAY);
    await host.settled();

    expect(store.seats()).toEqual([{ player: devWorldPlayer(1), seat: 1 }]);
    expect(await storedEstate(store, 1)).toEqual({ holdings: 1, razed: 0 });
    expect(store.pendingEvents()).toHaveLength(1);
    expect(
      sent.some((one) => String(one.message.message ?? '').includes('"reap" refused')),
    ).toBe(true);
    await host.close();
  });

  it('tells the page watching that seat that the world took its chair', async () => {
    const { host, sent, clock } = await opened();

    await send(host, 'abandon');
    const before = sent.length;
    clock.advance(DAY);
    await host.settled();

    const told = sent
      .slice(before)
      .filter((one) => one.clientId === 'c1' && one.message.type === 'world_notice')
      .map((one) => String(one.message.message));
    expect(told.some((message) => message.includes('seat 1'))).toBe(true);
    await host.close();
  });

  it('announces the next page to take the freed chair as an arrival, because it holds a new player (#331)', async () => {
    const { host, clock } = await opened(worldBudgets(), { onArrive: 'greet' });

    await send(host, 'abandon');
    clock.advance(DAY);
    await host.settled();
    await host.handleMessage('c1', { type: 'attach', seat: 1 });

    expect(arrivals).toEqual([1, 1]);
    await host.close();
  });

  it('runs referral.onJoin again for the next page to take the freed chair, because it is a new assignment (#1583)', async () => {
    const { host, clock } = await opened(worldBudgets(), undefined, {
      founding: 'build',
      onGrant: 'greet',
      onJoin: 'welcome',
    });

    await send(host, 'abandon');
    clock.advance(DAY);
    await host.settled();
    await host.handleMessage('c1', { type: 'attach', seat: 1 });

    expect(joins).toEqual([1, 1]);
    await host.close();
  });
});
