import { describe, it, expect } from 'vitest';
import { createHeadlessSession, type HeadlessOp } from '../../testing/headless-session.js';
import { executeBarrierFixtureDefinition } from './fixtures/execute-barrier-fixture.js';
import { bookkeepingExecuteFixtureDefinition, BookkeepingExecuteGame } from './fixtures/bookkeeping-execute-fixture.js';
import type { Op } from '../stateless-ops.js';
import { ErrorCode } from '../../types/protocol.js';
import { snapshotTree, type GameStateSnapshot } from '../../engine/utils/index.js';

const gameOptions = { playerCount: 1, seed: 't' };

async function playThroughToBarrierCrossingPoint(
  // HeadlessOp, not Op: the session's send stamps the host's current boundary key
  send: (op: HeadlessOp) => Promise<{ success: boolean; error?: string }>,
) {
  const act1 = await send({ type: 'action', actionName: 'act1', player: 1, args: {} });
  expect(act1.success).toBe(true);
  const act2a = await send({ type: 'action', actionName: 'act2', player: 1, args: {} });
  expect(act2a.success).toBe(true);
  const act2b = await send({ type: 'action', actionName: 'act2', player: 1, args: {} });
  expect(act2b.success).toBe(true);
}

describe('UNDO-02 execute-barrier', () => {
  it('refuses an undo that would rewind past a completed execute() node', async () => {
    const session = createHeadlessSession(executeBarrierFixtureDefinition, gameOptions);
    await session.start();

    await playThroughToBarrierCrossingPoint((op) => session.send(1, op));

    // act2's step has completed and dropped moveCount, so only the persisted barrier stops undo crossing execute()
    const undo = await session.send(1, { type: 'undo', player: 1 });

    expect(undo.success).toBe(false);
  });

  it('the execute() side effect survives the refused undo attempt', async () => {
    const session = createHeadlessSession(executeBarrierFixtureDefinition, gameOptions);
    await session.start();

    await playThroughToBarrierCrossingPoint((op) => session.send(1, op));
    const undo = await session.send(1, { type: 'undo', player: 1 });
    expect(undo.success).toBe(false);

    const debugState = (await session.send(1, { type: 'debugFlowState', player: 1 })) as unknown as {
      success: boolean;
      snapshot: GameStateSnapshot;
    };
    expect(debugState.success).toBe(true);
    expect(snapshotTree(debugState.snapshot).attributes.score).toBe(1);
  });

  it('negative control: an undo that stops short of the barrier (mid actionStep2) still succeeds', async () => {
    const session = createHeadlessSession(executeBarrierFixtureDefinition, gameOptions);
    await session.start();

    const act1 = await session.send(1, { type: 'action', actionName: 'act1', player: 1, args: {} });
    expect(act1.success).toBe(true);
    const act2a = await session.send(1, { type: 'action', actionName: 'act2', player: 1, args: {} });
    expect(act2a.success).toBe(true);

    const undo = await session.send(1, { type: 'undo', player: 1 });
    expect(undo.success).toBe(true);
  });

  it('debugRewind targeting an index before the barrier is refused', async () => {
    const session = createHeadlessSession(executeBarrierFixtureDefinition, gameOptions);
    await session.start();

    await playThroughToBarrierCrossingPoint((op) => session.send(1, op));

    const rewind = await session.send(1, { type: 'debugRewind', actionIndex: 0 });
    expect(rewind.success).toBe(false);
  });
});

describe('UNDO-02: a bookkeeping (unmarked) execute() does not fence undo', () => {
  it('undo is never refused BY THE FENCE (only by its own scope rules)', async () => {
    const session = createHeadlessSession(bookkeepingExecuteFixtureDefinition, gameOptions);
    await session.start();

    await playThroughToBarrierCrossingPoint((op) => session.send(1, op));

    // Undo may still decline once act2's step completes; only the fence's refusal must never appear
    const undo = await session.send(1, { type: 'undo', player: 1 });
    expect(undo.error ?? '').not.toMatch(/irreversible/i);
    expect(undo.errorCode).not.toBe(ErrorCode.UNDO_NOT_ALLOWED);
  });

  it('debugRewind crosses it, and the state it wrote is restored', async () => {
    const session = createHeadlessSession(
      { ...bookkeepingExecuteFixtureDefinition, gameClass: BookkeepingExecuteGame },
      // Full history: the rewind reaches behind the current turn
      { ...gameOptions, fullHistory: true },
    );
    await session.start();

    await playThroughToBarrierCrossingPoint((op) => session.send(1, op));
    expect(session.readGame().turnFlag).toBe(1);

    const rewind = await session.send(1, { type: 'debugRewind', actionIndex: 0 });
    expect(rewind.success).toBe(true);
    expect(session.readGame().turnFlag).toBe(0);
  });
});
