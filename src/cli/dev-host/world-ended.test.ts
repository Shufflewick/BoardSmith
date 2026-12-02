import { describe, expect, it } from 'vitest';

import { Game, Player, Space, type GameElement, type GameOptions } from '../../engine/index.js';
import {
  WorldRefusal,
  worldAction,
  worldBudgets,
  worldClockAction,
  type WorldDefinition,
} from '../../world/index.js';
import {
  ResidentWorld,
  worldSeatPlayer,
  type WorldHostClock,
  type WorldStore,
} from '../../world/host/index.js';
import { openWorldStore, worldStorePath } from './world-store.js';
import { createMemoryWorldStore } from '../../testing/memory-world-store.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { TEST_WORLD_ELEMENT_ID_KEY } from '../../engine/element/world-element-id-key.test-helper.js';
import { leaveNothing } from '../../world/departure.test-helper.js';

const MINUTE = 60_000;
const OPENED = 1_700_000_000_000;

class Ledger extends Space<Season> {
  marks = '';
}

class Season extends Game<Season, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Ledger]);
  }
}

const LEDGER = 'ledger';

function write(world: { partition(name: string): GameElement }, mark: string): void {
  const ledger = world.partition(LEDGER) as Ledger;
  ledger.marks = ledger.marks === '' ? mark : `${ledger.marks},${mark}`;
}

const note = worldAction<Season>('note')
  .prompt('Note')
  .needs(() => [LEDGER])
  .execute((_args, { world }) => write(world, 'note'));

const close = worldAction<Season>('close')
  .prompt('Close the season')
  .needs(() => [LEDGER])
  .execute((_args, { world }) => {
    write(world, 'close');
    world.schedule({ delayMs: MINUTE, action: 'beat' });
    world.complete();
  });

const beat = worldClockAction<Season>('beat')
  .needs(() => [LEDGER])
  .execute((_args, { world }) => write(world, 'beat'));

const expire = worldClockAction<Season>('expire')
  .needs(() => [LEDGER])
  .execute((_args, { world }) => {
    write(world, 'expire');
    world.complete();
  });

const arm = worldClockAction<Season>('arm')
  .needs(() => [])
  .execute((args, { world }) => {
    if (args.mode === 'recurring-expiry') {
      world.schedule({ delayMs: MINUTE, everyMs: MINUTE, action: 'expire' });
      return;
    }
    world.schedule({ key: 'heartbeat', delayMs: MINUTE, everyMs: MINUTE, action: 'beat' });
    if (args.mode === 'expiring') {
      world.schedule({ delayMs: MINUTE / 2, action: 'expire' });
      world.schedule({ delayMs: 3 * MINUTE, action: 'beat' });
    }
  });

const arrive = worldClockAction<Season>('arrive')
  .needs(() => [LEDGER])
  .execute((_args, { world }) => write(world, 'arrive'));

function bundle(world: Partial<WorldDefinition> = {}): ConstructorParameters<typeof ResidentWorld>[0]['definition'] {
  return {
    gameClass: Season,
    gameType: 'season',
    displayName: 'Season',
    world: {
      maxPlayers: 1,
      genesis: (game: Game): Record<string, GameElement> => ({ [LEDGER]: game.create(Ledger, 'ledger') }),
      view: () => [LEDGER],
      actions: [note, close, beat, expire, arm, arrive, leaveNothing],
      vacate: 'leave',
      ...world,
    } as WorldDefinition,
  } as ConstructorParameters<typeof ResidentWorld>[0]['definition'];
}

function handClock(): WorldHostClock & { set(to: number): void } {
  let now = OPENED;
  return {
    now: () => now,
    arm: () => {},
    yieldTurn: () => new Promise<void>((resolve) => setImmediate(resolve)),
    set(to) {
      now = to;
    },
  };
}

const PLAYER = worldSeatPlayer(1);

function over(store: WorldStore, definition = bundle()) {
  const clock = handClock();
  let minted = 0;
  const world = new ResidentWorld({
    definition,
    seed: 'season',
    budgets: worldBudgets(),
    store,
    clock,
    presence: () => [],
    mintId: () => `event-${++minted}`,
  });
  return { world, clock };
}

async function opened(store: WorldStore) {
  const clock = handClock();
  let minted = 0;
  const world = new ResidentWorld({
    definition: bundle(),
    seed: 'season',
    budgets: worldBudgets(),
    store,
    clock,
    presence: () => [],
    mintId: () => `event-${++minted}`,
  });
  await world.start();
  world.seat(PLAYER, 1);
  let orders = 0;
  return {
    world,
    clock,
    take: (action: string) =>
      world.run(() =>
        world.command({ player: PLAYER, order: { id: `order-${++orders}`, at: world.now() }, action }),
      ),
    marks: async () => {
      const stored = await store.read(LEDGER);
      return (stored?.json as { attributes?: { marks?: string } }).attributes?.marks ?? '';
    },
  };
}

async function expectEnded(sent: Promise<unknown>): Promise<void> {
  const refusal = await sent.then(
    () => null,
    (error: unknown) => error,
  );
  expect(refusal).toBeInstanceOf(WorldRefusal);
  expect((refusal as WorldRefusal).code).toBe('world-ended');
  expect((refusal as WorldRefusal).message).toBe(
    "This world's season has ended, so it no longer answers commands.",
  );
}

function sqliteStore(): WorldStore {
  const dir = tempTree('bs-world-ended-');
  return openWorldStore(worldStorePath(dir), worldBudgets());
}

const STORES: ReadonlyArray<readonly [string, () => WorldStore]> = [
  ['the dev host SQLite store', sqliteStore],
  ['the testing memory store', () => createMemoryWorldStore(TEST_WORLD_ELEMENT_ID_KEY, worldBudgets())],
];

describe.each(STORES)('an ended world, on %s (#395)', (_name, makeStore) => {
  it('refuses every later command with world-ended, and runs none of it', async () => {
    const store = makeStore();
    const { world, take, marks } = await opened(store);
    await take('note');
    await take('close');

    expect(world.completed).toBe(true);
    await expectEnded(take('note'));
    await expectEnded(take('close'));
    expect(await marks()).toBe('note,close');
    await world.close();
  });

  it('empties the queue in the ending, so no event fires and nothing re-arms', async () => {
    const store = makeStore();
    const { world, take, marks } = await opened(store);
    await world.run(() => world.clockCommand('arm', { mode: 'heartbeat' }));
    expect(store.pendingEvents()).toHaveLength(1);

    await take('close');

    expect(store.pendingEvents()).toEqual([]);
    expect(await world.run(() => world.fireDue())).toBeNull();
    expect(await marks()).toBe('close');
    await world.close();
  });

  it('stops a drain at the event that ended it and clears what was queued behind', async () => {
    const store = makeStore();
    const { world, clock, marks } = await opened(store);
    await world.run(() => world.clockCommand('arm', { mode: 'expiring' }));

    clock.set(OPENED + 5 * MINUTE);
    await world.run(() => world.fireDue());

    expect(world.completed).toBe(true);
    expect(await marks()).toBe('expire');
    expect(store.pendingEvents()).toEqual([]);
    await world.close();
  });

  it('runs one occurrence of a recurring ending, not every one that is due', async () => {
    const store = makeStore();
    const { world, clock, marks } = await opened(store);
    await world.run(() => world.clockCommand('arm', { mode: 'recurring-expiry' }));

    clock.set(OPENED + 5 * MINUTE);
    await world.run(() => world.fireDue());

    expect(await marks()).toBe('expire');
    expect(store.pendingEvents()).toEqual([]);
    await world.close();
  });

  it("runs none of the clock's own commands, such as a presence hook", async () => {
    const store = makeStore();
    const { world, take, marks } = await opened(store);
    await take('close');

    await world.run(() => world.clockCommand('arrive', {}));

    expect(await marks()).toBe('close');
    await world.close();
  });

  it('still answers views', async () => {
    const store = makeStore();
    const { world, take } = await opened(store);
    await take('close');

    const views = await world.run(() => world.viewsFor([PLAYER]));
    expect(views.failed).toEqual({});
    expect(JSON.stringify(views.seatFor(PLAYER).view)).toContain('close');
    await world.close();
  });

  it('refuses to record a second ending', async () => {
    const store = makeStore();
    const { world, take } = await opened(store);
    await take('close');

    await expect(
      store.writeCheckpoint({ partitions: {}, nextElementId: store.nextElementId() ?? 0 }, { endedAt: OPENED }),
    ).rejects.toThrow('This world has already ended');
    await world.close();
  });
});

describe('an ended dev world after a restart (#395)', () => {
  it('is still complete, and still refuses commands', async () => {
    const dir = tempTree('bs-world-ended-restart-');
    const path = worldStorePath(dir);
    const first = await opened(openWorldStore(path, worldBudgets()));
    await first.world.run(() => first.world.clockCommand('arm', { mode: 'heartbeat' }));
    await first.take('close');
    await first.world.close();

    const store = openWorldStore(path, worldBudgets());
    expect(store.endedAt()).toBe(OPENED);
    const second = await opened(store);
    expect(second.world.completed).toBe(true);
    await expectEnded(second.take('note'));
    expect(store.pendingEvents()).toEqual([]);
    expect(await second.marks()).toBe('close');
    await second.world.close();
  });
});

const REOPENABLE_STORES: ReadonlyArray<readonly [string, () => () => WorldStore]> = [
  [
    'the dev host SQLite store',
    () => {
      const path = worldStorePath(tempTree('bs-world-ended-400-'));
      return () => openWorldStore(path, worldBudgets());
    },
  ],
  [
    'the testing memory store',
    () => {
      const store = createMemoryWorldStore(TEST_WORLD_ELEMENT_ID_KEY, worldBudgets());
      return () => store;
    },
  ],
];

describe.each(REOPENABLE_STORES)('an ended world offered a new state version, on %s (#400)', (_name, storeAt) => {
  it('is not migrated, refuses in the platform words, and is left exactly as it ended', async () => {
    const open = storeAt();
    const first = await opened(open());
    await first.take('note');
    await first.take('close');
    await first.world.close();

    let migrationRan = false;
    const store = open();
    const { world } = over(
      store,
      bundle({
        stateVersion: 1,
        migration: {
          from: 0,
          partition: () => {
            migrationRan = true;
          },
        },
      }),
    );
    const refusal = await world.start().then(
      () => null,
      (error: unknown) => error,
    );

    expect(migrationRan, 'the migration ran on an ended world').toBe(false);
    expect(refusal).toBeInstanceOf(WorldRefusal);
    expect((refusal as WorldRefusal).code).toBe('world-ended');
    const message = (refusal as WorldRefusal).message;
    expect(message).toContain(
      "This world's season has already ended, so there are no rules left for it to run. " +
        'A finished season keeps the version it played on.',
    );
    expect(message).toContain('state version 0');
    expect(message).toContain('boardsmith dev --reset');
    expect(store.stateVersion()).toBe(0);
    expect(store.endedAt()).toBe(OPENED);
    const stored = await store.read(LEDGER);
    expect((stored?.json as { attributes?: { marks?: string } }).attributes?.marks).toBe('note,close');
    await world.close();
  });

  it('still opens on rules that declare the version it ended on', async () => {
    const open = storeAt();
    const first = await opened(open());
    await first.take('close');
    await first.world.close();

    const { world } = over(open());
    await expect(world.start()).resolves.toBeUndefined();
    expect(world.completed).toBe(true);
    await world.close();
  });
});
