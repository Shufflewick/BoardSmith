import { describe, it, expect } from 'vitest';
import { createHeadlessSession } from '../../testing/headless-session.js';
import { executeOp, type GameDefinitionLike, type OpResult } from '../stateless-ops.js';
import { SnapshotSessionHost, type SnapshotHostState } from '../snapshot-session-host.js';
import { boundaryKeyOfHost } from './boundary-stamp.js';
import { snapshotTree } from '../../engine/utils/index.js';
import {
  Game,
  Player,
  Action,
  sequence,
  actionStep,
  execute,
  loop,
  type GameOptions,
} from '../../engine/index.js';

// Both ticks of a turn share one open frame (repeatUntil), so undo is offered after the first tick
class TickGame extends Game<TickGame, Player> {
  activeSeat = 1;
  ticksThisTurn = 0;

  constructor(options: GameOptions) {
    super(options);

    this.registerAction(
      Action.create('tick').execute((_args, ctx) => {
        ctx.game.animate('tick', { seat: ctx.player.seat });
        (ctx.game as TickGame).ticksThisTurn++;
        return { success: true };
      }),
    );

    const activePlayer = (ctx: { game: Game }) =>
      ctx.game.getPlayer((ctx.game as TickGame).activeSeat)!;

    this.setFlow({
      root: loop({
        maxIterations: 1000,
        do: sequence(
          actionStep({
            actions: ['tick'],
            player: activePlayer,
            repeatUntil: (ctx) => (ctx.game as TickGame).ticksThisTurn >= 2,
          }),
          execute((ctx) => {
            const game = ctx.game as TickGame;
            game.ticksThisTurn = 0;
            game.activeSeat = game.activeSeat >= game.players.length ? 1 : game.activeSeat + 1;
          }),
        ),
      }),
    });
  }
}

const tickFixtureDefinition: GameDefinitionLike = {
  gameClass: TickGame,
  gameType: 'tick-watermark',
  minPlayers: 2,
  maxPlayers: 2,
};

const gameOptions = { playerCount: 2, seed: 'watermark' };

// Mirrors the client's watermark filter in useAnimationEvents.ts; keep the two in step

type ClientWatermark = { lastQueuedId: number };

function clientDeliver(
  watermark: ClientWatermark,
  events: Array<{ id: number }> | undefined,
): number[] {
  if (!events || events.length === 0) return [];
  const newEvents = events.filter((e) => e.id > watermark.lastQueuedId);
  if (newEvents.length === 0) return [];
  watermark.lastQueuedId = Math.max(watermark.lastQueuedId, ...newEvents.map((e) => e.id));
  return newEvents.map((e) => e.id);
}

function animationEventsFor(result: OpResult, seat: number): Array<{ id: number }> | undefined {
  if (!result.success || !('playerViews' in result)) return undefined;
  const view = (result.playerViews as Array<{ state?: { animationEvents?: Array<{ id: number }> } }>)[seat - 1];
  return view?.state?.animationEvents;
}

describe('UNDO-04: animation-event watermark survives undo/rewind', () => {
  it('a game-wide undo sends no animation events, and the next action animates above the pre-undo watermark', async () => {
    const session = createHeadlessSession(tickFixtureDefinition, gameOptions);
    await session.start();

    const watermark: ClientWatermark = { lastQueuedId: 0 };
    const tick = (seat: number) => session.send(seat, { type: 'action', actionName: 'tick', player: seat, args: {} });
    // Seat 2's second tick ends its turn, so its event is buffered in the checkpoint undo restores
    for (const seat of [1, 1, 2, 2, 1]) clientDeliver(watermark, animationEventsFor(await tick(seat), 1));
    const preUndoWatermark = watermark.lastQueuedId;

    const undo = await session.send(1, { type: 'undo', player: 1 });
    expect(undo.success && undo.undoScope).toBe('game');
    expect(animationEventsFor(undo, 1)).toBeUndefined();
    expect(animationEventsFor(undo, 2)).toBeUndefined();

    const afterUndo = await tick(1);
    expect(afterUndo.success).toBe(true);
    expect(animationEventsFor(afterUndo, 1)?.map((e) => e.id)).toEqual([preUndoWatermark + 1]);
  });

  it('every beat after a debug-rewind is delivered under the real client watermark, with strictly increasing ids', async () => {
    const session = createHeadlessSession(tickFixtureDefinition, gameOptions);
    await session.start();

    const watermark: ClientWatermark = { lastQueuedId: 0 };
    const deliveredIds: number[] = [];
    const record = (result: OpResult, seat: number) => {
      deliveredIds.push(...clientDeliver(watermark, animationEventsFor(result, seat)));
    };

    record(await session.send(1, { type: 'action', actionName: 'tick', player: 1, args: {} }), 1);
    record(await session.send(1, { type: 'action', actionName: 'tick', player: 1, args: {} }), 1);
    // Stop after one tick so the barrier stays at 2; another full turn would move it to 4
    record(await session.send(2, { type: 'action', actionName: 'tick', player: 2, args: {} }), 2);

    expect(deliveredIds).toEqual([1, 2, 3]);

    const rewind = await session.send(1, { type: 'debugRewind', actionIndex: 2 });
    expect(rewind.success).toBe(true);
    record(rewind, 2);

    const afterRewind = await session.send(2, { type: 'action', actionName: 'tick', player: 2, args: {} });
    expect(afterRewind.success).toBe(true);
    record(afterRewind, 2);

    for (let i = 1; i < deliveredIds.length; i++) {
      expect(deliveredIds[i]).toBeGreaterThan(deliveredIds[i - 1]);
    }
    expect(deliveredIds.length).toBeGreaterThan(3);
  });
});

function animationEventSeqOf(host: SnapshotSessionHost): number | undefined {
  return host.snapshot ? snapshotTree(host.snapshot).animationEventSeq : undefined;
}

describe('UNDO-04: full session restore is unaffected (the two loadSerializedState callers stay distinguished)', () => {
  it('SnapshotSessionHost.restore (process restart) still ADOPTS the persisted animation-event seq unchanged', async () => {
    const restoreOptions = { playerCount: 2, seed: 'restore-seed' };
    const session = createHeadlessSession(tickFixtureDefinition, restoreOptions);
    await session.start();

    expect((await session.send(1, { type: 'action', actionName: 'tick', player: 1, args: {} })).success).toBe(true);
    expect((await session.send(1, { type: 'action', actionName: 'tick', player: 1, args: {} })).success).toBe(true);
    expect((await session.send(2, { type: 'action', actionName: 'tick', player: 2, args: {} })).success).toBe(true);

    const liveSeq = animationEventSeqOf(session.host);
    expect(liveSeq).toBe(3);

    const stored = JSON.parse(JSON.stringify(session.host.durableState())) as SnapshotHostState;
    const restored = SnapshotSessionHost.restore(
      {
        playerCount: restoreOptions.playerCount,
        executeOp: (snap, pend, op) => executeOp(tickFixtureDefinition, restoreOptions, snap, pend, op),
        record: () => {},
        push: () => {},
      },
      { ...stored, botSeats: [] },
    );

    expect(animationEventSeqOf(restored)).toBe(liveSeq);

    const next = await restored.handleOp(2, {
      type: 'action', actionName: 'tick', player: 2, args: {}, boundaryKey: boundaryKeyOfHost(restored),
    });
    expect(next.success).toBe(true);
    expect(animationEventSeqOf(restored)).toBe(4);
  });

  it('adversarial: repeated undo -> act -> undo -> act cycles never produce a non-increasing delivered id', async () => {
    const session = createHeadlessSession(tickFixtureDefinition, { playerCount: 2, seed: 'adversarial' });
    await session.start();

    const watermark: ClientWatermark = { lastQueuedId: 0 };
    const deliveredIds: number[] = [];
    const record = (result: OpResult, seat: number) => {
      deliveredIds.push(...clientDeliver(watermark, animationEventsFor(result, seat)));
    };

    // Always the first action of the turn, so undo stays offered every time
    for (let i = 0; i < 5; i++) {
      const tick = await session.send(1, { type: 'action', actionName: 'tick', player: 1, args: {} });
      expect(tick.success).toBe(true);
      record(tick, 1);

      const undo = await session.send(1, { type: 'undo', player: 1 });
      expect(undo.success).toBe(true);
      record(undo, 1);
    }
    const final = await session.send(1, { type: 'action', actionName: 'tick', player: 1, args: {} });
    expect(final.success).toBe(true);
    record(final, 1);

    expect(deliveredIds.length).toBeGreaterThanOrEqual(6);
    for (let i = 1; i < deliveredIds.length; i++) {
      expect(deliveredIds[i]).toBeGreaterThan(deliveredIds[i - 1]);
    }
  });
});
