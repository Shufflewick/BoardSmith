import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Action,
  Game,
  Player,
  dueSeats,
  loop,
  simultaneousActionStep,
  type GameOptions,
  type SeatActivityState,
} from '../../engine/index.js';
import {
  executeOp,
  type GameDefinitionLike,
  type Op,
  type OpResult,
} from '../../session/index.js';
import { ErrorCode } from '../../types/protocol.js';
import {
  PLAYBACK_MS,
  fixedDeployDefinition,
  levelUpWhenAllowed,
  playbackDefinition,
  untimedDeployDefinition,
  validateGatedDefinition,
  watchDeployDefinition,
} from '../../session/testing/fixtures/timed-step-fixture.js';
import type { WorldHostClock } from './node-world-clock.js';
import { MultiplayerHost, type HostOutbound, type MultiplayerHostOptions } from './multiplayer-host.js';
import { createDevHostClientMemory } from './test-client-memory.js';
import { pageFrames } from './page-frames.test-helper.js';
import { succeeded } from '../../session/op-result.test-helper.js';

const clients = createDevHostClientMemory();
beforeEach(() => clients.reset());

const WINDOW_MS = 120_000;
const START = 1_700_000_000_000;

interface FakeClock extends WorldHostClock {
  advance(ms: number): void;
  readonly fires: Array<() => void>;
  readonly armedDelay: number | null;
}

function fakeClock(): FakeClock {
  let now = START;
  let timer: { at: number; delay: number; fire: () => void } | null = null;
  const fires: Array<() => void> = [];
  return {
    now: () => now,
    yieldTurn: async () => {},
    arm(delayMs, fire) {
      if (delayMs === null) {
        timer = null;
        return;
      }
      fires.push(fire);
      timer = { at: now + delayMs, delay: delayMs, fire };
    },
    advance(ms) {
      now += ms;
      if (timer && timer.at <= now) {
        const due = timer;
        timer = null;
        due.fire();
      }
    },
    fires,
    get armedDelay() {
      return timer?.delay ?? null;
    },
  };
}

class StuckGame extends Game<StuckGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerAction(Action.create('wait').execute(() => ({ success: true })));
    this.setFlow({
      root: loop({
        maxIterations: 3,
        do: simultaneousActionStep<StuckGame>({
          name: 'stuck',
          actions: ['wait'],
          playerDone: () => false,
          timed: true,
        }),
      }),
    });
  }
}
const stuckDefinition: GameDefinitionLike = { gameClass: StuckGame, gameType: 'stuck', minPlayers: 2, maxPlayers: 2 };

class HeldGame extends Game<HeldGame, Player> {
  scouted: number[] = [];
  constructor(options: GameOptions) {
    super(options);
    this.registerActions(
      Action.create<HeldGame>('scout')
        .condition({ 'has not scouted': (ctx) => !(ctx.game as HeldGame).scouted.includes(ctx.player.seat) })
        .execute((_a, ctx) => {
          (ctx.game as HeldGame).scouted.push(ctx.player.seat);
          return { success: true, followUp: { action: 'loot' } };
        }),
      Action.create<HeldGame>('loot').chooseFrom('where', { choices: ['north', 'south'] }).execute(() => {}),
      Action.create<HeldGame>('commit').execute(() => ({ success: true })),
    );
    this.setFlow({
      root: loop({
        maxIterations: 3,
        while: (ctx) => (ctx.game as HeldGame).scouted.length < 2,
        do: simultaneousActionStep<HeldGame>({ name: 'raid', actions: ['scout'], timed: true }),
      }),
    });
  }
}
const heldDefinition: GameDefinitionLike = { gameClass: HeldGame, gameType: 'held', minPlayers: 2, maxPlayers: 2 };

type Executed = { op: Op; result: OpResult };

function makeHost(
  def: GameDefinitionLike,
  extra: Partial<MultiplayerHostOptions> & { stallBots?: boolean } = {},
) {
  const { stallBots, ...options } = extra;
  const clock = fakeClock();
  const sent: Array<{ clientId: string; msg: HostOutbound }> = [];
  const executed: Executed[] = [];
  const host = new MultiplayerHost({
    playerCount: 2,
    minPlayers: 2,
    maxPlayers: 2,
    makeSeed: () => 'deadline',
    clock,
    defaultTimePerTurn: '2m',
    idleAction: { name: 'commit' },
    executeOp: async (gameOptions, snap, pend, op, hostOptions) => {
      const asked = stallBots && op.type === 'botSuggest' ? { ...op, seats: [] } as typeof op : op;
      const result = await executeOp(def, gameOptions, snap, pend, asked, hostOptions);
      executed.push({ op, result });
      return result;
    },
    send: (clientId, msg) => {
      sent.push({ clientId, msg });
      clients.remember(clientId, msg);
    },
    ...options,
  });
  const frames = (clientId: string) => pageFrames(sent, clientId);
  const lastFrame = (clientId: string) => frames(clientId).at(-1)!;
  const errors = (clientId: string) =>
    sent.filter((e) => e.clientId === clientId && e.msg.type === 'error').map((e) => (e.msg as { message: string }).message);
  const closesSeat = (op: Op): op is Extract<Op, { type: 'action' | 'expireSeat' }> =>
    op.type === 'action' || op.type === 'expireSeat';
  const actionsFor = (seat: number) =>
    executed.filter((e) => closesSeat(e.op) && e.op.player === seat);
  const act = (clientId: string, requestId: string, actionName: string) =>
    host.handleMessage(clientId, {
      type: 'server_request',
      requestId,
      op: 'action',
      payload: { actionName, args: {}, boundaryKey: clients.key(clientId) },
    });
  const commit = (clientId: string, requestId: string) => act(clientId, requestId, 'commit');
  // A bot whose only move never ends its turn spins the pump to its 500-move cap (#332), so seat it with stallBots.
  const seatBoth = async () => {
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('B', { type: 'hello' });
    await host.handleMessage('B', { type: 'join', seat: 2 });
    await host.handleMessage('A', { type: 'restart' });
    expect(error).not.toHaveBeenCalled();
    executed.length = 0;
  };
  const actions = () => executed.filter((e) => closesSeat(e.op));
  const expiries = () => executed.filter((e) => e.op.type === 'expireSeat');
  const reported = async () => {
    await vi.waitFor(() => expect(errors('A')).toHaveLength(1));
    return errors('A')[0];
  };
  const firesNothing = async (fire: () => void) => {
    fire();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(actions()).toHaveLength(0);
  };
  const due = (clientId: string) =>
    dueSeats((lastFrame(clientId).view as { flowState: SeatActivityState }).flowState);
  return { host, clock, lastFrame, errors, actions, actionsFor, expiries, reported, firesNothing, act, commit, seatBoth, due };
}

let info: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  info = vi.spyOn(console, 'info').mockImplementation(() => {});
  error = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('MultiplayerHost step deadlines (#302)', () => {
  it('stamps every game_state frame with the deadline and the host clock', async () => {
    const h = makeHost(fixedDeployDefinition);
    await h.seatBoth();

    expect(h.clock.armedDelay).toBe(WINDOW_MS);
    const frame = h.lastFrame('A');
    expect(frame.deadlineAt).toBe(START + WINDOW_MS);
    expect(frame.serverNow).toBe(START);
    expect(h.lastFrame('B').deadlineAt).toBe(START + WINDOW_MS);
  });

  it('gives a timed step the game\'s declared time per turn, however long', async () => {
    const h = makeHost(fixedDeployDefinition, { defaultTimePerTurn: '48h' });
    await h.seatBoth();

    expect(h.lastFrame('A').deadlineAt).toBe(START + 48 * 60 * 60 * 1000);
  });

  it('gives a timed step five minutes when the game declares no time per turn', async () => {
    const h = makeHost(fixedDeployDefinition, { defaultTimePerTurn: undefined });
    await h.seatBoth();

    expect(h.lastFrame('A').deadlineAt).toBe(START + 5 * 60 * 1000);
  });

  it('sends watchEndsAt null on a timed step with no watch time', async () => {
    const h = makeHost(fixedDeployDefinition);
    await h.seatBoth();

    expect(h.lastFrame('A').watchEndsAt).toBeNull();
  });

  it('adds the watch time the step opened with to the time per turn, and says when watching ends (#1831)', async () => {
    const h = makeHost(watchDeployDefinition, { maxWatchSeconds: 123 });
    await h.seatBoth();

    expect(h.lastFrame('A').watchEndsAt).toBe(START + 40_000);
    expect(h.lastFrame('A').deadlineAt).toBe(START + 40_000 + WINDOW_MS);
    expect(h.clock.armedDelay).toBe(40_000 + WINDOW_MS);

    h.clock.advance(1_000);
    await h.commit('A', 'a1');
    expect(h.lastFrame('B').watchEndsAt).toBe(START + 40_000);
    expect(h.lastFrame('B').deadlineAt).toBe(START + 40_000 + WINDOW_MS);
    expect(error).not.toHaveBeenCalled();
  });

  it('cuts watch time to the game\'s maxWatchSeconds, and says so', async () => {
    const h = makeHost(watchDeployDefinition, { maxWatchSeconds: 30 });
    await h.host.handleMessage('A', { type: 'hello' });

    expect(h.lastFrame('A').watchEndsAt).toBe(START + 30_000);
    expect(h.lastFrame('A').deadlineAt).toBe(START + 30_000 + WINDOW_MS);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('"maxWatchSeconds" is 30'));
  });

  it('sends deadlineAt null on a step with no window, and arms nothing', async () => {
    const h = makeHost(untimedDeployDefinition);
    await h.seatBoth();

    expect(h.lastFrame('A').deadlineAt).toBeNull();
    expect(h.lastFrame('A').serverNow).toBe(START);
    expect(h.clock.fires).toHaveLength(0);
  });

  it('lands the idle action for the silent seat when the window elapses, and leaves the seat that acted alone', async () => {
    const h = makeHost(fixedDeployDefinition);
    await h.seatBoth();
    await h.commit('A', 'a1');
    const armedKey = clients.key('B');
    expect(h.actionsFor(1)).toHaveLength(1);

    h.clock.advance(WINDOW_MS);

    await vi.waitFor(() => expect(h.actionsFor(2)).toHaveLength(1));
    const [idle] = h.actionsFor(2);
    expect(idle.op).toEqual({ type: 'expireSeat', idleAction: 'commit', args: {}, player: 2, boundaryKey: armedKey });
    expect(idle.result.success).toBe(true);
    expect(h.actionsFor(1)).toHaveLength(1);
    await vi.waitFor(() => expect(clients.key('A')).not.toBe(armedKey));
    expect(h.lastFrame('A').deadlineAt).toBe(START + 2 * WINDOW_MS);
    expect(error).not.toHaveBeenCalled();
  });

  it('closes seats held for a follow-up when the window elapses, though the step offers them no idle action (#494)', async () => {
    const h = makeHost(heldDefinition);
    await h.seatBoth();
    for (const [client, requestId] of [['A', 's1'], ['B', 's2']] as const) {
      await h.host.handleMessage(client, {
        type: 'server_request',
        requestId,
        op: 'action',
        payload: { actionName: 'scout', args: {}, boundaryKey: clients.key(client) },
      });
    }
    expect(h.due('A')).toEqual([1, 2]);

    h.clock.advance(WINDOW_MS);

    await vi.waitFor(() => expect(h.expiries()).toHaveLength(2));
    for (const idle of h.expiries()) {
      expect(idle.op).toMatchObject({ type: 'expireSeat', idleAction: 'commit' });
      expect(idle.result.success).toBe(true);
    }
    await vi.waitFor(() => expect(h.lastFrame('A').view).toMatchObject({ flowState: { complete: true } }));
    expect(error).not.toHaveBeenCalled();
  });

  it('refuses the timer op as stale when a human closed the round first, instead of landing it on the next round', async () => {
    const h = makeHost(fixedDeployDefinition);
    await h.seatBoth();
    await h.commit('B', 'b1');
    const armedKey = clients.key('A');

    const human = h.commit('A', 'a1');
    h.clock.advance(WINDOW_MS);
    await human;

    await vi.waitFor(() => expect(h.actionsFor(1)).toHaveLength(2));
    const [humanCommit, timerCommit] = h.actionsFor(1);
    expect(humanCommit.op.type).toBe('action');
    expect(humanCommit.result.success).toBe(true);
    expect(timerCommit.op).toMatchObject({ type: 'expireSeat', boundaryKey: armedKey });
    expect(timerCommit.result).toMatchObject({ success: false, errorCode: ErrorCode.STALE_SUBMISSION });
    expect(clients.key('A')).not.toBe(armedKey);
    expect(h.due('A')).toContain(1);
    await vi.waitFor(() => expect(info).toHaveBeenCalledWith(expect.stringContaining('moved on')));
    expect(error).not.toHaveBeenCalled();
    expect(h.errors('A')).toEqual([]);
  });

  it('submits the idle action for a bot seat that still owes its move once the window elapses, so the round moves (#1527)', async () => {
    const h = makeHost(fixedDeployDefinition, { stallBots: true });
    await h.host.handleMessage('A', { type: 'hello' });
    const armedKey = clients.key('A');

    h.clock.advance(WINDOW_MS);

    await vi.waitFor(() => expect(clients.key('A')).not.toBe(armedKey));
    await h.host.settled();
    expect(h.expiries().map((e) => (e.op as { player: number }).player)).toEqual([1, 2]);
    expect(h.errors('A')).toEqual([]);
  });

  it('wakes a bot whose pump stopped when only it is still due as the window elapses, and the bot moves (#1527)', async () => {
    let refuseSearches = false;
    const h = makeHost(fixedDeployDefinition, {
      executeOp: async (gameOptions, snap, pend, op, hostOptions) => {
        if (refuseSearches && op.type === 'botSuggest') {
          return { success: false, error: 'The bot executor did not answer in time.', category: 'executor' };
        }
        return executeOp(fixedDeployDefinition, gameOptions, snap, pend, op, hostOptions);
      },
    });
    await h.host.handleMessage('A', { type: 'hello' });
    refuseSearches = true;
    await h.commit('A', 'a1');
    await h.host.settled();
    expect(h.due('A')).toEqual([2]);
    const armedKey = clients.key('A');
    refuseSearches = false;

    h.clock.advance(WINDOW_MS);

    await vi.waitFor(() => expect(clients.key('A')).not.toBe(armedKey));
    await h.host.settled();
    expect(h.expiries()).toEqual([]);
    expect(h.errors('A')).toEqual([]);
  });

  it('waits for a bot still searching when the window elapses before it checks that the round moved (#698)', async () => {
    const held: Array<() => void> = [];
    let holding = false;
    const h = makeHost(fixedDeployDefinition, {
      executeOp: async (gameOptions, snap, pend, op, hostOptions) => {
        if (holding && op.type === 'botSuggest') await new Promise<void>((resolve) => held.push(resolve));
        return executeOp(fixedDeployDefinition, gameOptions, snap, pend, op, hostOptions);
      },
    });
    await h.host.handleMessage('A', { type: 'hello' });
    holding = true;
    await h.commit('A', 'a1');
    await vi.waitFor(() => expect(held).toHaveLength(1));
    expect(h.due('A')).toEqual([2]);
    const armedKey = clients.key('A');

    h.clock.advance(WINDOW_MS);
    expect(clients.key('A')).toBe(armedKey);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.errors('A')).toEqual([]);

    holding = false;
    held.splice(0).forEach((release) => release());
    await vi.waitFor(() => expect(clients.key('A')).not.toBe(armedKey));
    await h.host.settled();
    expect(error).not.toHaveBeenCalled();
    expect(h.errors('A')).toEqual([]);
  });

  it('reports an idle action the game refuses in the terminal and to every client', async () => {
    const h = makeHost(fixedDeployDefinition, { idleAction: { name: 'surrender' } });
    await h.seatBoth();

    h.clock.advance(WINDOW_MS);

    expect(await h.reported()).toMatch(/"surrender" was refused for seat 1/);
    expect(h.errors('B')).toEqual(h.errors('A'));
    expect(error).toHaveBeenCalledWith(expect.stringContaining('"surrender" was refused'));
  });

  it('reports an idle action that is accepted but leaves the round open', async () => {
    // `wait` never ends a turn, so a bot holding seat 2 during setup would wait forever.
    const h = makeHost(stuckDefinition, { idleAction: { name: 'wait' }, stallBots: true });
    await h.seatBoth();

    h.clock.advance(WINDOW_MS);

    expect(await h.reported()).toMatch(/did not move/);
    expect(h.actionsFor(1)).toHaveLength(1);
    expect(h.actionsFor(2)).toHaveLength(1);
    expect(error).toHaveBeenCalledTimes(1);
  });

  it('reports a timed step in a game that declares no idleAction', async () => {
    const h = makeHost(fixedDeployDefinition, { idleAction: undefined });
    await h.seatBoth();

    h.clock.advance(WINDOW_MS);

    expect(await h.reported()).toMatch(/no "idleAction"/);
    expect(h.actions()).toHaveLength(0);
  });

  it('fires the deadline now when a client asks, and refuses when no window is open', async () => {
    const h = makeHost(fixedDeployDefinition);
    await h.seatBoth();
    const armedKey = clients.key('A');

    await h.host.handleMessage('A', { type: 'fireDeadline' });

    expect(h.actionsFor(1)).toHaveLength(1);
    expect(h.actionsFor(2)).toHaveLength(1);
    expect(clients.key('A')).not.toBe(armedKey);

    const untimed = makeHost(untimedDeployDefinition);
    await untimed.seatBoth();
    await untimed.host.handleMessage('A', { type: 'fireDeadline' });
    expect(untimed.errors('A')).toEqual(['No step deadline is open right now, so there is nothing to fire.']);
  });

  it('clears the timer on restart, so the old window can never fire into the new game', async () => {
    const h = makeHost(fixedDeployDefinition);
    await h.seatBoth();
    const oldFire = h.clock.fires.at(-1)!;

    h.clock.advance(WINDOW_MS / 2);
    await h.host.handleMessage('A', { type: 'restart' });

    expect(h.clock.armedDelay).toBe(WINDOW_MS);
    expect(h.lastFrame('A').deadlineAt).toBe(START + WINDOW_MS / 2 + WINDOW_MS);
    await h.firesNothing(oldFire);
  });

  it('clears the timer when a New game is configured from the lobby', async () => {
    const h = makeHost(fixedDeployDefinition);
    await h.seatBoth();
    const oldFire = h.clock.fires.at(-1)!;

    await h.host.handleMessage('A', { type: 'configure', gameOptions: {} });

    await h.firesNothing(oldFire);
    expect(h.clock.armedDelay).toBe(WINDOW_MS);
  });

  it('a reloaded page is re-sent the same deadline and does not re-arm the window', async () => {
    const h = makeHost(fixedDeployDefinition);
    await h.seatBoth();
    const armed = h.clock.fires.length;

    h.clock.advance(30_000);
    await h.host.handleMessage('A', { type: 'hello' });

    expect(h.clock.fires).toHaveLength(armed);
    expect(h.lastFrame('A')).toMatchObject({ deadlineAt: START + WINDOW_MS, serverNow: START + 30_000 });
  });

  it('a session restored mid-window arms that window', async () => {
    const opened = succeeded(await executeOp(fixedDeployDefinition, { playerCount: 2, seed: 'seed' }, null, null, { type: 'start' }));
    const h = makeHost(fixedDeployDefinition, {
      seedSnapshot: opened.snapshot as NonNullable<MultiplayerHostOptions['seedSnapshot']>,
    });
    await h.seatBoth();

    expect(h.clock.armedDelay).toBe(WINDOW_MS);
    expect(h.lastFrame('A').deadlineAt).toBe(START + WINDOW_MS);
  });
});

describe('MultiplayerHost stamps every op with its clock (#1532)', () => {
  it('greys and refuses an action during the first part of a timed step, and lands it once that has passed', async () => {
    const h = makeHost(playbackDefinition);
    await h.seatBoth();
    const reason = 'The battle is still playing back.';
    const offer = () => (h.lastFrame('A').view as { state: { disabledActions?: Record<string, string> } }).state.disabledActions;
    expect(offer()).toEqual({ levelUp: reason });

    await h.act('A', 'early', 'levelUp');
    const [early] = h.actionsFor(1);
    expect(early.result.success).toBe(false);
    expect((early.result as { error: string }).error).toContain(reason);

    h.clock.advance(PLAYBACK_MS);
    await h.act('A', 'late', 'levelUp');
    expect(h.actionsFor(1)[1].result.success).toBe(true);
    expect(offer()).toBeUndefined();
  });

  it('offers a clock-greyed action again once its time has passed, with no other move, and still closes the step (#1536)', async () => {
    const h = makeHost(playbackDefinition);
    await h.seatBoth();
    const offer = () => (h.lastFrame('A').view as { state: { disabledActions?: Record<string, string> } }).state.disabledActions;
    expect(offer()).toEqual({ levelUp: 'The battle is still playing back.' });
    expect(h.clock.armedDelay).toBe(PLAYBACK_MS);

    h.clock.advance(PLAYBACK_MS);
    await vi.waitFor(() => expect(offer()).toBeUndefined());
    expect(h.actions()).toHaveLength(0);
    expect(h.clock.armedDelay).toBe(WINDOW_MS - PLAYBACK_MS);

    h.clock.advance(WINDOW_MS - PLAYBACK_MS);
    await vi.waitFor(() => expect(h.expiries()).toHaveLength(2));
  });

  it('arms again when a re-offer still waits on the same instant, as when its clock read a hair early', async () => {
    let early = true;
    const h = makeHost(playbackDefinition, {
      executeOp: async (gameOptions, snap, pend, op, hostOptions) => {
        const now = op.type === 'reoffer' && early ? hostOptions!.now! - 1 : hostOptions?.now;
        if (op.type === 'reoffer') early = false;
        return executeOp(playbackDefinition, gameOptions, snap, pend, op, { ...hostOptions, now });
      },
    });
    await h.seatBoth();
    const offer = () => (h.lastFrame('A').view as { state: { disabledActions?: Record<string, string> } }).state.disabledActions;

    h.clock.advance(PLAYBACK_MS);
    await vi.waitFor(() => expect(h.clock.armedDelay).toBe(0));
    expect(offer()).toEqual({ levelUp: 'The battle is still playing back.' });

    h.clock.advance(0);
    await vi.waitFor(() => expect(offer()).toBeUndefined());
    expect(h.clock.armedDelay).toBe(WINDOW_MS - PLAYBACK_MS);
  });

  it('wakes a bot that waits for an action validate refuses until the playback ends, and it takes it then (#1537)', async () => {
    const h = makeHost({ ...validateGatedDefinition, bot: levelUpWhenAllowed }, { idleAction: { name: 'done' } });
    await h.host.handleMessage('A', { type: 'hello' });
    await h.act('A', 'a1', 'done');
    await h.host.settled();
    expect(h.actionsFor(2)).toHaveLength(0);
    expect(h.clock.armedDelay).toBe(PLAYBACK_MS);

    h.clock.advance(PLAYBACK_MS);
    await vi.waitFor(() => expect(h.actionsFor(2).map((e) => (e.op as { actionName: string }).actionName)).toEqual(['levelUp', 'done']));
    expect(h.actionsFor(2).every((e) => e.result.success)).toBe(true);
    expect(h.clock.armedDelay).toBeNull();
    expect(h.errors('A')).toEqual([]);
  });

  it('skips the wait to when a clock-greyed action opens when a client asks, and the deadline keeps the time skipped (#1547)', async () => {
    const h = makeHost(playbackDefinition);
    await h.seatBoth();
    const offer = () => (h.lastFrame('A').view as { state: { disabledActions?: Record<string, string> } }).state.disabledActions;
    expect(h.lastFrame('A').reofferAt).toBe(START + PLAYBACK_MS);

    await h.host.handleMessage('A', { type: 'skipWait' });

    expect(offer()).toBeUndefined();
    expect(h.lastFrame('A')).toMatchObject({ reofferAt: null, deadlineAt: START + WINDOW_MS, serverNow: START + PLAYBACK_MS });
    expect(h.clock.armedDelay).toBe(WINDOW_MS - PLAYBACK_MS);
    await h.act('A', 'skipped', 'levelUp');
    expect(h.actionsFor(1)[0].result.success).toBe(true);

    await h.host.handleMessage('A', { type: 'skipWait' });
    expect(h.errors('A')).toEqual(['No greyed action is waiting on the step clock right now, so there is no wait to skip.']);
  });

  it('starts a new game on the real clock after a skipped wait (#1547)', async () => {
    const h = makeHost(playbackDefinition);
    await h.seatBoth();
    await h.host.handleMessage('A', { type: 'skipWait' });

    await h.host.handleMessage('A', { type: 'restart' });

    expect(h.lastFrame('A')).toMatchObject({ reofferAt: START + PLAYBACK_MS, deadlineAt: START + WINDOW_MS, serverNow: START });
    expect(h.clock.armedDelay).toBe(PLAYBACK_MS);
  });

  it('reports an offer it could not build again, and still arms the deadline', async () => {
    const h = makeHost(playbackDefinition, {
      executeOp: async (gameOptions, snap, pend, op, hostOptions) =>
        op.type === 'reoffer'
          ? { success: false, error: 'the rules threw', category: 'executor' }
          : executeOp(playbackDefinition, gameOptions, snap, pend, op, hostOptions),
    });
    await h.seatBoth();

    h.clock.advance(PLAYBACK_MS);
    expect(await h.reported()).toContain('could not be offered again: the rules threw');
    expect(h.clock.armedDelay).toBe(WINDOW_MS - PLAYBACK_MS);
  });
});


describe('MultiplayerHost in tutorial mode (#1997)', () => {
  it('opens no deadline on a timed step, so a lesson waits for its learner as the browser tutorial does', async () => {
    const lesson = { ...fixedDeployDefinition, bot: {}, tutorial: { learnerSeat: 1, steps: [{ id: 'commit', gate: { action: 'commit' } }] } };
    const h = makeHost(lesson, { tutorial: { choice: true, learnerSeat: 1 } });

    await h.host.handleMessage('A', { type: 'hello' });

    expect(h.lastFrame('A').deadlineAt).toBeNull();
    expect(h.clock.armedDelay).toBeNull();
  });
});
