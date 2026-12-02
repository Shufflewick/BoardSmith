import { describe, it, expect } from 'vitest';
import { createHeadlessSession } from '../../testing/headless-session.js';
import { SnapshotSessionHost, type SnapshotSessionAdapters } from '../snapshot-session-host.js';
import { executeOp, type OpResult } from '../stateless-ops.js';
import type { GameStateSnapshot } from '../../engine/utils/index.js';
import { flowBoundaryKey, type BoundaryKeyState } from '../../engine/flow/boundary-key.js';
import { dueSeats, type SeatActivityState } from '../../engine/flow/seat-activity.js';
import { simultaneousFixtureDefinition } from './fixtures/simultaneous-fixture.js';
import {
  simultaneousRoundsFixtureDefinition,
  TOTAL_ROUNDS,
} from './fixtures/simultaneous-rounds-fixture.js';
import { collectTurnsFixtureDefinition } from './fixtures/collect-turns-fixture.js';
import { botGameDef, botGameOptions } from './fixtures/bot-game-fixture.js';
import { stubExecuteOp, succeeded } from '../op-result.test-helper.js';

const twoSeats = { playerCount: 2, seed: 'turn-boundary' };

function lastBoundary(session: { metas: Array<{ turnBoundary: { key: string; dueSeats: number[] } }> }) {
  const meta = session.metas[session.metas.length - 1];
  expect(meta, 'no broadcast has been captured yet').toBeDefined();
  return meta.turnBoundary;
}

function commit(session: { send: (seat: number, op: never) => Promise<unknown> }, seat: number) {
  return session.send(seat, { type: 'action', actionName: 'commit', player: seat, args: {} } as never);
}

describe('meta.turnBoundary — the engine states the turn boundary', () => {
  it('case 1 — BUG-006 REGRESSION: a SIMULTANEOUS opening step reports BOTH seats as due', async () => {
    const session = createHeadlessSession(simultaneousFixtureDefinition, twoSeats);
    await session.start();

    // The first broadcast, not the last: BUG-006 was wrong from the opening frame
    expect(session.metas.length).toBeGreaterThan(0);
    expect(session.metas[0].turnBoundary.dueSeats).toEqual([1, 2]);

    const flowState = session.host.flowState as { currentPlayer?: number };
    expect(flowState.currentPlayer).toBeUndefined();

    expect(session.metas[0].turnBoundary.key).toBe(flowBoundaryKey(session.host.flowState as never));
    expect(session.metas[0].turnBoundary.key).not.toBe('flow:unknown');
  });

  it('case 2 — SEQUENTIAL: dueSeats is the single acting seat, and it CHANGES after the turn', async () => {
    const session = createHeadlessSession(collectTurnsFixtureDefinition, twoSeats);
    await session.start();

    expect(lastBoundary(session).dueSeats).toEqual([1]);
    const keyAtSeatOne = lastBoundary(session).key;

    await session.send(1, { type: 'action', actionName: 'pass', player: 1, args: {} });
    await session.send(1, { type: 'action', actionName: 'pass', player: 1, args: {} });

    expect(lastBoundary(session).dueSeats).toEqual([2]);
    expect(lastBoundary(session).key).not.toBe(keyAtSeatOne);
  });

  it('case 3 — BOUNDARY IDENTITY MOVES: the key changes across a round boundary while dueSeats is [1,2] BOTH times', async () => {
    const session = createHeadlessSession(simultaneousRoundsFixtureDefinition, twoSeats);
    await session.start();

    const roundOne = lastBoundary(session);
    expect(roundOne.dueSeats).toEqual([1, 2]);

    await commit(session, 1);
    await commit(session, 2);

    const roundTwo = lastBoundary(session);

    // The same seats are due at every round boundary, so only the key can show it moved
    expect(roundTwo.dueSeats).toEqual([1, 2]);
    expect(roundTwo.key).not.toBe(roundOne.key);
  });

  it('case 4 — BOUNDARY IDENTITY HOLDS MID-ROUND: one seat commits, the key stands still, dueSeats shrinks to [2]', async () => {
    const session = createHeadlessSession(simultaneousRoundsFixtureDefinition, twoSeats);
    await session.start();

    const atRoundOpen = lastBoundary(session);
    expect(atRoundOpen.dueSeats).toEqual([1, 2]);

    await commit(session, 1);

    const midRound = lastBoundary(session);
    expect(midRound.key).toBe(atRoundOpen.key);
    expect(midRound.dueSeats).toEqual([2]);
  });

  it('case 5 — RE-BROADCAST IS NOT A NEW TURN: broadcastCurrent() with no intervening op republishes the SAME boundary', async () => {
    const session = createHeadlessSession(simultaneousRoundsFixtureDefinition, twoSeats);
    await session.start();
    await commit(session, 1);

    const fromApply = lastBoundary(session);
    // Guard against a vacuous pass: toEqual would match two undefineds
    expect(fromApply.key).toMatch(/^flow:/);
    expect(fromApply.dueSeats).toEqual([2]);
    const broadcastsBefore = session.metas.length;

    session.host.broadcastCurrent();

    expect(session.metas.length).toBe(broadcastsBefore + 1);
    expect(lastBoundary(session)).toEqual(fromApply);
  });

  it('case 5b — the PRODUCTION re-broadcast path (a heatmapToggle op) republishes the same boundary', async () => {
    // A heatmap needs a real bot config, and bot-game-fixture is the only fixture with one
    const session = createHeadlessSession(botGameDef, botGameOptions);
    await session.start();

    const fromApply = lastBoundary(session);
    expect(fromApply.key).toMatch(/^flow:/);
    expect(fromApply.dueSeats).toEqual([1]);
    const broadcastsBefore = session.metas.length;

    const res = await session.host.handleOp(1, { type: 'heatmapToggle', seat: 1, visible: true });

    expect(res.success, `heatmapToggle failed: ${res.error ?? ''}`).toBe(true);
    expect(session.metas.length).toBeGreaterThan(broadcastsBefore);
    expect(lastBoundary(session)).toEqual(fromApply);
  });

  it('case 6 — COMPLETE: nobody owes a move in a finished game, and the key is the terminal key', async () => {
    // Not simultaneous-fixture: its endGame leaves the flow reporting incomplete with both seats due
    const session = createHeadlessSession(simultaneousRoundsFixtureDefinition, twoSeats);
    await session.start();
    expect(lastBoundary(session).dueSeats).toEqual([1, 2]);

    for (let round = 0; round < TOTAL_ROUNDS; round++) {
      await commit(session, 1);
      await commit(session, 2);
    }

    const meta = session.metas[session.metas.length - 1];
    expect(meta.isComplete).toBe(true);
    expect(meta.turnBoundary.dueSeats).toEqual([]);
    expect(meta.turnBoundary.key).toBe(flowBoundaryKey({ complete: true }));
  });

  it('case 6b — COMPLETE BEATS AWAITING: the host never names due seats for a game it broadcasts as complete', async () => {
    // Hand-built: no engine route reaches complete-while-awaiting today, but the host must hold its half
    const completeButAwaiting: SeatActivityState & BoundaryKeyState = {
      complete: true,
      awaitingInput: true,
      position: { path: [0] },
      awaitingPlayers: [
        { playerIndex: 1, availableActions: ['commit'], completed: false },
        { playerIndex: 2, availableActions: ['commit'], completed: false },
      ],
    };
    expect(dueSeats(completeButAwaiting)).toEqual([1, 2]);

    const metas: Array<{ isComplete: boolean; turnBoundary: { key: string; dueSeats: number[] } }> = [];
    const host = new SnapshotSessionHost({
      playerCount: 2,
      executeOp: stubExecuteOp(async () => ({
        success: true,
        snapshot: { flowState: completeButAwaiting, winners: [1], actionHistory: [] },
        playerViews: [{}, {}],
      })),
      push: () => {}, record: (_views, meta) => metas.push(meta),
    });
    await host.start();

    expect(metas.length).toBe(1);
    expect(metas[0].isComplete).toBe(true);
    expect(metas[0].turnBoundary.dueSeats).toEqual([]);
  });

  describe('case 7 — a host restored from a snapshot without its flow state cannot publish a lie', () => {
    async function freshHostAndStartedGame() {
      const metas: Array<{ cause: string; turnBoundary: { key: string; dueSeats: number[] } }> = [];
      const adapters: SnapshotSessionAdapters = {
        playerCount: 2,
        executeOp: (snap, pend, op) => executeOp(simultaneousRoundsFixtureDefinition, twoSeats, snap, pend, op),
        push: () => {}, record: (_views, meta) => {
          metas.push(meta);
        },
      };
      const host = new SnapshotSessionHost(adapters);
      const started = succeeded(await executeOp(simultaneousRoundsFixtureDefinition, twoSeats, null, null, { type: 'start' }));
      return { adapters, host, metas, started, snapshot: started.snapshot as GameStateSnapshot };
    }

    it('the platform\'s old restore shape -- assigning `snapshot` alone -- is not spellable', async () => {
      const { adapters, host, started, snapshot } = await freshHostAndStartedGame();

      // setter, so this is a compile error (the `@ts-expect-error` below fails
      // snapshot has no setter: the ts-expect-error fails typecheck if one returns, and strict mode throws
      expect(() => {
        // @ts-expect-error -- `snapshot` has no setter; use SnapshotSessionHost.restore().
        host.snapshot = started.snapshot;
      }).toThrow(/only a getter/);
      expect(host.snapshot).toBeNull();

      const restored = SnapshotSessionHost.restore(adapters, { snapshot, pendingStates: {}, botSeats: [] });
      expect(restored.snapshot).toBe(started.snapshot);
      expect(restored.flowState).toEqual(started.snapshot.flowState);
    });

    it('restore REFUSES a snapshot without a flow state, naming what is missing', async () => {
      const { adapters, metas, snapshot } = await freshHostAndStartedGame();
      const { flowState: _dropped, ...withoutFlow } = snapshot;

      expect(() =>
        SnapshotSessionHost.restore(adapters, { snapshot: withoutFlow as GameStateSnapshot, pendingStates: {}, botSeats: [] }),
      ).toThrow(/flow state/i);
      expect(metas).toEqual([]);
    });

    it('a restored host then broadcasts the REAL boundary, not an empty one', async () => {
      const { adapters, metas, started, snapshot } = await freshHostAndStartedGame();

      SnapshotSessionHost.restore(adapters, { snapshot, pendingStates: {}, playerViews: started.playerViews, botSeats: [] });

      expect(metas.length).toBe(1);
      expect(metas[0].cause).toBe('restore');
      expect(metas[0].turnBoundary.dueSeats).toEqual([1, 2]);
      expect(metas[0].turnBoundary.key).toBe(flowBoundaryKey(started.snapshot.flowState as never));
    });
  });
});
