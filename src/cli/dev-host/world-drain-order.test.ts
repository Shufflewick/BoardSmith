import { describe, expect, it, beforeEach } from 'vitest';

import { Game, Player, Space, type GameElement, type GameOptions } from '../../engine/index.js';
import {
  worldBudgets,
  worldClockAction,
  type WorldBudgets,
  type WorldDefinition,
} from '../../world/index.js';
import { ResidentWorld } from '../../world/host/index.js';
import { frozenClock } from './frozen-clock.test-helper.js';
import { openWorldStore, worldStorePath } from './world-store.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { leaveNothing } from '../../world/departure.test-helper.js';

const SECOND = 1000;
const LEAD = 60 * SECOND;
const LATE = 20 * SECOND;
const INSERT = 10 * SECOND;
const FROZEN = 30 * SECOND;
const FAR = 400 * SECOND;

class Log extends Space<Chronicle> {
  marks = '';
}

class Chronicle extends Game<Chronicle, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Log]);
  }
}

const LOG = 'log';

const mark = worldClockAction<Chronicle>('mark')
  .needs(() => [LOG])
  .execute((args, { world }) => {
    const log = world.partition(LOG) as Log;
    const label = String(args.label);
    log.marks = log.marks === '' ? label : `${log.marks},${label}`;
    if (args.inserts !== undefined) {
      world.schedule({
        delayMs: Number(args.inserts),
        action: 'mark',
        args: { label: 'inserted' },
      });
    }
    if (args.cancels !== undefined) world.cancel(String(args.cancels));
    if (args.replaces !== undefined) {
      world.schedule({
        key: String(args.replaces),
        delayMs: FAR,
        action: 'mark',
        args: { label: 'replaced' },
      });
    }
  });

const arm = worldClockAction<Chronicle>('arm')
  .needs(() => [])
  .execute((args, { world }) => {
    const mode = String(args.mode);
    if (mode === 'insertion') {
      world.schedule({ delayMs: LEAD, action: 'mark', args: { label: 'early', inserts: INSERT } });
      world.schedule({ delayMs: LEAD + LATE, action: 'mark', args: { label: 'late' } });
      return;
    }
    if (mode === 'cancel' || mode === 'replace') {
      world.schedule({
        delayMs: LEAD,
        action: 'mark',
        args: { label: 'early', [mode === 'cancel' ? 'cancels' : 'replaces']: 'late' },
      });
      world.schedule({ key: 'late', delayMs: LEAD + LATE, action: 'mark', args: { label: 'late' } });
      return;
    }
    if (mode === 'tie') {
      for (const label of ['first', 'second', 'third']) {
        world.schedule({ delayMs: LEAD, action: 'mark', args: { label } });
      }
      return;
    }
    if (mode === 'crowd') {
      for (let index = 0; index < Number(args.count); index++) {
        world.schedule({
          delayMs: LEAD + index * SECOND,
          action: 'mark',
          args: { label: `m${index}` },
        });
      }
      return;
    }
    throw new Error(`no such arming mode: ${mode}`);
  });

function bundle(): ConstructorParameters<typeof ResidentWorld>[0]['definition'] {
  return {
    gameClass: Chronicle,
    gameType: 'chronicle',
    displayName: 'Chronicle',
    world: {
      maxPlayers: 1,
      ordering: 'chronological',
      genesis: (game: Game): Record<string, GameElement> => ({ [LOG]: game.create(Log, 'log') }),
      view: () => [LOG],
      actions: [mark, arm, leaveNothing],
      vacate: 'leave',
    } as WorldDefinition,
  } as ConstructorParameters<typeof ResidentWorld>[0]['definition'];
}

const OPENED = 1_700_000_000_000;

let dir: string;
beforeEach(() => {
  dir = tempTree('bs-drain-order-');
});

async function opened(budgets: WorldBudgets = worldBudgets()): Promise<{
  world: ResidentWorld;
  clock: ReturnType<typeof frozenClock>;
  marks: () => Promise<string>;
  queueReads: () => number;
}> {
  const clock = frozenClock(OPENED);
  const store = openWorldStore(worldStorePath(dir), budgets);
  let queueReads = 0;
  const readQueue = store.pendingEvents.bind(store);
  store.pendingEvents = () => {
    const queue = readQueue();
    queueReads += queue.length;
    return queue;
  };
  let minted = 0;
  const world = new ResidentWorld({
    definition: bundle(),
    seed: 'drain-order',
    budgets,
    store,
    clock,
    presence: () => [],
    mintId: () => `event-${++minted}`,
  });
  await world.start();
  return {
    world,
    clock,
    marks: async () => {
      const stored = await store.read(LOG);
      const attributes = (stored?.json as { attributes?: Record<string, string> }).attributes ?? {};
      return attributes.marks ?? '';
    },
    queueReads: () => queueReads,
  };
}

async function drained(
  mode: string,
  options: { budgets?: WorldBudgets; count?: number } = {},
): Promise<{ world: ResidentWorld; marks: string; jumpMs: number | null; queueReads: number }> {
  const { world, clock, marks, queueReads } = await opened(options.budgets ?? worldBudgets());
  await world.clockCommand('arm', {
    mode,
    ...(options.count === undefined ? {} : { count: options.count }),
  });
  clock.set(OPENED + LEAD + LATE + FROZEN);
  const before = queueReads();
  const fired = await world.fireDue();
  return {
    world,
    marks: await marks(),
    jumpMs: fired?.jumpMs ?? null,
    queueReads: queueReads() - before,
  };
}

describe('#280: a chronological drain reads the queue between its own checkpoints', () => {
  it('commits an event an earlier checkpoint inserted BEFORE the later one already selected', async () => {
    const { world, marks, jumpMs } = await drained('insertion');

    expect(marks).toBe('early,inserted,late');
    expect(jumpMs).toBe(0);
    await world.close();
  });

  it('does NOT fire an entry the preceding checkpoint cancelled', async () => {
    const { world, marks } = await drained('cancel');

    expect(marks).toBe('early');
    await world.close();
  });

  it('does NOT fire an entry the preceding checkpoint displaced with a keyed upsert', async () => {
    const { world, marks } = await drained('replace');

    expect(marks).toBe('early');
    await world.close();
  });

  it('keeps insertion order among events due in the same millisecond', async () => {
    const { world, marks } = await drained('tie');

    expect(marks).toBe('first,second,third');
    await world.close();
  });

  it('spends at most one batch and re-arms for the rest, so a re-read is not a loop', async () => {
    const { world, marks } = await drained('crowd', {
      budgets: worldBudgets({ drainBatch: 2 }),
      count: 5,
    });

    expect(marks).toBe('m0,m1');
    await world.close();
  });

  it('never decodes the whole queue to drain it (#746, #953)', async () => {
    const { world, marks, queueReads } = await drained('crowd', { count: 5 });

    expect(marks).toBe('m0,m1,m2,m3,m4');
    expect(queueReads).toBe(0);
    await world.close();
  });
});
