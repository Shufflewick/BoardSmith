import { describe, it, expect, expectTypeOf } from 'vitest';
import { Game, Player, Action, execute, loop, actionStep, type GameOptions, type RunOutcome } from '../engine/index.js';
import { executeOp, type GameDefinitionLike } from './stateless-ops.js';
import {
  SnapshotSessionHost,
  type PublishMeta,
  type SnapshotHostState,
  type SnapshotSessionAdapters,
} from './snapshot-session-host.js';
import { boundaryKeyOfHost } from './testing/boundary-stamp.js';

function finishedGameDef(winnerSeats: number[], draw = false): GameDefinitionLike {
  class FinishedGame extends Game<FinishedGame, Player> {
    constructor(options: GameOptions) {
      super(options);
      this.registerAction(Action.create('noop').execute(() => ({ success: true })));
      this.setFlow({
        root: execute(() => {}),
      });
    }

    override getWinners(): Player[] {
      return this.isFinished() ? winnerSeats.map((seat) => this.getPlayer(seat)!) : [];
    }

    override isDraw(): boolean {
      return draw;
    }
  }
  return { gameClass: FinishedGame, gameType: 'finished', minPlayers: 1, maxPlayers: 4 };
}

function actionFinishDef(flowEnds: boolean, outcome?: RunOutcome): GameDefinitionLike {
  class ActionFinishGame extends Game<ActionFinishGame, Player> {
    constructor(options: GameOptions) {
      super(options);
      this.registerAction(
        Action.create('win').execute((_args, ctx) => {
          this.finish([ctx.player as Player], outcome);
        }),
      );
      this.setFlow({
        root: loop({
          maxIterations: 10,
          while: (ctx) => !flowEnds || !ctx.game.isFinished(),
          do: actionStep({ actions: ['win'] }),
        }),
      });
    }
  }
  return { gameClass: ActionFinishGame, gameType: 'action-finish', minPlayers: 1, maxPlayers: 4 };
}

function leaderDef(): GameDefinitionLike {
  class LeaderGame extends Game<LeaderGame, Player> {
    points: Record<number, number> = {};

    constructor(gameOptions: GameOptions) {
      super(gameOptions);
      this.registerAction(
        Action.create('win').execute((_args, ctx) => {
          const seat = (ctx.player as Player).seat;
          this.points[seat] = (this.points[seat] ?? 0) + 1;
        }),
      );
      this.setFlow({ root: loop({ maxIterations: 10, do: actionStep({ actions: ['win'] }) }) });
    }

    override getWinners(): Player[] {
      const scored = Object.entries(this.points).sort(([, a], [, b]) => b - a);
      return scored.length > 0 ? [this.getPlayer(Number(scored[0]![0]))!] : [];
    }
  }
  return { gameClass: LeaderGame, gameType: 'leader', minPlayers: 1, maxPlayers: 4 };
}

const options = { playerCount: 3, seed: 'bs490' };

function makeAdapters(def: GameDefinitionLike) {
  const records: Array<{ views: unknown[]; spectator: unknown; meta: PublishMeta }> = [];
  const adapters: SnapshotSessionAdapters = {
    playerCount: options.playerCount,
    executeOp: (snap, pend, op) => executeOp(def, options, snap, pend, op),
    push: () => {},
    record: ({ players, spectator }, meta) => records.push({ views: players, spectator, meta }),
  };
  return { adapters, records };
}

function makeHost(def: GameDefinitionLike) {
  const { adapters, records } = makeAdapters(def);
  return { host: new SnapshotSessionHost(adapters), records };
}

async function playWin(host: SnapshotSessionHost, records: Array<{ meta: PublishMeta }>) {
  const seat = records.at(-1)!.meta.turnBoundary.dueSeats[0]!;
  const res = await host.handleOp(seat, {
    type: 'action',
    actionName: 'win',
    player: seat,
    args: {},
    boundaryKey: boundaryKeyOfHost(host),
  });
  expect(res.success).toBe(true);
  return seat;
}

function restoreSecond(def: GameDefinitionLike, first: ReturnType<typeof makeHost>) {
  const stored = JSON.parse(JSON.stringify(first.host.durableState())) as SnapshotHostState;
  const last = first.records.at(-1)!;
  const { adapters, records } = makeAdapters(def);
  const host = SnapshotSessionHost.restore(adapters, { ...stored, playerViews: last.views, spectatorView: last.spectator, botSeats: [] });
  return { host, records };
}

async function restoredFromFinished(winnerSeats: number[], draw = false) {
  const def = finishedGameDef(winnerSeats, draw);
  const first = makeHost(def);
  await first.host.start();
  expect(first.host.isComplete).toBe(true);
  return restoreSecond(def, first);
}

async function restoredFromActionFinish(flowEnds: boolean) {
  const def = actionFinishDef(flowEnds);
  const first = makeHost(def);
  await first.host.start();
  expect(first.host.isComplete).toBe(false);
  const seat = await playWin(first.host, first.records);
  expect(first.host.winners).toEqual([seat]);
  return { seat, ...restoreSecond(def, first) };
}

describe('a host restored from a finished game publishes its outcome (#490)', () => {
  it('the restore records the game as complete, with its winners', async () => {
    const { host, records } = await restoredFromFinished([2]);
    expect(records.at(-1)!.meta).toMatchObject({ cause: 'restore', isComplete: true, winners: [2], isDraw: false });
    expect(host.isComplete).toBe(true);
    expect(host.winners).toEqual([2]);
  });

  it('a republish after the restore records the game as complete, with its winners', async () => {
    const { host, records } = await restoredFromFinished([1, 3]);
    host.broadcastCurrent();
    expect(records.at(-1)!.meta).toMatchObject({ cause: 'republish', isComplete: true, winners: [1, 3], isDraw: false });
  });

  it('a finished game that declares a draw is restored as a draw, not as a running game', async () => {
    const { records } = await restoredFromFinished([], true);
    expect(records.at(-1)!.meta).toMatchObject({ isComplete: true, winners: [], isDraw: true });
    expect(records.at(-1)!.meta.turnBoundary.dueSeats).toEqual([]);
  });

  it('a finished game with no winners and no declared draw is a loss for everyone, not a draw (#1625)', async () => {
    const { records } = await restoredFromFinished([]);
    expect(records.at(-1)!.meta).toMatchObject({ isComplete: true, winners: [], isDraw: false });
  });

  it("publishes every seat's finishing place beside the winners (#1724)", async () => {
    const { records } = await restoredFromFinished([2]);
    expect(records.at(-1)!.meta).toMatchObject({ winners: [2], places: [[2], [1, 3]] });
  });

  it('durableState() is the snapshot, its status and the pending selections, and nothing else (#536, #1947)', async () => {
    expectTypeOf<keyof SnapshotHostState>().toEqualTypeOf<'snapshot' | 'status' | 'pendingStates'>();
    const { host } = makeHost(finishedGameDef([2]));
    await host.start();
    const state = host.durableState();
    expect(Object.keys(state).sort()).toEqual(['pendingStates', 'snapshot', 'status']);
    expect(state.status).toMatchObject({ isComplete: true, winners: [2] });
  });

  it('a finished game restored from { snapshot, status, pendingStates } alone publishes as complete with its winners', async () => {
    const def = finishedGameDef([3]);
    const first = makeHost(def);
    await first.host.start();
    const stored = JSON.parse(JSON.stringify(first.host.durableState())) as SnapshotHostState;
    const { adapters, records } = makeAdapters(def);
    SnapshotSessionHost.restore(adapters, { ...stored, botSeats: [] });
    expect(records.at(-1)!.meta).toMatchObject({ isComplete: true, winners: [3], isDraw: false });
    expect(records.at(-1)!.meta.turnBoundary.dueSeats).toEqual([]);
  });

  it('restore refuses a status without its turn boundary or its winners, naming what is missing', async () => {
    const { host } = makeHost(finishedGameDef([2]));
    await host.start();
    const stored = host.durableState();
    const { adapters, records } = makeAdapters(finishedGameDef([2]));
    const { turnBoundary: _t, ...noBoundary } = stored.status!;
    expect(() => SnapshotSessionHost.restore(adapters, { ...stored, status: noBoundary, botSeats: [] } as never)).toThrow(/turn boundary/);
    const { winners: _w, ...noWinners } = stored.status!;
    expect(() => SnapshotSessionHost.restore(adapters, { ...stored, status: noWinners, botSeats: [] } as never)).toThrow(/winners/);
    expect(() => SnapshotSessionHost.restore(adapters, { ...stored, snapshot: null, status: null, botSeats: [] })).toThrow(/snapshot/);
    expect(records).toEqual([]);
  });

  it('restore refuses winners that are not seats of this table', async () => {
    const { host } = makeHost(finishedGameDef([2]));
    await host.start();
    const stored = host.durableState();
    const { adapters } = makeAdapters(finishedGameDef([2]));
    for (const winners of [[0], [4], [1.5], ['2']] as unknown as number[][]) {
      expect(() => SnapshotSessionHost.restore(adapters, { ...stored, status: { ...stored.status!, winners }, botSeats: [] } as never)).toThrow(/seats 1 to 3/);
    }
  });

  it('a game a seat finishes with an action op is restored as complete, with that seat the winner', async () => {
    const { seat, records } = await restoredFromActionFinish(true);
    expect(records.at(-1)!.meta).toMatchObject({ isComplete: true, winners: [seat], isDraw: false });
    expect(records.at(-1)!.meta.turnBoundary.dueSeats).toEqual([]);
  });

  it('winners for a game that is not complete round-trip as they were, so the table can wake', async () => {
    const def = leaderDef();
    const first = makeHost(def);
    await first.host.start();
    const seat = await playWin(first.host, first.records);
    expect(first.records.at(-1)!.meta).toMatchObject({ isComplete: false, winners: [seat] });
    expect(first.host.durableState().status).toMatchObject({ isComplete: false, winners: [seat] });

    const { host, records } = restoreSecond(def, first);
    expect(records.at(-1)!.meta).toMatchObject({ isComplete: false, winners: [seat], isDraw: false });
    expect(records.at(-1)!.meta.turnBoundary.dueSeats).not.toEqual([]);
    expect(host.durableState().status?.winners).toEqual([seat]);
  });

  it('a game finished inside a loop that does not stop on isFinished() is restored as complete too (#492)', async () => {
    const { seat, host, records } = await restoredFromActionFinish(false);
    expect(records.at(-1)!.meta).toMatchObject({ isComplete: true, winners: [seat], isDraw: false });
    expect(host.durableState().status).toMatchObject({ isComplete: true, winners: [seat] });
  });

  it("publishes a finished game's run outcome in GameStatus and PublishMeta and preserves it across restore (#2021)", async () => {
    const outcome: RunOutcome = { score: 7, summary: '7/8 souls', scores: { 1: 7, 2: 4, 3: 2 } };
    const def = actionFinishDef(true, outcome);
    const first = makeHost(def);
    await first.host.start();
    expect(first.records.at(-1)!.meta.outcome).toBeUndefined();
    expect('outcome' in first.records.at(-1)!.meta).toBe(false);

    const seat = await playWin(first.host, first.records);
    expect(first.host.durableState().status?.outcome).toEqual(outcome);
    expect(first.records.at(-1)!.meta).toMatchObject({ isComplete: true, winners: [seat], outcome });

    const { host, records } = restoreSecond(def, first);
    expect(host.durableState().status?.outcome).toEqual(outcome);
    expect(records.at(-1)!.meta).toMatchObject({ cause: 'restore', isComplete: true, winners: [seat], outcome });
  });

  it('omits outcome from GameStatus and PublishMeta when a finished game reports none (#2021)', async () => {
    const { host, records } = await restoredFromFinished([2]);
    expect(host.durableState().status?.outcome).toBeUndefined();
    expect('outcome' in host.durableState().status!).toBe(false);
    expect(records.at(-1)!.meta.outcome).toBeUndefined();
    expect('outcome' in records.at(-1)!.meta).toBe(false);
  });
});
