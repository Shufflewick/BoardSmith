import { describe, it, expect, vi, afterEach } from 'vitest';
import { Game, Player, Action, actionStep, loop, type GameOptions } from '../engine/index.js';
import type { BotStrategy } from '../bot/types.js';
import type { GameStateSnapshot } from '../runtime/index.js';
import { executeOp, type GameDefinitionLike, type ExecutableOp, type Op, type OpResult } from './stateless-ops.js';
import { SnapshotSessionHost, type SeatOp, type SnapshotSessionAdapters } from './snapshot-session-host.js';
import { BotGame, botGameDef, botGameOptions } from './testing/fixtures/bot-game-fixture.js';
import { boundaryKeyOfHost } from './testing/boundary-stamp.js';
import { stubExecuteOp, succeeded } from './op-result.test-helper.js';

class SimpleGame extends Game<SimpleGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerAction(
      Action.create('pass').execute(() => ({ success: true })),
    );
    this.setFlow({
      root: loop({
        maxIterations: 1000,
        do: actionStep({
          actions: ['pass'],
          player: (ctx) => ctx.game.getPlayer(1)!,
          turnScope: 'restart',
        }),
      }),
    });
  }
}

const simpleGameDef: GameDefinitionLike = {
  gameClass: SimpleGame,
  gameType: 'simple',
  minPlayers: 1,
  maxPlayers: 4,
};

const gameOptions = { playerCount: 2, seed: 'host-test' };

class TwoStepGame extends Game<TwoStepGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerAction(
      Action.create('pick')
        .chooseFrom('color', { choices: ['red', 'blue', 'green'] })
        .chooseFrom('size', { choices: ['S', 'M', 'L'] })
        .execute(() => ({ success: true })),
    );
    this.setFlow({
      root: loop({
        maxIterations: 1000,
        do: actionStep({
          actions: ['pick'],
          player: (ctx) => ctx.game.getPlayer(1)!,
          turnScope: 'restart',
        }),
      }),
    });
  }
}

const twoStepGameDef: GameDefinitionLike = {
  gameClass: TwoStepGame,
  gameType: 'twostep',
  minPlayers: 1,
  maxPlayers: 2,
};

const twoStepGameOptions = { playerCount: 2, seed: 'step-seed' };


function makeAdapters(
  def: GameDefinitionLike,
  opts: { playerCount: number; seed?: string },
  extra: Partial<SnapshotSessionAdapters> = {},
): { adapters: SnapshotSessionAdapters; broadcastLog: unknown[][] } {
  const broadcastLog: unknown[][] = [];
  const adapters: SnapshotSessionAdapters = {
    playerCount: opts.playerCount,
    executeOp: (snap, pend, op) => executeOp(def, opts, snap, pend, op),
    push: () => {}, record: ({ players: views }, meta) => broadcastLog.push([views, meta]),
    ...extra,
  };
  return { adapters, broadcastLog };
}

describe('SnapshotSessionHost', () => {

  describe('dispose() — dead session never broadcasts (F-12)', () => {
    it('broadcastCurrent() no-ops after dispose()', async () => {
      const { adapters, broadcastLog } = makeAdapters(simpleGameDef, gameOptions);
      const host = new SnapshotSessionHost(adapters);
      await host.start();
      broadcastLog.length = 0;

      host.dispose();
      host.broadcastCurrent();

      expect(broadcastLog.length).toBe(0);
    });

    it('a state-mutating op does not broadcast after dispose()', async () => {
      const { adapters, broadcastLog } = makeAdapters(simpleGameDef, gameOptions);
      const host = new SnapshotSessionHost(adapters);
      await host.start();

      host.dispose();
      broadcastLog.length = 0;
      await host.handleOp(1, { type: 'action', actionName: 'pass', player: 1, args: {}, boundaryKey: boundaryKeyOfHost(host) });

      expect(broadcastLog.length).toBe(0);
    });
  });

  describe('broadcast-before-response ordering', () => {
    it('broadcasts the new state BEFORE the handleOp promise resolves for a state-mutating op', async () => {
      const { adapters } = makeAdapters(simpleGameDef, gameOptions);
      const eventLog: string[] = [];

      adapters.record = ({ players: views }, meta) => {
        eventLog.push('broadcast');
      };

      const host = new SnapshotSessionHost(adapters);
      await host.start();

      const snapshotBefore = host.snapshot;
      eventLog.length = 0;

      const resultPromise = host.handleOp(1, { type: 'action', actionName: 'pass', player: 1, args: {}, boundaryKey: boundaryKeyOfHost(host) });
      const result = succeeded(await resultPromise);
      eventLog.push('response');

      const broadcastIdx = eventLog.lastIndexOf('broadcast');
      const responseIdx = eventLog.indexOf('response');
      expect(broadcastIdx).toBeGreaterThanOrEqual(0);
      expect(broadcastIdx).toBeLessThan(responseIdx);

      expect(JSON.stringify(host.snapshot)).not.toBe(JSON.stringify(snapshotBefore));
      expect(result.success).toBe(true);
    });
  });

  describe('resolveChoices is read-only', () => {
    it('does NOT broadcast and does NOT change host.snapshot', async () => {
      const { adapters, broadcastLog } = makeAdapters(twoStepGameDef, twoStepGameOptions);
      const host = new SnapshotSessionHost(adapters);
      await host.start();

      broadcastLog.length = 0;
      const snapshotBefore = host.snapshot;

      const result = succeeded(await host.handleOp(1, {
        type: 'resolveChoices',
        actionName: 'pick',
        player: 1,
        selectionName: 'color',
        args: {},
      }));

      expect(result.success).toBe(true);
      expect(broadcastLog).toHaveLength(0);
      expect(JSON.stringify(host.snapshot)).toBe(JSON.stringify(snapshotBefore));
      expect(Array.isArray(result.choices)).toBe(true);
      expect((result.choices as unknown[]).length).toBeGreaterThan(0);
    });
  });

  describe('pendingState threading', () => {
    it('threads pendingState across two selectionStep calls and completes the action', async () => {
      const { adapters, broadcastLog } = makeAdapters(twoStepGameDef, twoStepGameOptions);
      const host = new SnapshotSessionHost(adapters);
      await host.start();

      const snapshotAfterStart = host.snapshot;
      broadcastLog.length = 0;

      const step1 = succeeded(await host.handleOp(1, {
        type: 'selectionStep',
        player: 1,
        selectionName: 'color',
        value: 'red',
        actionName: 'pick',
        boundaryKey: boundaryKeyOfHost(host),
      }));

      expect(step1.success).toBe(true);
      expect(step1.actionComplete).toBe(false);
      expect(step1.pendingState).not.toBeNull();

      const snapshotAfterStep1 = host.snapshot;

      const step2 = succeeded(await host.handleOp(1, {
        type: 'selectionStep',
        player: 1,
        selectionName: 'size',
        value: 'M',
        actionName: 'pick',
        initialArgs: { color: 'red' },
        boundaryKey: boundaryKeyOfHost(host),
      }));

      expect(step2.success).toBe(true);
      expect(step2.actionComplete).toBe(true);
      expect(step2.pendingState).toBeNull();

      expect(JSON.stringify(host.snapshot)).not.toBe(JSON.stringify(snapshotAfterStep1));

      expect(broadcastLog.length).toBe(2);
    });

    it('threads step-1 pendingState into the step-2 executeOp call (same seat)', async () => {
      const calls: Array<{ pendingState: Record<string, unknown> | null }> = [];
      const { adapters } = makeAdapters(twoStepGameDef, twoStepGameOptions);
      adapters.executeOp = (snap, pend, op) => {
        calls.push({ pendingState: pend });
        return executeOp(twoStepGameDef, twoStepGameOptions, snap, pend, op);
      };

      const host = new SnapshotSessionHost(adapters);
      await host.start();

      await host.handleOp(1, {
        type: 'selectionStep',
        player: 1,
        selectionName: 'color',
        value: 'red',
        actionName: 'pick',
        boundaryKey: boundaryKeyOfHost(host),
      });

      const callsBeforeStep2 = calls.length;
      await host.handleOp(1, {
        type: 'selectionStep',
        player: 1,
        selectionName: 'size',
        value: 'M',
        actionName: 'pick',
        initialArgs: { color: 'red' },
        boundaryKey: boundaryKeyOfHost(host),
      });

      const step2Call = calls[callsBeforeStep2];
      expect(step2Call).toBeDefined();
      expect(step2Call.pendingState).not.toBeNull();
    });
  });

  describe('bot pump', () => {
    it('a REJECTED bot move stops that seat LOUDLY — never a silent break that strands every seat', async () => {
      const baseResult = {
        success: true,
        snapshot: { stubbed: true, flowState: {}, winners: [], actionHistory: [] },
        playerViews: [null, null],
      };

      let botCallCount = 0;
      const adapters: SnapshotSessionAdapters = {
        playerCount: 2,
        executeOp: stubExecuteOp(async (_snap, _pend, op) => {
          if (op.type === 'start') return { ...baseResult, snapshot: { turn: 0, flowState: {}, winners: [], actionHistory: [] } };
          if (op.type === 'botSuggest') return { success: true, botPlayer: 2, suggestedAction: 'name', suggestedArgs: {} };
          if (op.type === 'action') {
            botCallCount++;
            return { success: false, error: 'Missing required selection: namedType', category: 'bundle' };
          }
          return { ...baseResult };
        }),
        record: () => {}, push: () => {},
      };

      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const host = new SnapshotSessionHost(adapters);
      host.setBotSeats([{ seat: 2 }]);
      // start() pumps the bot itself, so the spy must be in place first
      await host.start();
      await host.runBotTurns();
      // Capture before restoring: mockRestore() also clears the call history
      const calls = errorSpy.mock.calls.map((c) => String(c[0]));
      errorSpy.mockRestore();

      expect(botCallCount).toBe(1);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain('Missing required selection: namedType');
      expect(calls[0]).toMatch(/seat 2: /);
      expect(calls[0]).toMatch(/will not try again until the game changes/);
    });

    it.each(['undo', 'debugRewind', 'restoreEarlier'] as const)(
      'pumps the bot after a %s, so a restore landing on a bot seat does not stall the table',
      async (opType) => {
        // A restore can land on a bot seat's turn, and no other op will wake the pump
        const baseResult = {
          success: true,
          snapshot: { stubbed: true, flowState: {}, winners: [], actionHistory: [] },
          playerViews: [],
        };

        let botCallCount = 0;
        const adapters: SnapshotSessionAdapters = {
          playerCount: 2,
          executeOp: stubExecuteOp(async (_snap, _pend, op) => {
            if (op.type === 'botSuggest') {
              botCallCount++;
              return { success: true };
            }
            return { ...baseResult };
          }),
          record: () => {}, push: () => {},
          debug: true,
        };

        const host = new SnapshotSessionHost(adapters);
        host.setBotSeats([{ seat: 2 }]);
        await host.start();
        botCallCount = 0; // start() pumps once on its own; measure only the restore

        if (opType === 'restoreEarlier') await host.restoreEarlier({} as GameStateSnapshot);
        else if (opType === 'undo') await host.handleOp(1, { type: 'undo', player: 1 });
        else await host.handleOp(1, { type: 'debugRewind', actionIndex: 0 });
        await host.settled();

        expect(botCallCount).toBeGreaterThan(0);
      },
    );

    it('runBotTurns makes each move a search finds, then stops when a search finds none', async () => {
      const baseSnapshot = { stubbed: true, flowState: {}, winners: [], actionHistory: [] };
      const baseResult = {
        success: true,
        snapshot: baseSnapshot,
        playerViews: [null, null],
      };

      let botCallCount = 0;
      const broadcastLog: unknown[][] = [];

      const adapters: SnapshotSessionAdapters = {
        playerCount: 2,
        executeOp: stubExecuteOp(async (_snap, _pend, op) => {
          if (op.type === 'start') {
            return { ...baseResult, snapshot: { turn: 0, flowState: {}, winners: [], actionHistory: [] } };
          }
          if (op.type === 'botSuggest') {
            botCallCount++;
            if (botCallCount === 1) return { success: true, botPlayer: 2, suggestedAction: 'go', suggestedArgs: {} };
            return { success: true };
          }
          if (op.type === 'action' && op.player === 2) {
            return { ...baseResult, snapshot: { turn: 1, flowState: {}, winners: [], actionHistory: [] } };
          }
          return { ...baseResult };
        }),
        push: () => {}, record: ({ players: views }, meta) => broadcastLog.push([views, meta]),
      };

      const host = new SnapshotSessionHost(adapters);
      host.setBotSeats([{ seat: 2 }]);
      await host.start();

      broadcastLog.length = 0;
      await host.runBotTurns();

      expect(botCallCount).toBe(2);

      expect(broadcastLog).toHaveLength(1);

      expect((host.snapshot as unknown as { turn: number }).turn).toBe(1);
    });

    it('a runBotTurns call during a run joins it (no overlapping pump execution)', async () => {
      let concurrentBotTurns = 0;
      let maxConcurrentBotTurns = 0;
      let resolveFirstBotCall!: (v: unknown) => void;
      const firstBotCallPromise = new Promise<unknown>((res) => {
        resolveFirstBotCall = res;
      });

      const baseResult = {
        success: true,
        snapshot: { flowState: {}, winners: [], actionHistory: [] },
        playerViews: [],
      };

      let botCall = 0;
      const adapters: SnapshotSessionAdapters = {
        playerCount: 2,
        executeOp: stubExecuteOp(async (_snap, _pend, op) => {
          if (op.type === 'start') return { ...baseResult };
          if (op.type === 'botSuggest') {
            concurrentBotTurns++;
            maxConcurrentBotTurns = Math.max(maxConcurrentBotTurns, concurrentBotTurns);
            try {
              botCall++;
              if (botCall === 1) return await firstBotCallPromise;
              return { success: true };
            } finally {
              concurrentBotTurns--;
            }
          }
          return { ...baseResult };
        }),
        record: () => {}, push: () => {},
      };

      const host = new SnapshotSessionHost(adapters);
      host.setBotSeats([{ seat: 1 }]);
      await host.start();

      const pump1 = host.runBotTurns();
      const pump2 = host.runBotTurns();
      resolveFirstBotCall({ success: true });
      await Promise.all([pump1, pump2]);

      expect(maxConcurrentBotTurns).toBe(1);
    });

    function allBotTable(movesToEnd: number, extra: Partial<SnapshotSessionAdapters> = {}) {
      const counts = { botMoves: 0 };
      const snapshotAt = (complete: boolean) => ({ flowState: { complete }, winners: [], actionHistory: [] });
      const adapters: SnapshotSessionAdapters = {
        playerCount: 2,
        executeOp: stubExecuteOp(async (_snap, _pend, op) => {
          if (op.type === 'botSuggest') return { success: true, botPlayer: 2, suggestedAction: 'go', suggestedArgs: {} };
          if (op.type === 'action' && op.player === 2) counts.botMoves++;
          return { success: true, snapshot: snapshotAt(counts.botMoves >= movesToEnd), playerViews: [] };
        }),
        record: () => {}, push: () => {},
        ...extra,
      };
      return { adapters, counts };
    }

    it('lets an all-bot game that needs more than 500 bot moves finish (#815)', async () => {
      const { adapters, counts } = allBotTable(1_200);
      const host = new SnapshotSessionHost(adapters);
      host.setBotSeats([{ seat: 2 }]);
      await host.start();

      await host.runBotTurns();

      expect(counts.botMoves).toBe(1_200);
      expect(host.isComplete).toBe(true);
    });

    it('stops a bot run that never ends at 20000 moves, reports it once, and lets timers run meanwhile (#815)', async () => {
      const reported: unknown[] = [];
      const { adapters, counts } = allBotTable(Infinity, { onBackgroundError: (error) => reported.push(error) });
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const host = new SnapshotSessionHost(adapters);
      host.setBotSeats([{ seat: 2 }]);
      await host.start();

      let movesWhenTimerRan: number | null = null;
      setTimeout(() => { movesWhenTimerRan = counts.botMoves; }, 0);
      await host.handleOp(1, { type: 'action', actionName: 'pass', player: 1, args: {}, boundaryKey: boundaryKeyOfHost(host) });
      await host.settled();

      expect(counts.botMoves).toBe(20_000);
      expect(reported).toHaveLength(1);
      expect(String(reported[0])).toMatch(/20000 moves in a row without the game ending/);
      expect(movesWhenTimerRan).not.toBeNull();
      expect(movesWhenTimerRan!).toBeLessThan(20_000);
      errSpy.mockRestore();
    });

    it('hands a never-ending bot run to the caller of runBotTurns, not onBackgroundError (#815)', async () => {
      const reported: unknown[] = [];
      const { adapters } = allBotTable(Infinity, { onBackgroundError: (error) => reported.push(error) });
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const host = new SnapshotSessionHost(adapters);
      host.setBotSeats([{ seat: 2 }]);
      await host.start();

      await expect(host.runBotTurns()).rejects.toThrow(/20000 moves in a row/);
      expect(reported).toHaveLength(0);
      errSpy.mockRestore();
    });
  });

  describe('action supersedes in-progress selection', () => {
    async function midSelectionInNextRound(host: SnapshotSessionHost): Promise<string> {
      const oldKey = boundaryKeyOfHost(host);
      const done = await host.handleOp(1, { type: 'action', actionName: 'pick', player: 1, args: { color: 'red', size: 'S' }, boundaryKey: oldKey });
      expect(done.success).toBe(true);
      expect(boundaryKeyOfHost(host)).not.toBe(oldKey);
      const step = succeeded(await host.handleOp(1, {
        type: 'selectionStep', player: 1, selectionName: 'color', value: 'blue', actionName: 'pick',
        boundaryKey: boundaryKeyOfHost(host),
      }));
      expect(step.success).toBe(true);
      expect(step.actionComplete).toBe(false);
      return oldKey;
    }

    it('a refused close, stale or player-sent, leaves the seat\'s picks in the new round intact, live and saved', async () => {
      const closes: Array<(oldKey: string) => SeatOp> = [
        (oldKey) => ({ type: 'expireSeat', player: 1, idleAction: 'pick', args: {}, boundaryKey: oldKey }),
        (oldKey) => ({ type: 'action', actionName: 'pick', player: 1, args: { color: 'green', size: 'L' }, boundaryKey: oldKey }),
        () => ({ type: 'action', actionName: 'pick', player: 1, args: { color: 'purple', size: 'L' }, boundaryKey: '' }),
      ];
      for (const close of closes) {
        const persisted: Array<{ pendingStates: Record<string, unknown> }> = [];
        const { adapters } = makeAdapters(twoStepGameDef, twoStepGameOptions);
        adapters.persist = (state) => { persisted.push(state as { pendingStates: Record<string, unknown> }); };
        const host = new SnapshotSessionHost(adapters);
        await host.start();
        const oldKey = await midSelectionInNextRound(host);
        const pickedBefore = host.durableState().pendingStates['1'];
        expect(pickedBefore).toBeTruthy();
        const savesBefore = persisted.length;

        let op = close(oldKey);
        if (op.type === 'action' && op.boundaryKey === '') op = { ...op, boundaryKey: boundaryKeyOfHost(host) };
        const refused = await host.handleOp(1, op);
        expect(refused.success).toBe(false);

        expect(persisted.length).toBe(savesBefore);
        expect(host.durableState().pendingStates['1']).toEqual(pickedBefore);
        const finish = succeeded(await host.handleOp(1, {
          type: 'selectionStep', player: 1, selectionName: 'size', value: 'M', actionName: 'pick',
          boundaryKey: boundaryKeyOfHost(host),
        }));
        expect(finish.success).toBe(true);
        expect(finish.actionComplete).toBe(true);
      }
    });

    it('a successful player action clears the seat\'s in-progress picks and runs without them', async () => {
      const calls: Array<{ type: string; pendingState: Record<string, unknown> | null }> = [];
      const base = {
        success: true, snapshot: { flowState: {}, winners: [], actionHistory: [] }, pendingState: null, flowState: {}, playerViews: [], isComplete: false, winners: [],
      };
      const adapters: SnapshotSessionAdapters = {
        playerCount: 2,
        executeOp: stubExecuteOp(async (_snap, pend, op) => {
          calls.push({ type: op.type, pendingState: pend });
          if (op.type === 'selectionStep') return { ...base, actionComplete: false, pendingState: { step: 'mid' } };
          return { ...base };
        }),
        record: () => {}, push: () => {},
      };
      const host = new SnapshotSessionHost(adapters);
      await host.start();
      await host.handleOp(1, {
        type: 'selectionStep', player: 1, selectionName: 'color', value: 'red', actionName: 'pick',
        boundaryKey: boundaryKeyOfHost(host),
      });
      const acted = await host.handleOp(1, {
        type: 'action', actionName: 'pass', player: 1, args: {}, boundaryKey: boundaryKeyOfHost(host),
      });
      expect(acted.success).toBe(true);
      expect(calls.at(-1)).toEqual({ type: 'action', pendingState: null });
      expect(host.durableState().pendingStates['1']).toBeUndefined();
    });

    it('a deadline seat close drops the seat\'s in-progress selection too, and drives the bot pump after it', async () => {
      const calls: Array<{ type: string; pendingState: Record<string, unknown> | null }> = [];
      const base = {
        success: true,
        snapshot: { flowState: {}, winners: [], actionHistory: [] },
        playerViews: [],
      };
      const adapters: SnapshotSessionAdapters = {
        playerCount: 2,
        executeOp: stubExecuteOp(async (_snap, pend, op) => {
          calls.push({ type: op.type, pendingState: pend });
          if (op.type === 'selectionStep') return { ...base, actionComplete: false, pendingState: { step: 'mid' } };
          if (op.type === 'botSuggest') return { success: true };
          return { ...base };
        }),
        record: () => {}, push: () => {},
      };
      const host = new SnapshotSessionHost(adapters);
      host.setBotSeats([{ seat: 2 }]);
      await host.start();
      const startCalls = calls.length;

      await host.handleOp(1, {
        type: 'selectionStep', player: 1, selectionName: 'where', value: 'north', actionName: 'loot',
        boundaryKey: boundaryKeyOfHost(host),
      });
      const closed = await host.handleOp(1, {
        type: 'expireSeat', player: 1, idleAction: 'rest', args: {}, boundaryKey: boundaryKeyOfHost(host),
      });
      expect(closed.success).toBe(true);
      await host.settled();

      const closeCall = calls[startCalls + 1];
      expect(closeCall).toEqual({ type: 'expireSeat', pendingState: null });
      expect(calls.slice(startCalls + 2).map((c) => c.type)).toContain('botSuggest');
      await host.handleOp(1, {
        type: 'selectionStep', player: 1, selectionName: 'where', value: 'south', actionName: 'loot',
        boundaryKey: boundaryKeyOfHost(host),
      });
      expect(calls.at(-1)).toEqual({ type: 'selectionStep', pendingState: null });
    });
  });

  describe('persist hook', () => {
    it('calls persist after each state-mutating op with snapshot and pendingStates', async () => {
      const persisted: unknown[] = [];
      const { adapters } = makeAdapters(simpleGameDef, gameOptions);
      adapters.persist = (state) => { persisted.push(state); };

      const host = new SnapshotSessionHost(adapters);
      await host.start();

      persisted.length = 0;
      await host.handleOp(1, { type: 'action', actionName: 'pass', player: 1, args: {}, boundaryKey: boundaryKeyOfHost(host) });

      expect(persisted).toHaveLength(1);
      const saved = persisted[0] as { snapshot: unknown; pendingStates: Record<number, unknown> };
      expect(saved.snapshot).toBeTruthy();
      expect(typeof saved.pendingStates).toBe('object');
    });
  });

  describe('transient teaching state foundation', () => {

    it('injects state.hasBotPlayers === true into every broadcast view when botSeats is set', async () => {
      const { adapters, broadcastLog } = makeAdapters(simpleGameDef, gameOptions, {
      });
      const host = new SnapshotSessionHost(adapters);
      host.setBotSeats([{ seat: 2 }]);
      await host.start();
      broadcastLog.length = 0;

      await host.handleOp(1, { type: 'action', actionName: 'pass', player: 1, args: {}, boundaryKey: boundaryKeyOfHost(host) });

      expect(broadcastLog.length).toBeGreaterThanOrEqual(1);

      const [views] = broadcastLog[0] as [Array<{ flowState: unknown; state: Record<string, unknown> }>, unknown];
      for (const view of views) {
        expect(view.state.hasBotPlayers).toBe(true);
      }
    });

    it('says nothing of bots (no hasBotPlayers) when no seat is a bot', async () => {
      const { adapters, broadcastLog } = makeAdapters(simpleGameDef, gameOptions);
      const host = new SnapshotSessionHost(adapters);
      await host.start();
      broadcastLog.length = 0;

      await host.handleOp(1, { type: 'action', actionName: 'pass', player: 1, args: {}, boundaryKey: boundaryKeyOfHost(host) });

      expect(broadcastLog.length).toBeGreaterThanOrEqual(1);

      const [views] = broadcastLog[0] as [Array<{ flowState: unknown; state: Record<string, unknown> }>, unknown];
      for (const view of views) {
        expect(view.state.hasBotPlayers).toBeUndefined();
      }
    });

    it('applies narration and isDemoRunning to all seats (game-wide signals)', async () => {
      const { adapters, broadcastLog } = makeAdapters(simpleGameDef, gameOptions);
      const host = new SnapshotSessionHost(adapters);
      await host.start();
      broadcastLog.length = 0;

      host.narrationText = 'Player 1: pass';
      host.demoRunning = true;

      host.broadcastCurrent();

      expect(broadcastLog).toHaveLength(1);
      const [views] = broadcastLog[0] as [Array<{ flowState: unknown; state: Record<string, unknown> }>, unknown];

      for (const view of views) {
        const s = view.state as { narration?: { text: string }; isDemoRunning?: boolean };
        expect(s.narration?.text).toBe('Player 1: pass');
        expect(s.isDemoRunning).toBe(true);
      }
    });

  });

  describe('hint + heatmapToggle handleOp integration', () => {

    type SeatState = {
      hint?: { annotation: { text: string; target?: unknown } };
      heatmap?: { visible: boolean; entries: unknown[] };
      isDemoRunning?: boolean;
      demoControls?: { paused: boolean; delay: number; canStepBack: boolean };
    };

    function lastBroadcastState(broadcastLog: unknown[][], seat: number): SeatState {
      const last = broadcastLog[broadcastLog.length - 1];
      if (!last) throw new Error('no broadcast');
      const [views] = last as [Array<{ state: SeatState }>, unknown];
      return views[seat - 1].state;
    }

    it('hint op stores hintAnnotation and re-broadcasts with state.hint on the seat', async () => {
      const { adapters, broadcastLog } = makeAdapters(botGameDef, botGameOptions, {
      });
      const host = new SnapshotSessionHost(adapters);
      host.setBotSeats([{ seat: 2 }]);
      await host.start();
      broadcastLog.length = 0;

      const res = await host.handleOp(1, { type: 'hint', seat: 1 });

      expect(res.success).toBe(true);
      expect(broadcastLog.length).toBe(1);
      const s1 = lastBroadcastState(broadcastLog, 1);
      expect(s1.hint).toBeDefined();
      expect(s1.hint!.annotation.text).toBe('Suggested move');
      const s2 = lastBroadcastState(broadcastLog, 2);
      expect(s2.hint).toBeUndefined();
    });

    it('heatmapToggle visible=true broadcasts heatmap.visible===true with entries', async () => {
      const { adapters, broadcastLog } = makeAdapters(botGameDef, botGameOptions, {
      });
      const host = new SnapshotSessionHost(adapters);
      host.setBotSeats([{ seat: 2 }]);
      await host.start();
      broadcastLog.length = 0;

      const res = await host.handleOp(1, { type: 'heatmapToggle', seat: 1, visible: true });

      expect(res.success).toBe(true);
      expect(broadcastLog.length).toBe(1);
      const s1 = lastBroadcastState(broadcastLog, 1);
      expect(s1.heatmap?.visible).toBe(true);
      expect(Array.isArray(s1.heatmap?.entries)).toBe(true);
      expect((s1.heatmap?.entries ?? []).length).toBeGreaterThan(0);
    });

    it('heatmapToggle visible=false broadcasts heatmap.visible===false with empty entries', async () => {
      const { adapters, broadcastLog } = makeAdapters(botGameDef, botGameOptions, {
      });
      const host = new SnapshotSessionHost(adapters);
      host.setBotSeats([{ seat: 2 }]);
      await host.start();
      broadcastLog.length = 0;

      const res = await host.handleOp(1, { type: 'heatmapToggle', seat: 1, visible: false });

      expect(res.success).toBe(true);
      expect(broadcastLog.length).toBe(1);
      const s1 = lastBroadcastState(broadcastLog, 1);
      expect(s1.heatmap?.visible).toBe(false);
      expect(s1.heatmap?.entries).toHaveLength(0);
    });

    it('clears seat hint from transient state after a successful action by that seat', async () => {
      const { adapters, broadcastLog } = makeAdapters(botGameDef, botGameOptions, {
      });
      const host = new SnapshotSessionHost(adapters);
      host.setBotSeats([{ seat: 2 }]);
      await host.start();

      await host.handleOp(1, { type: 'hint', seat: 1 });
      broadcastLog.length = 0;

      await host.handleOp(1, { type: 'action', actionName: 'move', player: 1, args: { direction: 'left' }, boundaryKey: boundaryKeyOfHost(host) });

      const s1 = lastBroadcastState(broadcastLog, 1);
      expect(s1.hint).toBeUndefined();
    });

    it('recomputes a visible heatmap after the owner acts (stays fresh, not frozen)', async () => {
      const { adapters, broadcastLog } = makeAdapters(botGameDef, botGameOptions, {
      });
      const realExec = adapters.executeOp;
      let heatmapComputes = 0;
      adapters.executeOp = (snap, pend, op) => {
        const asked: ExecutableOp = op;
        if (asked.type === 'heatmapToggle' && asked.visible) heatmapComputes++;
        return realExec(snap, pend, op);
      };
      const host = new SnapshotSessionHost(adapters);
      host.setBotSeats([{ seat: 2 }]);
      await host.start();

      await host.handleOp(1, { type: 'heatmapToggle', seat: 1, visible: true });
      expect(heatmapComputes).toBe(1);
      broadcastLog.length = 0;

      await host.handleOp(1, { type: 'action', actionName: 'move', player: 1, args: { direction: 'left' }, boundaryKey: boundaryKeyOfHost(host) });
      await host.settled();

      expect(heatmapComputes).toBe(2);
      const s1 = lastBroadcastState(broadcastLog, 1);
      expect(s1.heatmap?.visible).toBe(true);
      expect((s1.heatmap?.entries ?? []).length).toBeGreaterThan(0);
    });

    it('clears all transient state (hint + heatmap) on undo', async () => {
      const { adapters, broadcastLog } = makeAdapters(botGameDef, botGameOptions, {
      });
      const host = new SnapshotSessionHost(adapters);
      host.setBotSeats([{ seat: 2 }]);
      await host.start();

      await host.handleOp(1, { type: 'action', actionName: 'move', player: 1, args: { direction: 'left' }, boundaryKey: boundaryKeyOfHost(host) });

      await host.handleOp(1, { type: 'hint', seat: 1 });
      expect(host.transientTeachingState.size).toBeGreaterThan(0);

      broadcastLog.length = 0;

      await host.handleOp(1, { type: 'undo', player: 1 });

      expect(host.transientTeachingState.size).toBe(0);
      const s1 = lastBroadcastState(broadcastLog, 1);
      expect(s1.hint).toBeUndefined();
    });

    it('demoControl pause/speed are reflected in broadcast demoControls, and stop cleans up with no leaked timer', async () => {
      const { adapters, broadcastLog } = makeAdapters(botGameDef, botGameOptions, {
      });
      const host = new SnapshotSessionHost(adapters);
      host.setBotSeats([{ seat: 2 }]);
      await host.start();

      // A long delay parks the loop at the pace gate after the first move, so nothing auto-advances
      await host.handleOp(1, { type: 'demoStart', delay: 100_000 });

      const waitFor = async (pred: () => boolean) => {
        for (let i = 0; i < 100; i++) {
          if (pred()) return;
          await new Promise((r) => setTimeout(r, 10));
        }
        throw new Error('condition not met in time');
      };

      await waitFor(() => lastBroadcastState(broadcastLog, 1).isDemoRunning === true
        && lastBroadcastState(broadcastLog, 1).demoControls !== undefined);

      let s = lastBroadcastState(broadcastLog, 1);
      expect(s.demoControls?.paused).toBe(false);
      expect(s.demoControls?.delay).toBe(100_000);

      await host.handleOp(1, { type: 'demoControl', control: 'pause' });
      s = lastBroadcastState(broadcastLog, 1);
      expect(s.demoControls?.paused).toBe(true);

      const broadcastsBeforeResume = broadcastLog.length;
      await host.handleOp(1, { type: 'demoControl', control: 'play', delay: 10 });
      s = lastBroadcastState(broadcastLog, 1);
      expect(s.demoControls?.paused).toBe(false);
      expect(s.demoControls?.delay).toBe(10);
      await waitFor(() => broadcastLog.length > broadcastsBeforeResume + 1);

      await host.handleOp(1, { type: 'demoStop' });
      await waitFor(() => lastBroadcastState(broadcastLog, 1).isDemoRunning === undefined);
      expect(lastBroadcastState(broadcastLog, 1).demoControls).toBeUndefined();
    });

    it('refuses a demo delay that is not a whole number of milliseconds up to an hour, by name (#818)', async () => {
      const { adapters, broadcastLog } = makeAdapters(botGameDef, botGameOptions, {});
      const host = new SnapshotSessionHost(adapters);
      host.setBotSeats([{ seat: 2 }]);
      await host.start();

      for (const delay of [-1, 1.5, Number.NaN, 3_600_001, '500']) {
        const res = await host.handleOp(1, { type: 'demoStart', delay } as never);
        expect(res).toEqual({
          success: false,
          error: `The demo delay must be a whole number of milliseconds from 0 to 3600000, but it is ${typeof delay === 'number' ? delay : JSON.stringify(delay)}.`,
          category: 'protocol',
        });
      }
      await host.handleOp(1, { type: 'demoStart', delay: 3_600_000 });
      const waitFor = async (pred: () => boolean) => {
        for (let i = 0; i < 100; i++) {
          if (pred()) return;
          await new Promise((r) => setTimeout(r, 10));
        }
        throw new Error('condition not met in time');
      };
      await waitFor(() => lastBroadcastState(broadcastLog, 1).demoControls !== undefined);
      expect(lastBroadcastState(broadcastLog, 1).demoControls?.delay).toBe(3_600_000);

      const res = await host.handleOp(1, { type: 'demoControl', control: 'play', delay: -5 });
      expect(res.success).toBe(false);
      expect(res.error).toContain('-5');
      expect(lastBroadcastState(broadcastLog, 1).demoControls?.delay).toBe(3_600_000);
      await host.handleOp(1, { type: 'demoStop' });
    });

    it('per-seat hint and heatmap coexist — storing heatmap does not overwrite hint', async () => {
      const { adapters, broadcastLog } = makeAdapters(botGameDef, botGameOptions, {
      });
      const host = new SnapshotSessionHost(adapters);
      host.setBotSeats([{ seat: 2 }]);
      await host.start();
      broadcastLog.length = 0;

      await host.handleOp(1, { type: 'hint', seat: 1 });
      await host.handleOp(1, { type: 'heatmapToggle', seat: 1, visible: true });

      const s1 = lastBroadcastState(broadcastLog, 1);
      expect(s1.hint).toBeDefined();
      expect(s1.heatmap?.visible).toBe(true);
    });

    it('rejects hint with an actionable error while demoRunning is true', async () => {
      const { adapters } = makeAdapters(botGameDef, botGameOptions, {
      });
      const host = new SnapshotSessionHost(adapters);
      host.setBotSeats([{ seat: 2 }]);
      await host.start();

      host.demoRunning = true;

      const res = await host.handleOp(1, { type: 'hint', seat: 1 });

      expect(res.success).toBe(false);
      expect(res.error).toMatch(/demo is running/i);

      host.demoRunning = false;
    });

  });

  // botSuggest is stubbed because MCTS's own setImmediate scheduling conflicts with fake timers

  describe('demo loop (demoStart / demoStop / runDemoLoop)', () => {

    afterEach(() => vi.useRealTimers());

    function makeDemoAdapters(
      opts: { playerCount: number; seed?: string },
      extra: { maxSuggestions?: number } = {},
    ): { adapters: SnapshotSessionAdapters; broadcastLog: unknown[][] } {
      const broadcastLog: unknown[][] = [];
      let suggestCount = 0;

      const adapters: SnapshotSessionAdapters = {
        playerCount: opts.playerCount,
        executeOp: stubExecuteOp(async (snap, pend, op) => {
          if (op.type === 'botSuggest') {
            suggestCount++;
            if (extra.maxSuggestions !== undefined && suggestCount > extra.maxSuggestions) {
              return {
                success: false,
                error: 'No actable seat (simulated game-over)',
                category: 'protocol' as const,
              };
            }
            return {
              success: true,
              botPlayer: 1,
              suggestedAction: 'move',
              suggestedArgs: { direction: 'left' } as Record<string, unknown>,
            };
          }
          return executeOp(botGameDef, opts, snap, pend, op);
        }),
        push: () => {}, record: ({ players: views }, meta) => broadcastLog.push([views, meta]),
      };
      return { adapters, broadcastLog };
    }

    type DemoState = {
      isDemoRunning?: boolean;
      narration?: { text: string };
    };

    function broadcastState(broadcastLog: unknown[][], idx: number, seat: number): DemoState {
      const entry = broadcastLog[idx];
      if (!entry) throw new Error(`No broadcast at index ${idx}`);
      const [views] = entry as [Array<{ state: DemoState }>, unknown];
      return views[seat - 1].state;
    }

    it('broadcasts narration BEFORE the move state change (narrated args === executed args)', async () => {
      vi.useFakeTimers();

      const { adapters, broadcastLog } = makeDemoAdapters(botGameOptions);
      const host = new SnapshotSessionHost(adapters);
      host.setBotSeats([{ seat: 1 }]);
      await host.start();
      broadcastLog.length = 0;

      await host.handleOp(1, { type: 'demoStart', delay: 0 });

      await vi.runAllTimersAsync();

      await host.handleOp(1, { type: 'demoStop' });
      await vi.runAllTimersAsync();

      expect(broadcastLog.length).toBeGreaterThanOrEqual(3);

      const b0 = broadcastState(broadcastLog, 0, 1);
      expect(b0.isDemoRunning).toBe(true);
      expect(b0.narration).toBeUndefined();

      const b1 = broadcastState(broadcastLog, 1, 1);
      expect(b1.isDemoRunning).toBe(true);
      expect(b1.narration?.text).toBeDefined();
      // 'direction' is not a destination-like key, so the narration omits it
      expect(b1.narration!.text).toBe('Player 1: move');

      const b2 = broadcastState(broadcastLog, 2, 1);
      expect(b2.narration).toBeUndefined();

      const bLast = broadcastState(broadcastLog, broadcastLog.length - 1, 1);
      expect(bLast.isDemoRunning).toBeUndefined();

      expect(vi.getTimerCount()).toBe(0);
    });

    it('self-terminates when no more moves available (game-over), final broadcast isDemoRunning=false, timer count 0', async () => {
      vi.useFakeTimers();

      const { adapters, broadcastLog } = makeDemoAdapters(botGameOptions, { maxSuggestions: 2 });
      const host = new SnapshotSessionHost(adapters);
      host.setBotSeats([{ seat: 1 }]);
      await host.start();
      broadcastLog.length = 0;

      await host.handleOp(1, { type: 'demoStart', delay: 0 });

      await vi.runAllTimersAsync();

      expect(host.demoRunning).toBe(false);

      const bLast = broadcastState(broadcastLog, broadcastLog.length - 1, 1);
      expect(bLast.isDemoRunning).toBeUndefined();

      expect(vi.getTimerCount()).toBe(0);
    });

    it('CANCELLATION: demoStop clears timer immediately (a), demoRunning=false (b), cleanup broadcast (c) — no timer advance needed', async () => {
      vi.useFakeTimers();

      const { adapters, broadcastLog } = makeDemoAdapters(botGameOptions);
      const host = new SnapshotSessionHost(adapters);
      host.setBotSeats([{ seat: 1 }]);
      await host.start();
      broadcastLog.length = 0;

      void host.handleOp(1, { type: 'demoStart', delay: 5000 });

      // Flush microtasks so the loop reaches its 5 s pace timer
      for (let i = 0; i < 20; i++) await Promise.resolve();

      expect(vi.getTimerCount()).toBe(1);
      const broadcastsBeforeStop = broadcastLog.length;

      await host.handleOp(1, { type: 'demoStop' });

      expect(vi.getTimerCount()).toBe(0);

      // demoStop resolved the delay synchronously, so the loop's finally runs on microtasks alone
      for (let i = 0; i < 20; i++) await Promise.resolve();

      expect(host.demoRunning).toBe(false);

      expect(broadcastLog.length).toBeGreaterThan(broadcastsBeforeStop);
      const lastState = broadcastState(broadcastLog, broadcastLog.length - 1, 1);
      expect(lastState.isDemoRunning).toBeUndefined();

      expect(vi.getTimerCount()).toBe(0);
    });

    it('a second demoStart while the demo is running is a no-op (demoRunning guard)', async () => {
      vi.useFakeTimers();

      const { adapters, broadcastLog } = makeDemoAdapters(botGameOptions);
      const host = new SnapshotSessionHost(adapters);
      host.setBotSeats([{ seat: 1 }]);
      await host.start();
      broadcastLog.length = 0;

      void host.handleOp(1, { type: 'demoStart', delay: 5000 });

      for (let i = 0; i < 20; i++) await Promise.resolve();

      const broadcastsAfterFirstStart = broadcastLog.length;

      await host.handleOp(1, { type: 'demoStart', delay: 5000 });

      expect(broadcastLog.length).toBe(broadcastsAfterFirstStart);

      await host.handleOp(1, { type: 'demoStop' });
      await vi.runAllTimersAsync();

      expect(vi.getTimerCount()).toBe(0);
    });

    // Narration names only destination-like args, so hidden ids such as card element ids never reach every seat

    it('demo narration: non-DEST_ARG keys omitted ("Player N: action")', async () => {
      vi.useFakeTimers();

      const { adapters, broadcastLog } = makeDemoAdapters(botGameOptions, { maxSuggestions: 1 });
      const host = new SnapshotSessionHost(adapters);
      host.setBotSeats([{ seat: 1 }]);
      await host.start();
      broadcastLog.length = 0;

      await host.handleOp(1, { type: 'demoStart', delay: 0 });
      await vi.runAllTimersAsync();

      const narrationBroadcast = broadcastLog.find((entry) => {
        const [views] = entry as [Array<{ state: { narration?: { text: string } } }>, unknown];
        return views[0]?.state?.narration?.text != null;
      });

      expect(narrationBroadcast).toBeDefined();
      const [views] = narrationBroadcast as [Array<{ state: { narration?: { text: string } } }>, unknown];
      const text = views[0].state.narration!.text;
      expect(text).toBe('Player 1: move');
    });

    async function demoThatThrows(throwOn: 'botSuggest' | 'action') {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => unhandled.push(reason);
      process.on('unhandledRejection', onUnhandled);
      try {
        const { adapters, broadcastLog } = makeDemoAdapters(botGameOptions);
        const realExecute = adapters.executeOp;
        adapters.executeOp = (snap, pend, op) => {
          if (op.type === throwOn) return Promise.reject(new Error('The executor did not answer in time.'));
          return realExecute(snap, pend, op);
        };
        const backgroundErrors: unknown[] = [];
        adapters.onBackgroundError = (error) => backgroundErrors.push(error);
        const host = new SnapshotSessionHost(adapters);
        host.setBotSeats([{ seat: 1 }]);
        await host.start();
        broadcastLog.length = 0;

        succeeded(await host.handleOp(1, { type: 'demoStart', delay: 0 }));
        await vi.waitFor(() => expect(host.demoRunning).toBe(false));
        // Node reports an unhandled rejection after the microtasks of the turn it happened in
        for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));

        expect(unhandled).toEqual([]);
        expect(backgroundErrors.map((e) => (e as Error).message)).toEqual(['The executor did not answer in time.']);
        expect(String(errors.mock.calls.at(-1)?.[0])).toMatch(/the demo failed: The executor did not answer in time\..* The demo has stopped/);
        expect(broadcastState(broadcastLog, broadcastLog.length - 1, 1).isDemoRunning).toBeUndefined();
      } finally {
        process.off('unhandledRejection', onUnhandled);
        errors.mockRestore();
      }
    }

    it('a botSuggest that rejects stops the demo, tells clients, and goes to onBackgroundError once (#809)', async () => {
      await demoThatThrows('botSuggest');
    });

    it("a demo move whose executor call rejects stops the demo, tells clients, and goes to onBackgroundError once (#809)", async () => {
      await demoThatThrows('action');
    });

    it.each(['record', 'push'] as const)(
      "a %s that throws on the demo's first broadcast stops the demo, and the next demoStart starts one (#809)",
      async (adapter) => {
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
          const { adapters, broadcastLog } = makeDemoAdapters(botGameOptions, { maxSuggestions: 1 });
          let failNext = false;
          const real = adapters[adapter] as (...args: unknown[]) => void;
          adapters[adapter] = ((...args: unknown[]) => {
            if (failNext) {
              failNext = false;
              throw new Error('The broadcast adapter is down.');
            }
            real(...args);
          }) as never;
          const backgroundErrors: unknown[] = [];
          adapters.onBackgroundError = (error) => backgroundErrors.push(error);
          const host = new SnapshotSessionHost(adapters);
          host.setBotSeats([{ seat: 1 }]);
          await host.start();

          failNext = true;
          succeeded(await host.handleOp(1, { type: 'demoStart', delay: 0 }));
          await vi.waitFor(() => expect(backgroundErrors).toHaveLength(1));
          expect(host.demoRunning).toBe(false);

          broadcastLog.length = 0;
          succeeded(await host.handleOp(1, { type: 'demoStart', delay: 0 }));
          expect(broadcastState(broadcastLog, 0, 1).isDemoRunning).toBe(true);
          await vi.waitFor(() => expect(host.demoRunning).toBe(false));
          expect(backgroundErrors).toHaveLength(1);
        } finally {
          errors.mockRestore();
        }
      },
    );

  });

  describe('teachingDisabled host lockout', () => {

    it('demoStart throws a lockout error when adapters.teachingDisabled is true', async () => {
      const { adapters } = makeAdapters(botGameDef, botGameOptions, {
        teachingDisabled: true,
      });
      const host = new SnapshotSessionHost(adapters);
      host.setBotSeats([{ seat: 2 }]);
      await host.start();

      await expect(host.handleOp(1, { type: 'demoStart' })).rejects.toThrow(
        'Teaching features are disabled for this session.',
      );
    });

    it('demoStop succeeds (is not guarded) when teachingDisabled is true', async () => {
      const { adapters } = makeAdapters(botGameDef, botGameOptions, {
        teachingDisabled: true,
      });
      const host = new SnapshotSessionHost(adapters);
      host.setBotSeats([{ seat: 2 }]);
      await host.start();

      const res = await host.handleOp(1, { type: 'demoStop' });
      expect(res.success).toBe(true);
    });

    it('reflects teachingDisabled into broadcast even when there is no other transient state', async () => {
      const { adapters, broadcastLog } = makeAdapters(simpleGameDef, gameOptions, {
        teachingDisabled: true,
      });
      const host = new SnapshotSessionHost(adapters);
      await host.start();
      broadcastLog.length = 0;

      host.broadcastCurrent();

      expect(broadcastLog.length).toBe(1);
      const [views] = broadcastLog[0] as [Array<{ state: { teachingDisabled?: boolean } }>, unknown];
      for (const view of views) {
        expect(view.state.teachingDisabled).toBe(true);
      }
    });

    it('broadcasts state.teachingDisabled === false when teachingDisabled is absent', async () => {
      const { adapters, broadcastLog } = makeAdapters(simpleGameDef, gameOptions, {
      });
      const host = new SnapshotSessionHost(adapters);
      host.setBotSeats([{ seat: 2 }]);
      await host.start();
      broadcastLog.length = 0;

      await host.handleOp(1, { type: 'action', actionName: 'pass', player: 1, args: {}, boundaryKey: boundaryKeyOfHost(host) });

      expect(broadcastLog.length).toBeGreaterThanOrEqual(1);
      const [views] = broadcastLog[0] as [Array<{ state: { teachingDisabled?: boolean } }>, unknown];
      for (const view of views) {
        expect(view.state.teachingDisabled).toBe(false);
      }
    });

  });

  describe('flowDebugInfo + pendingAction (dev-host parity)', () => {
    type FlowView = {
      state: {
        flowDebugInfo?: { description: string; path: number[]; awaiting: unknown };
        pendingAction?: { actionName?: string; [key: string]: unknown };
      };
    };

    it('broadcasts a non-empty flowDebugInfo.description on every seat after start()', async () => {
      const { adapters, broadcastLog } = makeAdapters(twoStepGameDef, twoStepGameOptions);
      const host = new SnapshotSessionHost(adapters);
      await host.start();

      expect(broadcastLog.length).toBeGreaterThanOrEqual(1);
      const [views] = broadcastLog[broadcastLog.length - 1] as [FlowView[], unknown];
      expect(views).toHaveLength(2);
      for (const view of views) {
        expect(view.state.flowDebugInfo).toBeDefined();
        expect(typeof view.state.flowDebugInfo!.description).toBe('string');
        expect(view.state.flowDebugInfo!.description.length).toBeGreaterThan(0);
        expect(Array.isArray(view.state.flowDebugInfo!.path)).toBe(true);
      }
    });

    it("seat 1's in-progress pendingAction never appears on seat 2's broadcast view (perspective isolation)", async () => {
      const { adapters, broadcastLog } = makeAdapters(twoStepGameDef, twoStepGameOptions);
      const host = new SnapshotSessionHost(adapters);
      await host.start();

      const step1 = succeeded(await host.handleOp(1, {
        type: 'selectionStep',
        player: 1,
        selectionName: 'color',
        value: 'red',
        actionName: 'pick',
        boundaryKey: boundaryKeyOfHost(host),
      }));
      expect(step1.success).toBe(true);
      expect(step1.actionComplete).toBe(false);

      const [views] = broadcastLog[broadcastLog.length - 1] as [FlowView[], unknown];
      const seat1View = views[0];
      const seat2View = views[1];

      expect(seat1View.state.pendingAction).toBeDefined();

      expect(seat2View.state.pendingAction).toBeUndefined();
    });

    it('returns undefined pendingAction (not an error) for a seat with no in-progress selection', async () => {
      const { adapters, broadcastLog } = makeAdapters(twoStepGameDef, twoStepGameOptions);
      const host = new SnapshotSessionHost(adapters);
      await host.start();

      const [views] = broadcastLog[broadcastLog.length - 1] as [FlowView[], unknown];
      for (const view of views) {
        expect(view.state.pendingAction).toBeUndefined();
      }
    });

    it('re-broadcasts the last known flowDebugInfo via broadcastCurrent() (demo/control re-broadcast path)', async () => {
      const { adapters, broadcastLog } = makeAdapters(twoStepGameDef, twoStepGameOptions);
      const host = new SnapshotSessionHost(adapters);
      await host.start();
      broadcastLog.length = 0;

      host.broadcastCurrent();

      expect(broadcastLog.length).toBe(1);
      const [views] = broadcastLog[0] as [FlowView[], unknown];
      for (const view of views) {
        expect(view.state.flowDebugInfo).toBeDefined();
        expect(view.state.flowDebugInfo!.description.length).toBeGreaterThan(0);
      }
    });
  });

});
