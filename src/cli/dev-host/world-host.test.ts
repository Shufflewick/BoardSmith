import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';

import { createRequire } from 'node:module';

import {
  Game,
  Player,
  Space,
  type ActionDefinition,
  type GameOptions,
  type GameElement,
  WORLD_PARTITION_ID_FLOOR,
  PlayerFacingError,
} from '../../engine/index.js';
import {
  WorldRefusal,
  worldAction,
  worldBudgets,
  worldClockAction,
  WORLD_PRESENCE_DEFAULT_GRACE_MS,
  type WorldBudgets,
  type WorldDefinition,
  type WorldActionOffer,
  type WorldMigration,
} from '../../world/index.js';
import { openWorldStore, worldStorePath, type LocalWorldStore } from './world-store.js';
import type { WorldHostClock } from './node-world-clock.js';
import { LocalWorldHost, devWorldPlayer, type WorldDevRequest } from './world-host.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { vaultBundle } from '../../testing/test-world.test-helper.js';
import { worldElementIds } from '../../engine/element/element-ids.js';
import { leaveNothing } from '../../world/departure.test-helper.js';

function execOnStore(path: string, ...statements: string[]): void {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
    DatabaseSync: new (file: string) => { exec(sql: string): void; close(): void };
  };
  const db = new DatabaseSync(path);
  try {
    for (const sql of statements) db.exec(sql);
  } finally {
    db.close();
  }
}

// Written through SQLite directly, because the store only ever writes its current layout.
function rewindStoreToLayout7(path: string): void {
  execOnStore(
    path,
    "DELETE FROM meta WHERE key = 'elementIdKey'",
    "UPDATE meta SET value = '7' WHERE key = 'schemaVersion'",
  );
}

function lowerAllocationStamp(path: string, nextElementId: number): void {
  execOnStore(path, `UPDATE meta SET value = '${nextElementId}' WHERE key = 'nextElementId'`);
}

class Hearth extends Space<Village> {
  logs = 0;
  burns = 0;
}

class Village extends Game<Village, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Hearth]);
  }
}

const HEARTH = 'hearth';

const chop = worldAction<Village>('chop')
  .prompt('Cut a log')
  .needs(() => [HEARTH])
  .execute((_args, ctx) => {
    const hearth = ctx.world.partition(HEARTH) as Hearth;
    hearth.logs += 1;
    ctx.world.emit(
      HEARTH,
      { chopped: ctx.player.seat, logs: hearth.logs },
      `Seat ${ctx.player.seat} cut a log.`,
    );
  });

const bank = worldAction<Village>('bank')
  .prompt('Bank a log on a slow burn')
  .needs(() => [HEARTH])
  .execute((_args, ctx) => {
    (ctx.world.partition(HEARTH) as Hearth).logs += 1;
    ctx.world.schedule({ delayMs: 600_000, action: 'burn', args: {} });
    ctx.world.emit(HEARTH, { banked: true });
  });

const burn = worldClockAction<Village>('burn')
  .prompt('The fire takes what was banked')
  .needs(() => [HEARTH])
  .execute((_args, ctx) => {
    const hearth = ctx.world.partition(HEARTH) as Hearth;
    hearth.burns += 1;
    ctx.world.emit(HEARTH, { burned: hearth.burns });
  });

let seenActivity: unknown = 'never ran';

const look = worldAction<Village>('look')
  .prompt('Check how long you have been away')
  .needs(() => [HEARTH])
  .execute((_args, ctx) => {
    seenActivity = ctx.world.activity;
  });

const overreach = worldAction<Village>('overreach')
  .prompt('Ask for something the world will not give')
  .needs(() => [HEARTH])
  .execute(() => {
    throw new PlayerFacingError('The village has nothing for you.');
  });

const arms = (key: string, action: string, delayMs: number) => (_args: unknown, ctx: any) => {
  ctx.world.schedule({ delayMs, key, action, args: {} });
};

const armReap = worldAction<Village>('arm-reap')
  .prompt('Arm the reaper against yourself')
  .needs(() => [HEARTH])
  .execute(arms('reap', 'reap', 600_000));

const armSow = worldAction<Village>('arm-sow')
  .prompt('Ask the world to set its own alarm')
  .needs(() => [HEARTH])
  .execute(arms('sow', 'sow', 300_000));

const sow = worldClockAction<Village>('sow')
  .prompt('The world sets its own alarm')
  .needs(() => [HEARTH])
  .execute(arms('reap', 'reap', 600_000));

const reap = worldClockAction<Village>('reap')
  .prompt('Take the empire of whoever stopped playing')
  .needs(() => [HEARTH])
  .execute((_args, ctx) => {
    seenActivity = ctx.world.activity;
  });

const stack = worldAction<Village>('stack')
  .prompt('Stack the logs where they fell')
  .needs(() => [HEARTH])
  .execute((_args, ctx) => {
    const hearth = ctx.world.partition(HEARTH) as Hearth;
    hearth.create(Hearth, `pile-${hearth.logs}`);
    hearth.logs += 1;
  });

const VILLAGE_ACTIONS: readonly ActionDefinition[] = [chop, bank, burn, stack, leaveNothing];

const ACTIVITY_ACTIONS: readonly ActionDefinition[] = [
  chop,
  look,
  overreach,
  armReap,
  armSow,
  sow,
  reap,
  leaveNothing,
];

function worldBlock(overrides: Partial<WorldDefinition> = {}): WorldDefinition {
  return {
    maxPlayers: 4,
    genesis: (game) => ({ [HEARTH]: game.create(Hearth, 'hearth') as GameElement }),
    view: () => [HEARTH],
    actions: VILLAGE_ACTIONS,
    vacate: 'leave',
    ...overrides,
  } as WorldDefinition;
}

function bundle(overrides: Record<string, unknown> = {}) {
  return {
    gameClass: Village,
    gameType: 'village',
    displayName: 'Village',
    world: worldBlock(),
    ...overrides,
  } as ConstructorParameters<typeof LocalWorldHost>[0]['definition'];
}

function testClock(): WorldHostClock & { advance(ms: number): void; fireArmed(): void; armedDelay: number | null } {
  let now = 1_000_000;
  let armed: { delayMs: number; fire: () => void } | null = null;
  return {
    now: () => now,
    arm(delayMs, fire) {
      armed = delayMs === null ? null : { delayMs, fire };
    },
    yieldTurn: () =>
      new Promise<void>((resolve) => {
        setImmediate(resolve);
      }),
    get armedDelay() {
      return armed === null ? null : armed.delayMs;
    },
    advance(ms) {
      now += ms;
    },
    fireArmed() {
      const pending = armed;
      armed = null;
      pending?.fire();
    },
  };
}

let orderCounter = 0;
function nextOrder(): { id: string; at: number } {
  orderCounter += 1;
  return { id: `order-${orderCounter}`, at: 0 };
}

function stackOrder(requestId: string): WorldDevRequest {
  return { type: 'action', order: nextOrder(), requestId, action: 'stack', args: {} };
}

interface Sent {
  clientId: string;
  message: Record<string, unknown>;
}

function openHost(options: {
  dir: string;
  definition?: ConstructorParameters<typeof LocalWorldHost>[0]['definition'];
  clock?: WorldHostClock;
  budgets?: WorldBudgets;
  hostWork?: ConstructorParameters<typeof LocalWorldHost>[0]['hostWork'];
}): {
  host: LocalWorldHost;
  store: LocalWorldStore;
  sent: Sent[];
  drop: (clientId: string) => Promise<void>;
} {
  const budgets = options.budgets ?? worldBudgets();
  const store = openWorldStore(worldStorePath(options.dir), budgets);
  const sent: Sent[] = [];
  const shut = new Set<string>();
  let host: LocalWorldHost;
  try {
    host = new LocalWorldHost({
      definition: options.definition ?? bundle(),
      worldName: 'Village',
      seed: 'seed',
      budgets,
      store,
      clock: options.clock ?? testClock(),
      ...(options.hostWork === undefined ? {} : { hostWork: options.hostWork }),
      send: (clientId, message) => sent.push({ clientId, message: message as Record<string, unknown> }),
      isOpen: (clientId) => !shut.has(clientId),
    });
  } catch (error) {
    // An open store keeps its files, which Windows then cannot remove with the test's folder.
    store.close();
    throw error;
  }
  const drop = (clientId: string): Promise<void> => {
    shut.add(clientId);
    return host.disconnect(clientId);
  };
  return { host, store, sent, drop };
}

async function attached(options: Parameters<typeof openHost>[0], clientId = 'c1') {
  const opened = openHost(options);
  await opened.host.start();
  await opened.host.handleMessage(clientId, { type: 'hello' });
  return opened;
}

async function aPlayedVillage(
  worldDefinition: WorldDefinition = worldBlock(),
  verbs: readonly string[] = ['chop', 'bank'],
): Promise<void> {
  const opened = await attached({ dir, definition: bundle({ world: worldDefinition }) });
  for (const action of verbs) {
    await opened.host.handleMessage('c1', {
      type: 'action',
      order: nextOrder(),
      requestId: `r-${action}`,
      action,
      args: {},
    });
  }
  await opened.host.close();
}

function onDisk(): LocalWorldStore {
  return openWorldStore(worldStorePath(dir), worldBudgets());
}

function last(sent: Sent[], clientId: string, type: string): Record<string, unknown> | undefined {
  return [...sent].reverse().find((s) => s.clientId === clientId && s.message.type === type)?.message;
}

let dir: string;
beforeEach(() => {
  dir = tempTree('bs-world-host-');
});

describe('#167: genesis runs once, into the local store', () => {
  it('launches the world on first start and never again', async () => {
    const first = openHost({ dir });
    expect(first.store.isLaunched()).toBe(false);
    await first.host.start();
    expect(first.store.isLaunched()).toBe(true);
    expect(await first.store.read(HEARTH)).toBeDefined();
    await first.host.close();

    const second = openHost({ dir });
    await second.host.start();
    await second.host.handleMessage('c1', { type: 'hello' });
    await second.host.handleMessage('c1', { type: 'action', order: nextOrder(), requestId: 'r1', action: 'chop', args: {} });
    const state = last(second.sent, 'c1', 'world_state');
    expect(JSON.stringify(state?.view)).toContain('"logs":1');
    await second.host.close();
  });
});

describe("#482: the world's ids are keyed by the key its store holds", () => {
  it('mints opaque ids, read back to counter values only with the stored key', async () => {
    const opened = await attached({ dir });
    const hearth = (await opened.store.read(HEARTH))!;
    const id = (hearth.json as { id: number }).id;
    expect(id).not.toBe(WORLD_PARTITION_ID_FLOOR);
    expect(worldElementIds(opened.store.elementIdKey()).cursorOf(id)).toBe(WORLD_PARTITION_ID_FLOOR);
    await opened.host.close();
  });

  it('serves the same ids after a restart, because the key comes back out of the store', async () => {
    const first = await attached({ dir });
    await first.host.handleMessage('c1', { type: 'action', order: nextOrder(), requestId: 'r1', action: 'chop', args: {} });
    const before = JSON.stringify(last(first.sent, 'c1', 'world_state')?.view);
    await first.host.close();

    const second = await attached({ dir });
    const after = JSON.stringify(last(second.sent, 'c1', 'world_state')?.view);
    expect(after).toBe(before);
    await second.host.close();
  });

  it('never sends the key to a page, through any seat', async () => {
    const opened = await attached({ dir });
    const key = opened.store.elementIdKey();
    await opened.host.handleMessage('c1', { type: 'action', order: nextOrder(), requestId: 'r1', action: 'chop', args: {} });
    await opened.host.handleMessage('c2', { type: 'hello' });
    await opened.host.handleMessage('c2', { type: 'attach', seat: 2 });
    await opened.host.handleMessage('c2', { type: 'action', order: nextOrder(), requestId: 'r2', action: 'chop', args: {} });

    expect(opened.sent.length).toBeGreaterThan(0);
    expect(JSON.stringify(opened.sent)).not.toContain(key);
    await opened.host.close();
  });
});

describe('#167: an action is dispatched through its ordered declaration, then run', () => {
  it('changes the world, pushes the acting seat a new view, and narrates', async () => {
    const { host, sent } = await attached({ dir });

    await host.handleMessage('c1', { type: 'action', order: nextOrder(), requestId: 'r1', action: 'chop', args: {} });

    expect(last(sent, 'c1', 'world_response')).toMatchObject({ requestId: 'r1', ok: true });
    expect(JSON.stringify(last(sent, 'c1', 'world_state')?.view)).toContain('"logs":1');
    const narration = last(sent, 'c1', 'world_events');
    expect(JSON.stringify(narration?.events)).toContain('"chopped":1');
    expect((narration?.events as unknown[])[0]).toMatchObject({ text: 'Seat 1 cut a log.' });
    await host.close();
  });

  it('offers only the actions a player may issue', async () => {
    const { host, sent } = await attached({ dir });
    const offers = last(sent, 'c1', 'world_offers')?.actions as Array<{ name: string }>;
    expect(offers.map((o) => o.name)).toEqual(['bank', 'chop', 'stack']);
    await host.close();
  });
});

describe("#717: an event in a partition only its own seat's view names", () => {
  it('reaches that seat and nobody else', async () => {
    const { host, sent } = await attached({ dir, definition: vaultBundle() });
    for (const [clientId, seat] of [['c2', 2], ['c3', 3]] as const) {
      await host.handleMessage(clientId, { type: 'hello' });
      await host.handleMessage(clientId, { type: 'attach', seat });
    }

    await host.handleMessage('c1', { type: 'action', order: nextOrder(), requestId: 'r1', action: 'stash', args: {} });

    expect(last(sent, 'c1', 'world_events')?.events).toMatchObject([{ text: 'Seat 1 stashed a coin.' }]);
    expect(last(sent, 'c2', 'world_events')).toBeUndefined();
    expect(last(sent, 'c3', 'world_events')).toBeUndefined();
    await host.close();
  });
});

describe('#167: a seat switcher, so one person can play several seats', () => {
  it('moves a client between seats and projects each seat its own view', async () => {
    const { host, sent, store } = await attached({ dir });
    expect(last(sent, 'c1', 'world_state')?.seat).toBe(1);

    await host.handleMessage('c1', { type: 'attach', seat: 3 });
    expect(last(sent, 'c1', 'world_state')?.seat).toBe(3);

    const roster = store.seats().map((s) => s.seat);
    expect(roster).toEqual([1, 3]);
    await host.close();
  });

  it('REFUSES a seat this world does not have, in the library\'s own sentence', async () => {
    const { host, sent } = await attached({ dir });
    await host.handleMessage('c1', { type: 'attach', seat: 9 });
    expect(last(sent, 'c1', 'world_notice')?.message).toContain('this world\'s game declares maxPlayers: 4');
    await host.close();
  });
});

describe('#167: presence is the seats this host has open', () => {
  it('reports one entry per seat, and drops it when the socket goes', async () => {
    const { host, sent } = await attached({ dir });
    await host.handleMessage('c2', { type: 'hello' });
    expect(last(sent, 'c1', 'world_state')?.presence).toEqual([1, 2]);

    await host.disconnect('c2');
    expect(last(sent, 'c1', 'world_state')?.presence).toEqual([1]);
    await host.close();
  });

  it('hands the running command the same set, so a world can ask who is here', async () => {
    const seen: number[][] = [];
    const roll = worldAction<Village>('roll')
      .prompt('Call the roll')
      .needs(() => [HEARTH])
      .execute((_args, ctx) => {
        seen.push([...ctx.world.presence].sort((a, b) => a - b));
      });
    const definition = bundle({
      world: worldBlock({ actions: [...VILLAGE_ACTIONS, roll] }),
    });
    const { host } = await attached({ dir, definition });
    await host.handleMessage('c2', { type: 'hello' });
    await host.handleMessage('c1', { type: 'action', order: nextOrder(), requestId: 'r1', action: 'roll', args: {} });
    expect(seen).toEqual([[1, 2]]);
    await host.close();
  });
});

function presenceWorld(presence: WorldDefinition['presence']) {
  const told: string[] = [];
  const transition = (name: string) =>
    worldClockAction<Village>(name)
      .prompt(`The clock tells the world a seat ${name === 'greet' ? 'arrived' : 'left'}`)
      .needs(() => [HEARTH])
      .execute((args) => {
        told.push(`${args.present === true ? 'arrive' : 'depart'}:${String(args.seat)}`);
      });
  const definition = bundle({
    world: worldBlock({
      actions: [...VILLAGE_ACTIONS, transition('greet'), transition('farewell')],
      presence,
    }),
  });
  return { told, definition };
}

// Departures wait a real grace (#338), so only setTimeout is faked; setImmediate still turns.
function fakeDepartureTimers(): void {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
}

async function afterDepartureTimers(
  host: LocalWorldHost,
  ms: number = WORLD_PRESENCE_DEFAULT_GRACE_MS,
): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await host.settled();
}

async function expectSeat1DepartsAfterTheGrace(host: LocalWorldHost, told: readonly string[]): Promise<void> {
  await afterDepartureTimers(host, WORLD_PRESENCE_DEFAULT_GRACE_MS - 1);
  expect(told).toEqual(['arrive:1']);
  await afterDepartureTimers(host, 1);
  expect(told).toEqual(['arrive:1', 'depart:1']);
}

describe('#331: an arrival is a seat going from no open socket to one', () => {
  fakeDepartureTimers();

  it('a page that says hello and then attaches to the seat it holds arrives once', async () => {
    const { told, definition } = presenceWorld({ onArrive: 'greet' });
    const { host } = await attached({ dir, definition });

    await host.handleMessage('c1', { type: 'attach', seat: 1 });
    expect(told).toEqual(['arrive:1']);
    await host.close();
  });

  it('a second tab on an open seat is not an arrival, and its closing is not a departure', async () => {
    const { told, definition } = presenceWorld({ onArrive: 'greet', onDepart: 'farewell' });
    const { host, drop } = await attached({ dir, definition });

    await host.handleMessage('c2', { type: 'attach', seat: 1 });
    await drop('c2');
    await afterDepartureTimers(host);
    expect(told).toEqual(['arrive:1']);
    await host.close();
  });

  it('a tab moving onto a seat another tab holds is not an arrival there', async () => {
    const { told, definition } = presenceWorld({ onArrive: 'greet' });
    const { host } = await attached({ dir, definition });
    await host.handleMessage('c2', { type: 'hello' });

    await host.handleMessage('c2', { type: 'attach', seat: 1 });
    expect(told).toEqual(['arrive:1', 'arrive:2']);
    await host.close();
  });

  it('the last socket leaving and returning within the grace is a flap: no departure, no second arrival', async () => {
    const { told, definition } = presenceWorld({
      onArrive: 'greet',
      onDepart: 'farewell',
      departGraceMs: 60_000,
    });
    const { host, drop } = await attached({ dir, definition });

    await drop('c1');
    await host.handleMessage('c2', { type: 'hello' });
    await afterDepartureTimers(host);
    expect(told).toEqual(['arrive:1']);
    await host.close();
  });

  it('a return already queued when the departure comes due is a flap, whichever reaches the lock first', async () => {
    const { told, definition } = presenceWorld({ onArrive: 'greet', onDepart: 'farewell' });
    const { host, drop } = await attached({ dir, definition });

    // The departure timer may fire before or after the return is seated; neither may report a departure.
    await drop('c1');
    await vi.advanceTimersByTimeAsync(WORLD_PRESENCE_DEFAULT_GRACE_MS - 1);
    const returning = host.handleMessage('c2', { type: 'hello' });
    await afterDepartureTimers(host, 1);
    await returning;
    expect(told).toEqual(['arrive:1']);
    await host.close();
  });

  it('a return after the departure was delivered is a new arrival', async () => {
    const { told, definition } = presenceWorld({
      onArrive: 'greet',
      onDepart: 'farewell',
      departGraceMs: 1_000,
    });
    const { host, drop } = await attached({ dir, definition });

    await drop('c1');
    await afterDepartureTimers(host, 1_000);
    await host.handleMessage('c2', { type: 'hello' });
    expect(told).toEqual(['arrive:1', 'depart:1', 'arrive:1']);
    await host.close();
  });

  it('with no onDepart, a return is an arrival only once the seat was gone for the grace', async () => {
    const { told, definition } = presenceWorld({ onArrive: 'greet', departGraceMs: 60_000 });
    const clock = testClock();
    const { host, drop } = await attached({ dir, definition, clock });

    await drop('c1');
    clock.advance(59_999);
    await host.handleMessage('c2', { type: 'hello' });
    expect(told).toEqual(['arrive:1']);

    await drop('c2');
    clock.advance(60_000);
    await host.handleMessage('c3', { type: 'hello' });
    expect(told).toEqual(['arrive:1', 'arrive:1']);
    await host.close();
  });
});

describe('#338: the departure grace is the platform grace', () => {
  fakeDepartureTimers();

  it('an undeclared grace is a minute: a departure is delivered only once the seat was empty that long', async () => {
    const { told, definition } = presenceWorld({ onArrive: 'greet', onDepart: 'farewell' });
    const { host, drop } = await attached({ dir, definition });

    await drop('c1');
    await expectSeat1DepartsAfterTheGrace(host, told);
    await host.close();
  });

  it('an arrive-only world with no declared grace does not arrive again when a page reloads', async () => {
    const { told, definition } = presenceWorld({ onArrive: 'greet' });
    const clock = testClock();
    const { host, drop } = await attached({ dir, definition, clock });

    await drop('c1');
    clock.advance(1_000);
    await host.handleMessage('c2', { type: 'hello' });
    expect(told).toEqual(['arrive:1']);
    await host.close();
  });

  it.each([0, 500, 24 * 60 * 60 * 1000 + 1])(
    'refuses a declared grace of %sms at start, as the platform does, before anything is written',
    async (departGraceMs) => {
      const { definition } = presenceWorld({ onArrive: 'greet', departGraceMs });
      const { host, store } = openHost({ dir, definition });

      await expect(host.start()).rejects.toThrow(
        /world\.presence\.departGraceMs.*1000 through 86400000 milliseconds/s,
      );
      expect(store.isLaunched()).toBe(false);
      await host.close();
    },
  );
});

describe('#339: the told-present record is kept in the world store', () => {
  fakeDepartureTimers();

  async function acrossARestart(
    presence: WorldDefinition['presence'],
    meanwhile: (first: ReturnType<typeof openHost>, clock: ReturnType<typeof testClock>) => Promise<void> = async () => {},
  ) {
    const { told, definition } = presenceWorld(presence);
    const clock = testClock();
    const first = await attached({ dir, definition, clock });
    await meanwhile(first, clock);
    await first.host.close();
    const { host } = openHost({ dir, definition, clock });
    await host.start();
    return { told, clock, host };
  }

  it('a page that comes back after a reload is not announced again, and does not depart', async () => {
    const { told, host } = await acrossARestart({ onArrive: 'greet', onDepart: 'farewell' });

    await host.handleMessage('c1', { type: 'hello' });
    await afterDepartureTimers(host);
    expect(told).toEqual(['arrive:1']);
    await host.close();
  });

  it('an arrive-only world does not announce a page that comes back after a reload', async () => {
    const { told, clock, host } = await acrossARestart({ onArrive: 'greet' });

    clock.advance(2_000);
    await host.handleMessage('c1', { type: 'hello' });
    expect(told).toEqual(['arrive:1']);
    await host.close();
  });

  it('a seat nobody brings back departs one grace after the host started, and its return is an arrival', async () => {
    const { told, host } = await acrossARestart({ onArrive: 'greet', onDepart: 'farewell' });

    await expectSeat1DepartsAfterTheGrace(host, told);

    await host.handleMessage('c1', { type: 'hello' });
    expect(told).toEqual(['arrive:1', 'depart:1', 'arrive:1']);
    await host.close();
  });

  it('a departure still waiting out its grace when the host closed is owed after the restart', async () => {
    const { told, host } = await acrossARestart(
      { onArrive: 'greet', onDepart: 'farewell' },
      async (first) => {
        await first.drop('c1');
      },
    );

    await afterDepartureTimers(host);
    expect(told).toEqual(['arrive:1', 'depart:1']);
    await host.close();
  });

  it('an arrive-only world counts an absence nobody saw end from the start, and keeps one it saw begin', async () => {
    const { told, clock, host } = await acrossARestart({ onArrive: 'greet' }, async (first, firstClock) => {
      await first.host.handleMessage('c2', { type: 'hello' });
      await first.drop('c2');
      firstClock.advance(30_000);
    });

    clock.advance(30_000);
    await host.handleMessage('c3', { type: 'attach', seat: 2 });
    await host.handleMessage('c4', { type: 'attach', seat: 1 });
    expect(told).toEqual(['arrive:1', 'arrive:2', 'arrive:2']);
    await host.close();
  });
});

function joinWorld(presence?: WorldDefinition['presence']) {
  const told: string[] = [];
  const welcome = worldClockAction<Village>('welcome')
    .prompt('The clock tells the world a seat was assigned')
    .needs(() => [HEARTH])
    .execute((args, ctx) => {
      (ctx.world.partition(HEARTH) as Hearth).logs += 1;
      told.push(`join:${String(args.seat)}:${String(args.inviterSeat)}`);
    });
  const greet = worldClockAction<Village>('greet')
    .prompt('The clock tells the world a seat arrived')
    .needs(() => [HEARTH])
    .execute((args) => {
      told.push(`arrive:${String(args.seat)}`);
    });
  const definition = bundle({
    world: worldBlock({
      actions: [...VILLAGE_ACTIONS, welcome, greet],
      referral: { founding: 'chop', onGrant: 'burn', onJoin: 'welcome' },
      ...(presence === undefined ? {} : { presence }),
    }),
  });
  return { told, definition };
}

describe('#1583: referral.onJoin runs once when a seat is assigned', () => {
  it('runs with no inviter, before the seat is sent its first view', async () => {
    const { told, definition } = joinWorld();
    const { host, sent } = await attached({ dir, definition });

    expect(told).toEqual(['join:1:null']);
    const first = sent.find((s) => s.clientId === 'c1' && s.message.type === 'world_state');
    expect(JSON.stringify(first?.message.view)).toContain('"logs":1');
    await host.close();
  });

  it('does not run again for a second tab, a return, or a restart of the host', async () => {
    const { told, definition } = joinWorld();
    const first = await attached({ dir, definition });
    await first.host.handleMessage('c2', { type: 'attach', seat: 1 });
    await first.drop('c1');
    await first.drop('c2');
    await first.host.handleMessage('c3', { type: 'hello' });
    await first.host.close();

    const { host } = openHost({ dir, definition });
    await host.start();
    await host.handleMessage('c4', { type: 'hello' });
    expect(told).toEqual(['join:1:null']);
    await host.close();
  });

  it('runs for each seat a page is assigned through the seat switcher', async () => {
    const { told, definition } = joinWorld();
    const { host } = await attached({ dir, definition });

    await host.handleMessage('c1', { type: 'attach', seat: 2 });
    await host.handleMessage('c1', { type: 'attach', seat: 1 });
    expect(told).toEqual(['join:1:null', 'join:2:null']);
    await host.close();
  });

  it('runs before the seat arrives', async () => {
    const { told, definition } = joinWorld({ onArrive: 'greet' });
    const { host } = await attached({ dir, definition });

    expect(told).toEqual(['join:1:null', 'arrive:1']);
    await host.close();
  });
});

describe('#284: an abruptly closed connection is not worked for', () => {
  function counting(onWalk?: (seat: number) => void) {
    const walked: number[] = [];
    const warm = worldAction<Village>('warm')
      .prompt('Warm your hands')
      .condition({
        'counted as walked': (ctx) => {
          walked.push(ctx.player.seat);
          onWalk?.(ctx.player.seat);
          return true;
        },
      })
      .needs(() => [HEARTH])
      .execute(() => {});
    const definition = bundle({ world: worldBlock({ actions: [...VILLAGE_ACTIONS, warm] }) });
    return { walked, definition };
  }

  it('stops walking, projecting and presenting a seat the moment its socket closes', async () => {
    const { walked, definition } = counting();
    const { host, sent, drop } = await attached({ dir, definition });
    await host.handleMessage('c2', { type: 'hello' });
    walked.length = 0;
    const before = sent.length;

    const acting = host.handleMessage('c1', {
      type: 'action',
      order: nextOrder(),
      requestId: 'r1',
      action: 'chop',
      args: {},
    });
    const leaving = drop('c2');
    await Promise.all([acting, leaving]);

    expect(last(sent, 'c1', 'world_response')).toMatchObject({ requestId: 'r1', ok: true });
    expect(walked).not.toContain(2);
    expect(sent.slice(before).filter((frame) => frame.clientId === 'c2')).toEqual([]);
    const firstState = sent.slice(before).find(
      (frame) => frame.clientId === 'c1' && frame.message.type === 'world_state',
    );
    expect(firstState?.message.presence).toEqual([1]);
    await host.close();
  });

  it('notices a close that arrives while an earlier seat is being walked', async () => {
    // A close is an I/O callback, so it is modelled as a turn queued from inside seat 1's walk.
    let killed = false;
    let armed = false;
    let drop: (clientId: string) => Promise<void> = async () => {};
    const { walked, definition } = counting((seat) => {
      if (!armed || killed || seat !== 1) return;
      killed = true;
      setImmediate(() => {
        void drop('c3');
      });
    });
    const opened = await attached({ dir, definition });
    const { host } = opened;
    drop = opened.drop;
    await host.handleMessage('c2', { type: 'hello' });
    await host.handleMessage('c3', { type: 'hello' });
    walked.length = 0;

    armed = true;
    await host.handleMessage('c1', {
      type: 'action',
      order: nextOrder(),
      requestId: 'r1',
      action: 'chop',
      args: {},
    });
    await host.settled();

    expect(killed).toBe(true);
    expect(walked).toContain(1);
    expect(walked).not.toContain(3);
    await host.close();
  });

  it('seats nobody for a connection that closed before its hello ran', async () => {
    const { walked, definition } = counting();
    const { host, store, sent, drop } = await attached({ dir, definition });
    walked.length = 0;

    const greeting = host.handleMessage('c2', { type: 'hello' });
    const leaving = drop('c2');
    await Promise.all([greeting, leaving]);

    expect(store.seats().map((row) => row.seat)).toEqual([1]);
    expect(walked).not.toContain(2);
    expect(sent.filter((frame) => frame.clientId === 'c2')).toEqual([]);
    await host.close();
  });

  it('still applies an order its connection sent before dying', async () => {
    const { host, sent, drop } = await attached({ dir });
    await host.handleMessage('c2', { type: 'hello' });

    const acting = host.handleMessage('c2', {
      type: 'action',
      order: { id: 'dying-order', at: 0 },
      requestId: 'r1',
      action: 'chop',
      args: {},
    });
    const leaving = drop('c2');
    await Promise.all([acting, leaving]);

    expect(JSON.stringify(last(sent, 'c1', 'world_state')?.view)).toContain('"logs":1');
    await host.close();
  });
});

async function changesNothing(store: LocalWorldStore, read: () => Promise<void>): Promise<void> {
  const before = JSON.stringify(await store.read(HEARTH));
  await read();
  expect(JSON.stringify(await store.read(HEARTH))).toBe(before);
  expect(store.dirtyPartitions()).toEqual([]);
}

describe('#378: one pick, re-asked with the args bound so far', () => {
  const stack = worldAction<Village>('stack')
    .prompt('Stack the hearth')
    .needs(() => [HEARTH])
    .chooseFrom('size', { prompt: 'How big a stack?', choices: ['small', 'big'] })
    .chooseFrom('logs', {
      prompt: 'Which logs?',
      choices: ['oak', 'ash', 'elm'],
      multiSelect: ({ args }) => ({ min: 1, max: args.size === 'big' ? 3 : 1 }),
    })
    .execute(() => {});

  const stacking = () => bundle({ world: worldBlock({ actions: [...VILLAGE_ACTIONS, stack] }) });

  it('answers the cap the chosen size decides, which the offer could not know', async () => {
    const { host, sent } = await attached({ dir, definition: stacking() });

    const offered = (last(sent, 'c1', 'world_offers')!.actions as WorldActionOffer[])
      .find((offer) => offer.name === 'stack')!
      .selections.find((pick) => pick.name === 'logs')!;
    expect(offered).toEqual({ name: 'logs', type: 'choice', prompt: 'Which logs?' });

    await host.handleMessage('c1', {
      type: 'pick',
      requestId: 'p1',
      action: 'stack',
      selection: 'logs',
      args: { size: 'big' },
    });

    const answer = last(sent, 'c1', 'world_pick_result')!;
    expect(answer.ok).toBe(true);
    expect((answer.selection as { multiSelect: unknown }).multiSelect).toEqual({ min: 1, max: 3 });
    await host.close();
  });

  it('answers the OTHER cap for the other size, from the same offer', async () => {
    const { host, sent } = await attached({ dir, definition: stacking() });

    await host.handleMessage('c1', {
      type: 'pick',
      requestId: 'p1',
      action: 'stack',
      selection: 'logs',
      args: { size: 'small' },
    });

    expect((last(sent, 'c1', 'world_pick_result')!.selection as { multiSelect: unknown })
      .multiSelect).toEqual({ min: 1, max: 1 });
    await host.close();
  });

  it('changes nothing: a pick is a question, and the world is where it was', async () => {
    const { host, store } = await attached({ dir, definition: stacking() });

    await changesNothing(store, () =>
      host.handleMessage('c1', {
        type: 'pick',
        requestId: 'p1',
        action: 'stack',
        selection: 'logs',
        args: { size: 'big' },
      }),
    );
    await host.close();
  });

  it('refuses a pick from a page holding no seat, without running anything', async () => {
    const opened = openHost({ dir, definition: stacking() });
    await opened.host.start();

    await opened.host.handleMessage('c9', {
      type: 'pick',
      requestId: 'p1',
      action: 'stack',
      selection: 'logs',
      args: { size: 'big' },
    });

    expect(last(opened.sent, 'c9', 'world_pick_result')).toMatchObject({ ok: false });
    await opened.host.close();
  });

  it('names the selections it DOES have when asked for one it does not', async () => {
    const { host, sent } = await attached({ dir, definition: stacking() });

    await host.handleMessage('c1', {
      type: 'pick',
      requestId: 'p1',
      action: 'stack',
      selection: 'kindling',
      args: { size: 'big' },
    });

    const answer = last(sent, 'c1', 'world_pick_result')!;
    expect(answer.ok).toBe(false);
    expect(answer.message).toMatch(/kindling/);
    expect(answer.message).toMatch(/"size", "logs"/);
    await host.close();
  });
});

describe('#248: the draft in front of the player, priced by the game', () => {
  const buy = worldAction<Village>('buy')
    .prompt('Buy logs')
    .needs(() => [HEARTH])
    .enterNumber('logs', { prompt: 'How many?', min: 0, integer: true, optional: 'just the one' })
    .quote(({ logs }, { world }) => {
      const many = logs === undefined ? 1 : logs;
      const hearth = world.partition(HEARTH) as Hearth;
      return [`${many * 5} coins`, `the hearth would hold ${hearth.logs + many}`];
    })
    .execute(({ logs }, ctx) => {
      const many = logs === undefined ? 1 : logs;
      (ctx.world.partition(HEARTH) as Hearth).logs += many;
    });

  const buying = () => bundle({ world: worldBlock({ actions: [...VILLAGE_ACTIONS, buy] }) });

  const priceOf = (
    host: { handleMessage: (client: string, message: WorldDevRequest) => Promise<void> },
    args: Record<string, unknown>,
    action = 'buy',
    clientId = 'c1',
  ) => host.handleMessage(clientId, { type: 'quote', requestId: 'q1', action, args });

  it('tells the seat the action quotes, on the offer itself', async () => {
    const { host, sent } = await attached({ dir, definition: buying() });

    const offers = last(sent, 'c1', 'world_offers')!.actions as WorldActionOffer[];
    expect(offers.find((offer) => offer.name === 'buy')!.quote).toBe(true);
    expect(offers.find((offer) => offer.name === 'chop')!.quote).toBeUndefined();
    await host.close();
  });

  it('prices a quantity the player has typed and not submitted', async () => {
    const { host, sent } = await attached({ dir, definition: buying() });

    await priceOf(host, { logs: 3 });

    const answer = last(sent, 'c1', 'world_quote_result')!;
    expect(answer.ok).toBe(true);
    expect(answer.quote).toEqual(['15 coins', 'the hearth would hold 3']);
    await host.close();
  });

  it('prices an OMITTED quantity as the game\'s own default', async () => {
    const { host, sent } = await attached({ dir, definition: buying() });

    await priceOf(host, {});

    expect(last(sent, 'c1', 'world_quote_result')!.quote).toEqual([
      '5 coins',
      'the hearth would hold 1',
    ]);
    await host.close();
  });

  it('prices a ZERO quantity as zero, which is a different answer', async () => {
    const { host, sent } = await attached({ dir, definition: buying() });

    await priceOf(host, { logs: 0 });

    expect(last(sent, 'c1', 'world_quote_result')!.quote).toEqual([
      '0 coins',
      'the hearth would hold 0',
    ]);
    await host.close();
  });

  it('changes nothing: being quoted is not buying', async () => {
    const { host, store } = await attached({ dir, definition: buying() });

    await changesNothing(store, () => priceOf(host, { logs: 9 }));
    await host.close();
  });

  it('refuses a quote from a page holding no seat, without running anything', async () => {
    const opened = openHost({ dir, definition: buying() });
    await opened.host.start();

    await priceOf(opened.host, { logs: 1 }, 'buy', 'c9');

    expect(last(opened.sent, 'c9', 'world_quote_result')).toMatchObject({ ok: false });
    await opened.host.close();
  });

  it('refuses to price an action that declares no quote', async () => {
    const { host, sent } = await attached({ dir, definition: buying() });

    await priceOf(host, {}, 'chop');

    const answer = last(sent, 'c1', 'world_quote_result')!;
    expect(answer.ok).toBe(false);
    expect(answer.message).toMatch(/chop/);
    await host.close();
  });
});

describe('#167: scheduled events fire on their due time', () => {
  async function banked() {
    const clock = testClock();
    const opened = await attached({ dir, clock });
    await opened.host.handleMessage('c1', {
      type: 'action',
      order: nextOrder(),
      requestId: 'r1',
      action: 'bank',
      args: {},
    });
    return { ...opened, clock };
  }

  async function burnsWhenArmedTimerFires(
    host: LocalWorldHost,
    sent: Sent[],
    clock: ReturnType<typeof testClock>,
  ): Promise<void> {
    expect(clock.armedDelay).toBe(600_000);
    clock.advance(600_000);
    clock.fireArmed();
    await host.settled();
    expect(JSON.stringify(last(sent, 'c1', 'world_state')?.view)).toContain('"burns":1');
    await host.close();
  }

  it('arms a timer for the event a command scheduled, and runs it when it comes due', async () => {
    const { host, sent, clock } = await banked();
    expect(JSON.stringify(last(sent, 'c1', 'world_state')?.view)).toContain('"burns":0');
    await burnsWhenArmedTimerFires(host, sent, clock);
  });

  it('"fire due events now" moves the world\'s clock to the due instant instead of waiting', async () => {
    const { host, sent } = await banked();

    await host.handleMessage('c1', { type: 'fire_due' });
    expect(JSON.stringify(last(sent, 'c1', 'world_state')?.view)).toContain('"burns":1');
    expect(last(sent, 'c1', 'world_notice')?.message).toContain('600000ms');
    await host.close();
  });

  it('arms a timer for the event an ARRIVAL scheduled, with no command after it (#327)', async () => {
    const kindle = worldClockAction<Village>('kindle')
      .prompt('A seat arrives and the fire is laid')
      .needs(() => [HEARTH])
      .execute((_args, ctx) => {
        ctx.world.schedule({ delayMs: 600_000, action: 'burn', args: {} });
      });
    const clock = testClock();
    const { host, sent } = await attached({
      dir,
      clock,
      definition: bundle({
        world: worldBlock({ actions: [...VILLAGE_ACTIONS, kindle], presence: { onArrive: 'kindle' } }),
      }),
    });
    await burnsWhenArmedTimerFires(host, sent, clock);
  });

  it('shows the retry time as next due while a refused event waits (#721)', async () => {
    const smoulder = worldClockAction<Village>('burn')
      .needs(() => [HEARTH])
      .execute(() => {
        throw new Error('the fire will not take');
      });
    const clock = testClock();
    const { host, sent } = await attached({
      dir,
      clock,
      definition: bundle({ world: worldBlock({ actions: [chop, bank, smoulder, leaveNothing] }) }),
    });
    await host.handleMessage('c1', { type: 'action', order: nextOrder(), requestId: 'r1', action: 'bank', args: {} });

    await host.handleMessage('c1', { type: 'fire_due' });

    const status = last(sent, 'c1', 'world_status');
    expect(status?.pending).toHaveLength(1);
    expect(status?.nextDue).toBe((status?.worldNow as number) + 40_000);
    expect(clock.armedDelay).toBe(40_000);
    await host.close();
  });

  it('says so rather than pretending when nothing is scheduled', async () => {
    const { host, sent } = await attached({ dir });
    await host.handleMessage('c1', { type: 'fire_due' });
    expect(last(sent, 'c1', 'world_notice')?.message).toContain('Nothing is scheduled');
    await host.close();
  });
});

describe("#216: an advanced clock belongs to the world, not to the host that advanced it", () => {
  async function advanced() {
    const clock = testClock();
    const opened = await attached({ dir, clock });
    await opened.host.handleMessage('c1', {
      type: 'action',
      order: nextOrder(),
      requestId: 'r1',
      action: 'bank',
      args: {},
    });
    await opened.host.handleMessage('c1', { type: 'fire_due' });
    const status = last(opened.sent, 'c1', 'world_status');
    expect(status?.clockSkewMs).toBe(600_000);
    return { ...opened, clock, worldNow: status?.worldNow as number };
  }

  it('carries the advance into the host a rule reload opens over the same store', async () => {
    const first = await advanced();
    await first.host.close();

    const second = await attached({ dir, clock: testClock() }, 'c2');
    const status = last(second.sent, 'c2', 'world_status');
    expect(status?.clockSkewMs).toBe(600_000);
    expect(status?.worldNow as number).toBeGreaterThanOrEqual(first.worldNow);
    await second.host.close();
  });

  it('never hands a command a timestamp earlier than the world already settled at', async () => {
    const first = await advanced();
    await first.host.close();

    const second = await attached({ dir, clock: testClock() }, 'c2');
    await second.host.handleMessage('c2', {
      type: 'action',
      order: nextOrder(),
      requestId: 'r2',
      action: 'chop',
      args: {},
    });
    const answer = last(second.sent, 'c2', 'world_response');
    expect(answer?.ok).toBe(true);
    const status = last(second.sent, 'c2', 'world_status');
    expect(status?.worldNow as number).toBeGreaterThanOrEqual(first.worldNow);
    await second.host.close();
  });
});

describe('#167: wake from parked really drops residency', () => {
  it('rehydrates the world from the store and answers the same view', async () => {
    const { host, sent } = await attached({ dir });
    await host.handleMessage('c1', { type: 'action', order: nextOrder(), requestId: 'r1', action: 'chop', args: {} });
    expect((last(sent, 'c1', 'world_status')?.resident as string[]).length).toBeGreaterThan(0);

    await host.handleMessage('c1', { type: 'wake' });

    const notice = last(sent, 'c1', 'world_notice')?.message as string;
    expect(Number(/(\d+) resident partition\(s\) dropped/.exec(notice)?.[1])).toBeGreaterThan(0);
    expect(JSON.stringify(last(sent, 'c1', 'world_state')?.view)).toContain('"logs":1');
    await host.handleMessage('c1', { type: 'action', order: nextOrder(), requestId: 'r2', action: 'chop', args: {} });
    expect(JSON.stringify(last(sent, 'c1', 'world_state')?.view)).toContain('"logs":2');
    await host.close();
  });
});

describe('#167: the world is where it was left after a restart', () => {
  it('finds the logs, the roster and the pending burn after the host stops', async () => {
    const first = openHost({ dir });
    await first.host.start();
    await first.host.handleMessage('c1', { type: 'hello' });
    await first.host.handleMessage('c1', { type: 'action', order: nextOrder(), requestId: 'r1', action: 'chop', args: {} });
    await first.host.handleMessage('c1', { type: 'action', order: nextOrder(), requestId: 'r2', action: 'bank', args: {} });
    await first.host.close();

    const second = openHost({ dir });
    await second.host.start();
    await second.host.handleMessage('c9', { type: 'hello' });
    expect(JSON.stringify(last(second.sent, 'c9', 'world_state')?.view)).toContain('"logs":2');
    expect(second.store.pendingEvents()).toHaveLength(1);
    expect(second.store.seats()).toEqual([{ player: devWorldPlayer(1), seat: 1 }]);
    await second.host.close();
  });
});

describe('#167: the refusals a bundle hits on the platform are hit locally, in the same sentence', () => {
  it('bundle-not-a-world: a project whose rules export no world block', async () => {
    const store = openWorldStore(worldStorePath(dir), worldBudgets());
    expect(
      () =>
        new LocalWorldHost({
          definition: bundle({ world: undefined }),
          worldName: 'Village',
          seed: 'seed',
          budgets: worldBudgets(),
          store,
          send: () => {},
          isOpen: () => true,
        }),
    ).toThrow(/A world game exports `world: \{ actions, view \}` alongside `gameClass`/);
    store.close();
  });

  it('clock-only-command: a seat reaching for the clock\'s own verb', async () => {
    const { host, sent } = await attached({ dir });
    await host.handleMessage('c1', { type: 'action', order: nextOrder(), requestId: 'r1', action: 'burn', args: {} });
    const answer = last(sent, 'c1', 'world_response');
    expect(answer).toMatchObject({ ok: false });
    expect(answer?.message).toBe(
      '"burn" is this world\'s own clock at work, not an action you take. It runs when the event ' +
        'that was scheduled for it comes due, whether or not anybody is here to watch it, and no ' +
        'player may issue it.',
    );
    await host.close();
  });

  it('partition-too-large: a partition that outgrew what one storage value holds', async () => {
    const hoard = worldAction<Village>('hoard')
      .prompt('Pile it up')
      .needs(() => [HEARTH])
      .execute((_args, ctx) => {
        const hearth = ctx.world.partition(HEARTH) as Hearth & { pile?: string };
        hearth.pile = 'x'.repeat(600_000);
      });
    const definition = bundle({
      world: worldBlock({ actions: [...VILLAGE_ACTIONS, hoard] }),
    });
    const { host, sent, store } = await attached({ dir, definition });
    await host.handleMessage('c1', { type: 'action', order: nextOrder(), requestId: 'r1', action: 'hoard', args: {} });
    const answer = last(sent, 'c1', 'world_response');
    expect(answer).toMatchObject({ ok: false });
    expect(answer?.message).toContain(
      `-byte limit one partition may hold. A partition is written as a single storage value`,
    );
    expect(answer?.message).toContain(
      'Command "hoard" ran and was then rolled back, because the world could not be made durable ' +
        '-- nothing it changed survives, and sending it again is safe.',
    );
    expect(store.dirtyPartitions()).toEqual([]);
    expect(JSON.stringify(last(sent, 'c1', 'world_state')?.view)).not.toContain('xxxxx');
    await host.close();
  });

  it('unknown-command: the world says what it does answer to', async () => {
    const { host, sent } = await attached({ dir });
    await host.handleMessage('c1', { type: 'action', order: nextOrder(), requestId: 'r1', action: 'yodel', args: {} });
    expect(last(sent, 'c1', 'world_response')?.message).toBe(
      'This world has no action named "yodel". It answers to: chop, bank, burn, stack, leave.',
    );
    await host.close();
  });

  it('a refusal leaves the world unchanged and the store clean', async () => {
    const { host, store } = await attached({ dir });
    await host.handleMessage('c1', { type: 'action', order: nextOrder(), requestId: 'r1', action: 'yodel', args: {} });
    expect(store.dirtyPartitions()).toEqual([]);
    await host.close();
  });

  it('#197: closing twice is closing once, and the second caller waits for the first', async () => {
    const { host } = await attached({ dir });
    await host.handleMessage('c1', { type: 'action', order: nextOrder(), requestId: 'r1', action: 'chop', args: {} });
    // Ctrl-C through a package script signals the whole process group, so close runs twice.
    await Promise.all([host.close(), host.close()]);
    await expect(host.close()).resolves.toBeUndefined();
  });

  it('classifies every refusal it surfaces with the library\'s own code', async () => {
    const { host, sent } = await attached({ dir });
    await host.handleMessage('c1', { type: 'action', order: nextOrder(), requestId: 'r1', action: 'burn', args: {} });
    expect(last(sent, 'c1', 'world_response')?.code).toBe('clock-only-command');
    await host.close();
  });
});

describe('#167: WorldRefusal is what the host raises, not a bare Error', () => {
  it('keeps the code so a UI can tell a game refusal from a host failure', () => {
    const error = new WorldRefusal('clock-only-command', 'x');
    expect(error.code).toBe('clock-only-command');
  });
});

describe('#195: an uncertain order is answered from its receipt, never spent twice', () => {
  const order = (id: string, at = 0) => ({ id, at });

  async function chop(
    host: LocalWorldHost,
    requestId: string,
    id: string,
    at = 0,
    clientId = 'c1',
  ): Promise<void> {
    await host.handleMessage(clientId, {
      type: 'action',
      order: order(id, at),
      requestId,
      action: 'chop',
      args: {},
    });
  }

  const logsIn = (sent: Sent[], clientId = 'c1'): string =>
    JSON.stringify(last(sent, clientId, 'world_state')?.view);

  it('runs the handler once and answers the repeat from the receipt', async () => {
    const { host, sent } = await attached({ dir });
    await chop(host, 'r1', 'o1');
    expect(logsIn(sent)).toContain('"logs":1');

    await chop(host, 'r2', 'o1');
    expect(last(sent, 'c1', 'world_response')).toMatchObject({
      requestId: 'r2',
      ok: true,
      replayed: true,
    });
    expect(logsIn(sent)).toContain('"logs":1');
    await host.close();
  });

  it('a deliberate second press is a second order, and does run twice', async () => {
    const { host, sent } = await attached({ dir });
    await chop(host, 'r1', 'o1');
    await chop(host, 'r2', 'o2');
    expect(logsIn(sent)).toContain('"logs":2');
    expect(last(sent, 'c1', 'world_response')).toMatchObject({ ok: true });
    expect(last(sent, 'c1', 'world_response')?.replayed).toBeUndefined();
    await host.close();
  });

  it('the receipt outlives the process, so a reload recovers rather than re-spends', async () => {
    const first = await attached({ dir });
    await chop(first.host, 'r1', 'o1');
    await first.host.close();

    const second = await attached({ dir });
    await chop(second.host, 'r1', 'o1');
    expect(last(second.sent, 'c1', 'world_response')).toMatchObject({ ok: true, replayed: true });
    expect(logsIn(second.sent)).toContain('"logs":1');
    await second.host.close();
  });

  it('two tabs holding the same order spend once between them', async () => {
    const { host, sent } = await attached({ dir });
    await host.handleMessage('c2', { type: 'hello' });
    await host.handleMessage('c2', { type: 'attach', seat: 1 });
    await chop(host, 'r1', 'o1', 0, 'c1');
    await chop(host, 'r2', 'o1', 0, 'c2');
    expect(last(sent, 'c2', 'world_response')).toMatchObject({ ok: true, replayed: true });
    expect(logsIn(sent, 'c1')).toContain('"logs":1');
    await host.close();
  });

  it('one seat cannot replay another seat\'s order', async () => {
    const { host, sent } = await attached({ dir });
    await chop(host, 'r1', 'o1');
    await host.handleMessage('c2', { type: 'hello' });
    await host.handleMessage('c2', { type: 'attach', seat: 2 });
    await chop(host, 'r2', 'o1', 0, 'c2');
    expect(last(sent, 'c2', 'world_response')?.replayed).toBeUndefined();
    expect(logsIn(sent, 'c2')).toContain('"logs":2');
    await host.close();
  });

  it('a refused command leaves no receipt, so its repeat is free to run', async () => {
    const { host, sent, store } = await attached({ dir });
    await host.handleMessage('c1', {
      type: 'action',
      order: order('o1'),
      requestId: 'r1',
      action: 'yodel',
      args: {},
    });
    expect(last(sent, 'c1', 'world_response')?.ok).toBe(false);
    expect(store.receipt(devWorldPlayer(1), 'o1')).toBeUndefined();
    await host.close();
  });

  it('refuses an order it cannot identify, before anything is run', async () => {
    const { host, sent } = await attached({ dir });
    await host.handleMessage('c1', {
      type: 'action',
      order: { id: '', at: 0 },
      requestId: 'r1',
      action: 'chop',
      args: {},
    });
    expect(last(sent, 'c1', 'world_response')).toMatchObject({ ok: false, code: 'invalid-order' });
    expect(logsIn(sent)).toContain('"logs":0');
    await host.close();
  });

  it('says out loud when an order is too old to answer, and changes nothing', async () => {
    const clock = testClock();
    const budgets = worldBudgets({ receiptRetentionMs: 1_000 });
    const { host, sent } = await attached({ dir, clock, budgets });
    await chop(host, 'r1', 'o1', clock.now());
    clock.advance(60_000);
    await chop(host, 'r2', 'o2', clock.now());
    const before = logsIn(sent);

    await chop(host, 'r3', 'o1', clock.now() - 50_000);
    expect(last(sent, 'c1', 'world_response')).toMatchObject({
      ok: false,
      code: 'order-outcome-unknown',
    });
    expect(logsIn(sent)).toBe(before);
    await host.close();
  });

  it('replays a repeat from a page whose clock runs ahead, across the retention cutoff (#793)', async () => {
    const clock = testClock();
    const budgets = worldBudgets({ receiptRetentionMs: 1_000 });
    const { host, sent } = await attached({ dir, clock, budgets });
    const mintedAt = clock.now() + 500;
    await chop(host, 'r1', 'o1', mintedAt);
    clock.advance(1_200);
    await chop(host, 'r2', 'o2', clock.now() + 500);

    await chop(host, 'r3', 'o1', mintedAt);
    expect(last(sent, 'c1', 'world_response')).toMatchObject({ ok: true, replayed: true });
    expect(logsIn(sent)).toContain('"logs":2');
    await host.close();
  });

  it('keeps the receipt of an old order that reaches an idle world, so its retry replays (#793)', async () => {
    // The clock moves on every read, so a receipt and a floor taken from two readings would disagree.
    const base = testClock();
    const clock = { ...base, now: () => (base.advance(1), base.now()) };
    const budgets = worldBudgets({ receiptRetentionMs: 1_000 });
    const { host, sent } = await attached({ dir, clock, budgets });
    const mintedAt = clock.now();
    base.advance(5_000);
    await chop(host, 'r1', 'o1', mintedAt);
    expect(logsIn(sent)).toContain('"logs":1');

    await chop(host, 'r2', 'o1', mintedAt);
    expect(last(sent, 'c1', 'world_response')).toMatchObject({ ok: true, replayed: true });
    expect(logsIn(sent)).toContain('"logs":1');
    await host.close();
  });

  it('caps a far-future order\'s receipt one window past the host clock, and sweeps it after (#793)', async () => {
    const clock = testClock();
    const budgets = worldBudgets({ receiptRetentionMs: 1_000 });
    const { host, store } = await attached({ dir, clock, budgets });
    const committedAt = clock.now();
    await chop(host, 'r1', 'o1', committedAt + 1_000_000);
    expect(store.receipt(devWorldPlayer(1), 'o1')?.at).toBe(committedAt + 1_000);

    clock.advance(2_001);
    await chop(host, 'r2', 'o2', clock.now());
    expect(store.receipt(devWorldPlayer(1), 'o1')).toBeUndefined();
    await host.close();
  });

  it('runs a fresh order after "fire due events now" jumps the clock past the retention window (#722)', async () => {
    // Pages stamp orders with their own wall clock, so the floor must not include the world's skew.
    const clock = testClock();
    const budgets = worldBudgets({ receiptRetentionMs: 1_000 });
    const { host, sent } = await attached({ dir, clock, budgets });
    await host.handleMessage('c1', {
      type: 'action',
      order: order('o1', clock.now()),
      requestId: 'r1',
      action: 'bank',
      args: {},
    });
    await host.handleMessage('c1', { type: 'fire_due' });
    expect(last(sent, 'c1', 'world_notice')?.message).toContain('600000ms');

    expect(logsIn(sent)).toContain('"logs":1');
    await chop(host, 'r2', 'o2', clock.now());
    expect(last(sent, 'c1', 'world_response')?.code).toBeUndefined();
    expect(logsIn(sent)).toContain('"logs":2');
    await host.close();
  });
});

describe('#200: a world moving onto rules that read it differently', () => {
  it('records the version genesis wrote under, so a world is never asked to migrate to itself', async () => {
    await aPlayedVillage(worldBlock({ stateVersion: 2 }));
    const store = onDisk();
    expect(store.stateVersion()).toBe(2);
    store.close();
  });

  it('transforms every partition and every queued event, in one durable step', async () => {
    await aPlayedVillage();

    const migrated = worldBlock({
      stateVersion: 1,
      migration: {
        from: 0,
        partition: (element) => {
          (element as unknown as Hearth).burns += 10;
        },
        event: (event) => ({ ...event.args, seasoned: true }),
      },
    });
    const { host, store, sent } = await attached({ dir, definition: bundle({ world: migrated }) });

    expect(store.stateVersion()).toBe(1);
    expect(JSON.stringify(await store.read(HEARTH))).toContain('"burns":10');
    expect(store.pendingEvents()[0]?.args).toEqual({ seasoned: true });
    await host.handleMessage('c1', {
      type: 'action',
      order: nextOrder(),
      requestId: 'r3',
      action: 'chop',
      args: {},
    });
    expect(JSON.stringify(last(sent, 'c1', 'world_state')?.view)).toContain('"logs":3');
    await host.close();
  });

  it('answers what it moved, because a migration runs before anybody is in the world', async () => {
    await aPlayedVillage();
    const migrated = worldBlock({ stateVersion: 1, migration: { from: 0, partition: () => {} } });
    const opened = openHost({ dir, definition: bundle({ world: migrated }) });
    expect(await opened.host.start()).toEqual({ from: 0, to: 1, partitions: 1, created: 0, events: 1 });
    await opened.host.close();
  });

  async function refusedStart(world: WorldDefinition, saying: RegExp): Promise<void> {
    const first = onDisk();
    const before = JSON.stringify(await first.read(HEARTH));
    first.close();

    const opened = openHost({ dir, definition: bundle({ world }) });
    await expect(opened.host.start()).rejects.toThrow(saying);
    await opened.host.close();

    const after = onDisk();
    expect(after.stateVersion()).toBe(0);
    expect(JSON.stringify(await after.read(HEARTH))).toBe(before);
    after.close();
  }

  it('REFUSES to start over a world it cannot read, leaving every byte alone', async () => {
    await aPlayedVillage();
    await refusedStart(worldBlock({ stateVersion: 3 }), /declare no migration/);
  });

  it('REFUSES a migration written for a different version rather than running it', async () => {
    await aPlayedVillage();
    const opened = openHost({
      dir,
      definition: bundle({
        world: worldBlock({ stateVersion: 2, migration: { from: 1, partition: () => {} } }),
      }),
    });
    await expect(opened.host.start()).rejects.toThrow(/one step/);
    await opened.host.close();
  });

  it('leaves the world untouched when the migration itself throws', async () => {
    await aPlayedVillage();
    await refusedStart(
      worldBlock({
        stateVersion: 1,
        migration: {
          from: 0,
          partition: () => {
            throw new Error('the hearth is not what I thought it was');
          },
        },
      }),
      /not what I thought/,
    );
  });
});

describe('#218: adding durable partition roots to a world anybody is in', () => {
  const aBankedVillage = (world?: WorldDefinition) => aPlayedVillage(world, ['bank']);

  function withRegions(overrides: Partial<WorldDefinition> = {}): WorldDefinition {
    return worldBlock({
      stateVersion: 1,
      migration: {
        from: 0,
        create: (game, ctx) =>
          Object.fromEntries(
            ['region:1', 'region:2']
              .filter((name) => !ctx.existing.includes(name))
              .map((name) => [name, game.create(Hearth, name) as GameElement]),
          ),
      },
      ...overrides,
    });
  }

  it('creates the new roots in the same durable step, with everything that was there', async () => {
    await aBankedVillage();
    const { host, store } = await attached({ dir, definition: bundle({ world: withRegions() }) });

    expect(store.stateVersion()).toBe(1);
    expect([...store.partitionNames()].sort()).toEqual([HEARTH, 'region:1', 'region:2']);
    expect(JSON.stringify(await store.read(HEARTH))).toContain('"logs":1');
    expect(store.pendingEvents()).toHaveLength(1);
    await host.close();
  });

  it('reports how many roots it added, beside what it transformed', async () => {
    await aBankedVillage();
    const opened = openHost({ dir, definition: bundle({ world: withRegions() }) });
    expect(await opened.host.start()).toEqual({ from: 0, to: 1, partitions: 1, created: 2, events: 1 });
    await opened.host.close();
  });

  it('is idempotent across a second start, because the hook filters ctx.existing', async () => {
    await aBankedVillage();
    const first = await attached({ dir, definition: bundle({ world: withRegions() }) });
    await first.host.close();

    const again = openHost({
      dir,
      definition: bundle({ world: withRegions({ stateVersion: 2, migration: {
        from: 1,
        create: (game, ctx) =>
          Object.fromEntries(
            ['region:1', 'region:2', 'region:3']
              .filter((name) => !ctx.existing.includes(name))
              .map((name) => [name, game.create(Hearth, name) as GameElement]),
          ),
      } }) }),
    });
    expect(await again.host.start()).toEqual({ from: 1, to: 2, partitions: 3, created: 1, events: 1 });
    await again.host.close();
    const store = onDisk();
    expect([...store.partitionNames()].sort()).toEqual([
      HEARTH, 'region:1', 'region:2', 'region:3',
    ]);
    store.close();
  });

  it('refuses a root whose name the world already holds, and writes nothing', async () => {
    await aBankedVillage();
    const collides = worldBlock({
      stateVersion: 1,
      migration: {
        from: 0,
        create: (game) => ({ [HEARTH]: game.create(Hearth, 'a second hearth') as GameElement }),
      },
    });
    const opened = openHost({ dir, definition: bundle({ world: collides }) });
    await expect(opened.host.start()).rejects.toThrow(/already holds/);
    await opened.host.close();

    const store = onDisk();
    expect(store.stateVersion()).toBe(0);
    expect([...store.partitionNames()]).toEqual([HEARTH]);
    expect(JSON.stringify(await store.read(HEARTH))).toContain('"logs":1');
    store.close();
  });

  it('leaves the old roots and the old bytes when the create hook throws', async () => {
    await aBankedVillage();
    const broken = worldBlock({
      stateVersion: 1,
      migration: {
        from: 0,
        partition: (element) => {
          (element as unknown as Hearth).burns += 10;
        },
        create: () => {
          throw new Error('the region table is not ready');
        },
      },
    });
    const opened = openHost({ dir, definition: bundle({ world: broken }) });
    await expect(opened.host.start()).rejects.toThrow(/region table is not ready/);
    await opened.host.close();

    const store = onDisk();
    expect(store.stateVersion()).toBe(0);
    expect([...store.partitionNames()]).toEqual([HEARTH]);
    expect(JSON.stringify(await store.read(HEARTH))).toContain('"burns":0');
    store.close();
  });

  it('a wider world keeps its seated players and opens the new seats', async () => {
    await aBankedVillage();
    const wider = withRegions({ maxPlayers: 40 });
    const { host, sent } = await attached({ dir, definition: bundle({ world: wider }) });

    expect(JSON.stringify(last(sent, 'c1', 'world_state')?.view)).toContain('"logs":1');
    await host.handleMessage('c2', { type: 'hello' });
    await host.handleMessage('c2', { type: 'attach', seat: 13 });
    await host.handleMessage('c2', {
      type: 'action',
      order: nextOrder(),
      requestId: 'r13',
      action: 'chop',
      args: {},
    });
    expect(last(sent, 'c2', 'world_response')).toMatchObject({ ok: true });
    await host.close();
  });

  it('makes a new root reachable to an ordinary command afterwards', async () => {
    await aBankedVillage();
    const regionChop = worldAction<Village>('chopRegion')
      .prompt('Cut a log in a region')
      .needs(() => ['region:1'])
      .execute((_args, ctx) => {
        (ctx.world.partition('region:1') as Hearth).logs += 1;
        ctx.world.emit('region:1', { chopped: true });
      });
    const upgraded = withRegions({
      actions: [...VILLAGE_ACTIONS, regionChop],
      view: () => [HEARTH, 'region:1'],
    });
    const { host, store } = await attached({ dir, definition: bundle({ world: upgraded }) });
    await host.handleMessage('c1', {
      type: 'action',
      order: nextOrder(),
      requestId: 'r2',
      action: 'chopRegion',
      args: {},
    });
    expect(JSON.stringify(await store.read('region:1'))).toContain('"logs":1');
    await host.close();
  });
});

describe('#218: partitions created on first use', () => {
  const holdingOf = (seat: number) => `holding:${seat}`;

  const settle = worldAction<Village>('settle')
    .prompt('Found a holding')
    .needs(({ player }) => [holdingOf((player as { seat: number }).seat)])
    .execute((_args, ctx) => {
      const holding = ctx.world.partition(holdingOf(ctx.player.seat)) as Hearth;
      holding.logs += 1;
      ctx.world.emit(holdingOf(ctx.player.seat), { settled: ctx.player.seat });
    });

  const missing = worldAction<Village>('reachForNothing')
    .prompt('Name a partition that does not exist')
    .needs(() => ['nosuchroom'])
    .execute(() => {});

  function lazyWorld(): WorldDefinition {
    return worldBlock({
      actions: [...VILLAGE_ACTIONS, settle, missing],
      view: (seat) => [HEARTH, holdingOf(seat)],
      createPartition: (game, name) =>
        name.startsWith('holding:') ? (game.create(Hearth, name) as GameElement) : undefined,
    });
  }

  it('builds the root, stores it, and lets the command run', async () => {
    const { host, store } = await attached({ dir, definition: bundle({ world: lazyWorld() }) });
    await host.handleMessage('c1', {
      type: 'action',
      order: nextOrder(),
      requestId: 'r1',
      action: 'settle',
      args: {},
    });
    expect([...store.partitionNames()].sort()).toEqual([HEARTH, holdingOf(1)]);
    expect(JSON.stringify(await store.read(holdingOf(1)))).toContain('"logs":1');
    await host.close();
  });

  it('reaches the SAME root a second time rather than building another', async () => {
    const first = await attached({ dir, definition: bundle({ world: lazyWorld() }) });
    await first.host.handleMessage('c1', {
      type: 'action',
      order: nextOrder(),
      requestId: 'r1',
      action: 'settle',
      args: {},
    });
    await first.host.close();

    const again = await attached({ dir, definition: bundle({ world: lazyWorld() }) });
    await again.host.handleMessage('c1', {
      type: 'action',
      order: nextOrder(),
      requestId: 'r2',
      action: 'settle',
      args: {},
    });
    expect([...again.store.partitionNames()].sort()).toEqual([HEARTH, holdingOf(1)]);
    expect(JSON.stringify(await again.store.read(holdingOf(1)))).toContain('"logs":2');
    await again.host.close();
  });

  function idsIn(json: unknown): number[] {
    if (typeof json !== 'object' || json === null) return [];
    const node = json as { id?: unknown; children?: unknown[] };
    const here = typeof node.id === 'number' ? [node.id] : [];
    return [...here, ...(node.children ?? []).flatMap((child) => idsIn(child))];
  }

  it('restarts on a world an ordinary command grew', async () => {
    const first = await attached({ dir, definition: bundle() });
    await first.host.handleMessage('c1', stackOrder('r1'));
    expect(last(first.sent, 'c1', 'world_response')).toMatchObject({ ok: true });
    const grown = first.store.nextElementId()!;
    await first.host.close();

    const second = await attached({ dir, definition: bundle() });
    expect(second.store.nextElementId()).toBe(grown);
    await second.host.handleMessage('c1', stackOrder('r2'));

    expect(last(second.sent, 'c1', 'world_response')).toMatchObject({ ok: true });
    await second.host.close();
  });

  it('refuses a stamp standing below its own bytes, and leaves it as it found it (#540)', async () => {
    const first = await attached({ dir, definition: bundle() });
    await first.host.handleMessage('c1', stackOrder('r1'));
    await first.host.close();

    lowerAllocationStamp(worldStorePath(dir), WORLD_PARTITION_ID_FLOOR + 1);
    const damaged = openHost({ dir, definition: bundle() });
    await damaged.host.start();
    await damaged.host.handleMessage('c1', { type: 'hello' });
    await damaged.host.handleMessage('c1', { type: 'attach', seat: 1 });
    await damaged.host.handleMessage('c1', stackOrder('r2'));

    const response = last(damaged.sent, 'c1', 'world_response') as {
      ok: boolean;
      code?: string;
      message?: string;
    };
    expect(response).toMatchObject({ ok: false, code: 'allocation-stale' });
    expect(response.message).toMatch(/host defect/);
    expect(response.message).not.toMatch(/worldIdAllocationOf/);
    expect(damaged.store.nextElementId()).toBe(WORLD_PARTITION_ID_FLOOR + 1);
    await damaged.host.close();
  });

  it('mints a cold root outside the ids a stored, unloaded root already holds', async () => {
    const first = await attached({ dir, definition: bundle({ world: lazyWorld() }) });
    await first.host.handleMessage('c1', {
      type: 'action',
      order: nextOrder(),
      requestId: 'r1',
      action: 'settle',
      args: {},
    });
    const stamp = first.store.nextElementId()!;
    await first.host.close();

    const second = openHost({ dir, definition: bundle({ world: lazyWorld() }) });
    await second.host.start();
    await second.host.handleMessage('c2', { type: 'hello' });
    await second.host.handleMessage('c2', { type: 'attach', seat: 2 });
    await second.host.handleMessage('c2', {
      type: 'action',
      order: nextOrder(),
      requestId: 'r2',
      action: 'settle',
      args: {},
    });

    const one = idsIn((await second.store.read(holdingOf(1)))?.json);
    const two = idsIn((await second.store.read(holdingOf(2)))?.json);
    expect(one.length).toBeGreaterThan(0);
    expect(two.length).toBeGreaterThan(0);
    const keyed = worldElementIds(second.store.elementIdKey());
    const twoCursors = two.map((id) => keyed.cursorOf(id));
    expect(Math.min(...twoCursors)).toBeGreaterThanOrEqual(stamp);
    expect(second.store.nextElementId()).toBeGreaterThan(Math.max(...twoCursors));
    expect(two.filter((id) => one.includes(id))).toEqual([]);

    await second.host.handleMessage('c1', { type: 'hello' });
    await second.host.handleMessage('c1', {
      type: 'action',
      order: nextOrder(),
      requestId: 'r3',
      action: 'settle',
      args: {},
    });
    expect(last(second.sent, 'c1', 'world_response')).toMatchObject({ ok: true });
    await second.host.close();
  });

  it('still refuses a name the world does not create, so a typo stays loud', async () => {
    const { host, sent } = await attached({ dir, definition: bundle({ world: lazyWorld() }) });
    await host.handleMessage('c1', {
      type: 'action',
      order: nextOrder(),
      requestId: 'r1',
      action: 'reachForNothing',
      args: {},
    });
    const answer = last(sent, 'c1', 'world_response');
    expect(answer).toMatchObject({ ok: false, code: 'partition-missing' });
    expect(answer?.message).toContain('nosuchroom');
    await host.close();
  });
});

describe('#380: a chronological world catches up before a player acts', () => {
  let ran: string[] = [];

  beforeEach(() => {
    ran = [];
  });

  const tick = worldClockAction<Village>('tick')
    .needs(() => [HEARTH])
    .execute((_args, ctx) => {
      const hearth = ctx.world.partition(HEARTH) as Hearth;
      hearth.burns += 1;
      ran.push(`tick@${ctx.world.timing?.due ?? 0}`);
      if (hearth.burns < 3) ctx.world.schedule({ delayMs: 1_000, action: 'tick', args: {} });
    });

  const arm = worldAction<Village>('arm')
    .needs(() => [HEARTH])
    .execute((_args, ctx) => {
      ctx.world.schedule({ delayMs: 1_000, action: 'tick', args: {} });
    });

  const arrive = worldAction<Village>('arrive')
    .needs(() => [HEARTH])
    .execute((_args, ctx) => {
      const hearth = ctx.world.partition(HEARTH) as Hearth;
      hearth.logs += 1;
      ran.push(`arrive@burns=${hearth.burns}`);
    });

  function timedWorld(overrides: Partial<WorldDefinition> = {}): WorldDefinition {
    return worldBlock({
      actions: [...VILLAGE_ACTIONS, tick, arm, arrive],
      ...overrides,
    });
  }

  async function play(
    opened: Awaited<ReturnType<typeof attached>>,
    action: string,
    requestId: string,
    order = nextOrder(),
  ): Promise<void> {
    await opened.host.handleMessage('c1', { type: 'action', order, requestId, action, args: {} });
  }

  async function armedAndBehind(
    opened: Awaited<ReturnType<typeof attached>>,
    clock: ReturnType<typeof testClock>,
    arming = 'arm',
  ): Promise<void> {
    await play(opened, arming, 'arm');
    clock.advance(5_000);
    ran = [];
  }

  async function behindOn(
    world: WorldDefinition,
    budgets?: Parameters<typeof attached>[0]['budgets'],
  ): Promise<{ opened: Awaited<ReturnType<typeof attached>>; clock: ReturnType<typeof testClock> }> {
    const clock = testClock();
    const opened = await attached({ dir, clock, budgets, definition: bundle({ world }) });
    await armedAndBehind(opened, clock);
    return { opened, clock };
  }

  it('runs every overdue event before the command, in nominal order', async () => {
    const { opened } = await behindOn(timedWorld({ ordering: 'chronological' }));

    await play(opened, 'arrive', 'r1');

    expect(ran).toEqual([
      expect.stringMatching(/^tick@/),
      expect.stringMatching(/^tick@/),
      expect.stringMatching(/^tick@/),
      'arrive@burns=3',
    ]);
    await opened.host.close();
  });

  it('leaves an ARRIVAL world exactly as it was: the command overtakes', async () => {
    const { opened } = await behindOn(timedWorld());

    await play(opened, 'arrive', 'r1');

    expect(ran[0]).toBe('arrive@burns=0');
    await opened.host.close();
  });

  it('keeps the player\'s own arrival instant, not the catch-up\'s', async () => {
    let sawNow = 0;
    const stamped = worldAction<Village>('stamped')
      .needs(() => [HEARTH])
      .execute((_args, ctx) => {
        sawNow = ctx.world.now;
      });
    const { opened, clock } = await behindOn(
      timedWorld({ ordering: 'chronological', actions: [...VILLAGE_ACTIONS, tick, arm, arrive, stamped] }),
    );
    const arrivedAt = clock.now();

    await play(opened, 'stamped', 'r1');

    expect(sawNow).toBe(arrivedAt);
    await opened.host.close();
  });

  it('answers a REPLAYED order from its receipt without draining anything', async () => {
    const world = timedWorld({ ordering: 'chronological' });
    const clock = testClock();
    const opened = await attached({ dir, clock, definition: bundle({ world }) });
    const order = nextOrder();
    await play(opened, 'arrive', 'r1', order);

    await armedAndBehind(opened, clock);
    await play(opened, 'arrive', 'r2', order);

    expect(last(opened.sent, 'c1', 'world_response')).toMatchObject({ ok: true, replayed: true });
    expect(ran).toEqual([]);
    await opened.host.close();
  });

  const TOO_SMALL_TO_CATCH_UP = { drainBatch: 1, catchUpRounds: 1 };

  async function behindOnTooSmallABudget(): Promise<{
    opened: Awaited<ReturnType<typeof attached>>;
    order: ReturnType<typeof nextOrder>;
  }> {
    const { opened } = await behindOn(
      timedWorld({ ordering: 'chronological' }),
      worldBudgets(TOO_SMALL_TO_CATCH_UP),
    );
    return { opened, order: nextOrder() };
  }

  it('REFUSES the command when the catch-up runs out of budget, and changes nothing', async () => {
    const { opened, order } = await behindOnTooSmallABudget();

    await play(opened, 'arrive', 'r1', order);

    const answer = last(opened.sent, 'c1', 'world_response');
    expect(answer).toMatchObject({ ok: false, code: 'world-catching-up' });
    expect(answer?.message).toMatch(/Send it again/);
    expect(ran).toEqual([expect.stringMatching(/^tick@/)]);
    expect(opened.store.pendingEvents()).toHaveLength(1);
    expect(opened.store.receipt(devWorldPlayer(1), order.id)).toBeUndefined();
    await opened.host.close();
  });

  it('runs the same order once the world is level, so the refusal costs the player nothing', async () => {
    const { opened, order } = await behindOnTooSmallABudget();

    for (const requestId of ['r1', 'r2']) {
      await play(opened, 'arrive', requestId, order);
      expect(last(opened.sent, 'c1', 'world_response')).toMatchObject({
        ok: false,
        code: 'world-catching-up',
      });
    }

    await play(opened, 'arrive', 'r3', order);

    expect(last(opened.sent, 'c1', 'world_response')).toEqual(
      expect.objectContaining({ ok: true }),
    );
    expect(last(opened.sent, 'c1', 'world_response')?.replayed).toBeUndefined();
    expect(ran.filter((step) => step.startsWith('arrive@'))).toEqual(['arrive@burns=3']);
    expect(opened.store.pendingEvents()).toHaveLength(0);
    await opened.host.close();
  });

  it('REFUSES the command when a due event refuses, and leaves that event queued', async () => {
    const doomed = worldClockAction<Village>('doomed')
      .needs(() => [HEARTH])
      .execute(() => {
        throw new Error('this event cannot run');
      });
    const armDoom = worldAction<Village>('arm-doom')
      .needs(() => [HEARTH])
      .execute((_args, ctx) => {
        ctx.world.schedule({ delayMs: 1_000, action: 'doomed', args: {} });
      });
    const clock = testClock();
    const opened = await attached({
      dir,
      clock,
      definition: bundle({
        world: timedWorld({
          ordering: 'chronological',
          actions: [...VILLAGE_ACTIONS, tick, arm, arrive, doomed, armDoom],
        }),
      }),
    });

    await armedAndBehind(opened, clock, 'arm-doom');
    const order = nextOrder();

    await play(opened, 'arrive', 'r1', order);

    expect(last(opened.sent, 'c1', 'world_response')).toMatchObject({
      ok: false,
      code: 'world-catching-up',
    });
    expect(ran).toEqual([]);
    expect(opened.store.pendingEvents()).toHaveLength(1);
    expect(last(opened.sent, 'c1', 'world_notice')?.message).toMatch(/"doomed" refused/);
    expect(opened.store.receipt(devWorldPlayer(1), order.id)).toBeUndefined();
    await opened.host.close();
  });

  it('REFUSES a bundle whose world.ordering is not one this host runs', () => {
    expect(() =>
      openHost({
        dir,
        definition: bundle({
          world: timedWorld({ ordering: 'whenever' as unknown as 'arrival' }),
        }),
      }),
    ).toThrow(/world\.ordering/);
  });
});

describe('#379: a migration reads across roots, in one atomic step', () => {
  function twoRooms(order: readonly string[]): WorldDefinition {
    return worldBlock({
      genesis: (game) =>
        Object.fromEntries(
          order.map((name, index) => {
            const room = game.create(Hearth, name) as Hearth;
            room.logs = index + 1;
            return [name, room as GameElement];
          }),
        ),
      view: () => [...order],
    });
  }

  function derivingUpgrade(overrides: Partial<WorldMigration> = {}): WorldDefinition {
    return worldBlock({
      stateVersion: 1,
      genesis: (game) =>
        Object.fromEntries(
          ['north', 'south'].map((name) => [name, game.create(Hearth, name) as GameElement]),
        ),
      view: () => ['north', 'south'],
      migration: {
        from: 0,
        create: (game, ctx) =>
          ctx.existing.includes('tally')
            ? {}
            : { tally: game.create(Hearth, 'tally') as GameElement },
        finalize: (_game, ctx) => {
          const north = ctx.partition('north') as Hearth;
          const south = ctx.partition('south') as Hearth;
          north.burns = south.logs;
          (ctx.partition('tally') as Hearth).logs = north.logs + south.logs;
        },
        ...overrides,
      },
    } as Partial<WorldDefinition>);
  }

  async function aWorldOf(order: readonly string[]): Promise<void> {
    const opened = openHost({ dir, definition: bundle({ world: twoRooms(order) }) });
    await opened.host.start();
    await opened.host.close();
  }

  async function burnsAndTally(): Promise<{ burns: unknown; tally: unknown }> {
    const store = openWorldStore(worldStorePath(dir), worldBudgets());
    try {
      const north = JSON.parse(JSON.stringify(await store.read('north'))) as {
        json: { attributes: { burns: number } };
      };
      const tally = JSON.parse(JSON.stringify(await store.read('tally'))) as {
        json: { attributes: { logs: number } };
      };
      return { burns: north.json.attributes.burns, tally: tally.json.attributes.logs };
    } finally {
      store.close();
    }
  }

  it('derives an existing root from another existing root, and a new one from both', async () => {
    await aWorldOf(['north', 'south']);

    const opened = openHost({ dir, definition: bundle({ world: derivingUpgrade() }) });
    await opened.host.start();
    await opened.host.close();

    expect(await burnsAndTally()).toEqual({ burns: 2, tally: 3 });
  });

  it('answers the same whichever order the store lists its roots in', async () => {
    await aWorldOf(['south', 'north']);

    const opened = openHost({ dir, definition: bundle({ world: derivingUpgrade() }) });
    await opened.host.start();
    await opened.host.close();

    expect(await burnsAndTally()).toEqual({ burns: 1, tally: 3 });
  });

  it('still runs the per-root hook first, so finalize reads TRANSFORMED bytes', async () => {
    await aWorldOf(['north', 'south']);

    const opened = openHost({
      dir,
      definition: bundle({
        world: derivingUpgrade({
          partition: (element) => {
            (element as Hearth).logs *= 10;
          },
        }),
      }),
    });
    await opened.host.start();
    await opened.host.close();

    expect(await burnsAndTally()).toEqual({ burns: 20, tally: 30 });
  });

  it('leaves EVERY original byte and the version alone when finalize throws', async () => {
    await aWorldOf(['north', 'south']);
    const before = await (async () => {
      const store = openWorldStore(worldStorePath(dir), worldBudgets());
      try {
        return {
          north: JSON.stringify(await store.read('north')),
          south: JSON.stringify(await store.read('south')),
          names: [...store.partitionNames()].sort(),
          version: store.stateVersion(),
        };
      } finally {
        store.close();
      }
    })();

    const opened = openHost({
      dir,
      definition: bundle({
        world: derivingUpgrade({
          finalize: () => {
            throw new Error('the region table is not ready');
          },
        }),
      }),
    });
    await expect(opened.host.start()).rejects.toThrow(/region table is not ready/);
    await opened.host.close();

    const store = openWorldStore(worldStorePath(dir), worldBudgets());
    try {
      expect(JSON.stringify(await store.read('north'))).toBe(before.north);
      expect(JSON.stringify(await store.read('south'))).toBe(before.south);
      expect([...store.partitionNames()].sort()).toEqual(before.names);
      expect(store.stateVersion()).toBe(before.version);
    } finally {
      store.close();
    }
  });

  it('is idempotent across a second start, because there is nothing left to do', async () => {
    await aWorldOf(['north', 'south']);
    const first = openHost({ dir, definition: bundle({ world: derivingUpgrade() }) });
    await first.host.start();
    await first.host.close();

    const again = openHost({ dir, definition: bundle({ world: derivingUpgrade() }) });
    expect(await again.host.start()).toBeUndefined();
    await again.host.close();

    expect(await burnsAndTally()).toEqual({ burns: 2, tally: 3 });
  });

  it('REFUSES a finalize that reaches for a root this world does not hold', async () => {
    await aWorldOf(['north', 'south']);

    const opened = openHost({
      dir,
      definition: bundle({
        world: derivingUpgrade({
          finalize: (_game, ctx) => {
            ctx.partition('nosuchroom');
          },
        }),
      }),
    });
    await expect(opened.host.start()).rejects.toThrow(/nosuchroom/);
    await opened.host.close();
  });
});

describe('#383: a seat\'s activity, stamped by the host', () => {
  const OPENED = 1_000_000;

  function activityBundle() {
    return bundle({ world: worldBlock({ actions: ACTIVITY_ACTIONS }) });
  }

  function opened(clock?: WorldHostClock) {
    return attached({ dir, definition: activityBundle(), ...(clock === undefined ? {} : { clock }) });
  }

  beforeEach(() => {
    seenActivity = 'never ran';
  });

  async function send(host: LocalWorldHost, action: string, clientId = 'c1') {
    await host.handleMessage(clientId, {
      type: 'action',
      order: nextOrder(),
      requestId: `r-${action}`,
      action,
      args: {},
    });
  }

  async function look(host: LocalWorldHost, clientId = 'c1') {
    await send(host, 'look', clientId);
    return seenActivity as { seat: number; at: number | null; since: number; inactiveSince: number };
  }

  it('measures a seat nobody has seen from when the world started watching, not from 1970', async () => {
    const { host } = await opened();

    expect(await look(host)).toEqual({ seat: 1, at: null, since: OPENED, inactiveSince: OPENED });
    await host.close();
  });

  it('hands a seat the watermark from BEFORE this command, so a prompt can say how long they were away', async () => {
    const clock = testClock();
    const { host } = await opened(clock);

    await send(host, 'chop');
    clock.advance(9 * 86_400_000);
    const seen = await look(host);

    expect(seen.at).toBe(OPENED);
    expect(seen.inactiveSince).toBe(OPENED);
    await host.close();
  });

  it('does NOT count a command the world refused', async () => {
    const clock = testClock();
    const { host } = await opened(clock);

    await send(host, 'chop');
    clock.advance(5 * 86_400_000);
    await send(host, 'overreach');

    expect((await look(host)).at).toBe(OPENED);
    await host.close();
  });

  it("keeps one seat's activity out of another's", async () => {
    const clock = testClock();
    const world = await opened(clock);
    await world.host.handleMessage('c2', { type: 'hello' });

    await send(world.host, 'chop', 'c1');
    clock.advance(3 * 86_400_000);

    expect((await look(world.host, 'c1')).at).toBe(OPENED);
    expect((await look(world.host, 'c2')).at).toBeNull();
    await world.host.close();
  });

  it("hands a seat-owned scheduled event THAT seat's watermark, so an irreversible deadline can be rechecked", async () => {
    const clock = testClock();
    const { host } = await opened(clock);

    await send(host, 'arm-reap');
    clock.advance(300_000);
    await send(host, 'chop');
    const cameBack = clock.now();

    clock.advance(300_001);
    await host.handleMessage('c1', { type: 'fire_due' });

    const seen = seenActivity as { seat: number; at: number | null };
    expect(seen.seat).toBe(1);
    expect(seen.at).toBe(cameBack);
    await host.close();
  });

  it("hands the world's own scheduled event no seat at all", async () => {
    const clock = testClock();
    const { host } = await opened(clock);

    await send(host, 'arm-sow');
    clock.advance(300_001);
    await host.handleMessage('c1', { type: 'fire_due' });
    clock.advance(600_001);
    await host.handleMessage('c1', { type: 'fire_due' });

    expect(seenActivity).toBeNull();
    await host.close();
  });

  it('does not let a late drain age a player who is here now', async () => {
    const clock = testClock();
    const { host } = await opened(clock);

    await send(host, 'arm-reap');
    clock.advance(20 * 86_400_000);
    await send(host, 'chop');
    const cameBack = clock.now();
    await host.handleMessage('c1', { type: 'fire_due' });

    expect((await look(host)).at).toBe(cameBack);
    await host.close();
  });

  it('is still true after the host restarts, because hibernation is not a fresh start', async () => {
    const clock = testClock();
    const first = await opened(clock);
    await send(first.host, 'chop');
    await first.host.close();

    const later = testClock();
    later.advance(20 * 86_400_000);
    const again = await opened(later);
    const seen = await look(again.host);

    expect(seen.since).toBe(OPENED);
    expect(seen.at).toBe(OPENED);
    expect(later.now() - seen.inactiveSince).toBe(20 * 86_400_000);
    await again.host.close();
  });
});

describe('#482: a world stored before its ids were keyed', () => {
  it('is refused on open, naming the reset, before anything is written', async () => {
    await aPlayedVillage();
    rewindStoreToLayout7(worldStorePath(dir));

    expect(() => openHost({ dir })).toThrow(/#482/);
    expect(() => openHost({ dir })).toThrow(/boardsmith dev --reset/);
  });
});

describe('#387: a departure whose grace runs out is handed to the host', () => {
  fakeDepartureTimers();

  async function departedWhileHeld() {
    const { told, definition } = presenceWorld({ onArrive: 'greet', onDepart: 'farewell' });
    const waiting: Array<() => void | Promise<void>> = [];
    const { host, drop } = await attached({ dir, definition, hostWork: { hold: (work) => void waiting.push(work) } });
    await drop('c1');
    await afterDepartureTimers(host);
    expect(told).toEqual(['arrive:1']);
    expect(waiting).toHaveLength(1);
    return { told, host, letGo: () => waiting.shift()!() };
  }

  it('runs only when the host lets it go', async () => {
    const { told, host, letGo } = await departedWhileHeld();
    await letGo();
    await host.settled();
    expect(told).toEqual(['arrive:1', 'depart:1']);
    await host.close();
  });

  it('is dropped when the world closed while it waited', async () => {
    const { told, host, letGo } = await departedWhileHeld();
    await host.close();
    await letGo();
    expect(told).toEqual(['arrive:1']);
  });
});

describe('an ended world, as a page sees it (#395)', () => {
  const finish = worldAction<Village>('finish')
    .prompt('End the season')
    .needs(() => [HEARTH])
    .execute((_args, ctx) => {
      ctx.world.complete();
    });
  const seasonal = () => bundle({ world: worldBlock({ actions: [...VILLAGE_ACTIONS, finish] }) });

  async function send(opened: Awaited<ReturnType<typeof attached>>, action: string): Promise<Record<string, unknown> | undefined> {
    await opened.host.handleMessage('c1', { type: 'action', order: nextOrder(), requestId: `r-${action}`, action, args: {} });
    return last(opened.sent, 'c1', 'world_response');
  }

  it('refuses a command after the ending, and still does after a restart', async () => {
    const first = await attached({ dir, definition: seasonal() });
    expect(await send(first, 'finish')).toMatchObject({ ok: true });
    expect(await send(first, 'chop')).toMatchObject({
      ok: false,
      code: 'world-ended',
      message: "This world's season has ended, so it no longer answers commands.",
    });
    await first.host.close();

    const second = await attached({ dir, definition: seasonal() });
    expect(last(second.sent, 'c1', 'world_state')?.notice).toMatch(/reported that it is complete/);
    expect(await send(second, 'chop')).toMatchObject({ ok: false, code: 'world-ended' });
    expect(JSON.stringify(last(second.sent, 'c1', 'world_state')?.view)).toContain('"logs":0');
    await second.host.close();
  });
});

describe('ShufflewickPub #521: a notice reaches its seat now if it is here, and waits in its box either way', () => {
  const alarm = worldAction<Village>('alarm')
    .prompt('Raise the alarm for seats 2 and 3')
    .needs(() => [HEARTH])
    .execute((_args, ctx) => {
      for (const seat of [2, 3]) {
        ctx.world.notify(seat, { payload: { from: ctx.player.seat }, line: 'The alarm sounds.', whenFull: 'dropOldest' });
      }
    });
  const noticed = () =>
    bundle({ world: worldBlock({ notices: { perSeat: 4 }, actions: [...VILLAGE_ACTIONS, alarm] }) });

  it('sends the line to the connected recipient alone, and keeps it in both boxes', async () => {
    const { host, sent, store } = await attached({ dir, definition: noticed() });
    await host.handleMessage('c2', { type: 'hello' });
    const before = sent.length;

    await host.handleMessage('c1', { type: 'action', order: nextOrder(), requestId: 'r1', action: 'alarm', args: {} });

    const frames = sent.slice(before).filter((s) => s.message.type === 'world_events');
    expect(frames.map((f) => f.clientId)).toEqual(['c2']);
    expect(frames[0]!.message.events).toEqual([
      { scope: 'notice', payload: { from: 1 }, text: 'The alarm sounds.' },
    ]);
    expect(store.noticeBox(2).entries.map((entry) => entry.text)).toEqual(['The alarm sounds.']);
    expect(store.noticeBox(3).entries.map((entry) => entry.text)).toEqual(['The alarm sounds.']);
    await host.close();
    const disk = onDisk();
    expect(disk.noticeBox(3).entries).toHaveLength(1);
    disk.close();
  });
});
