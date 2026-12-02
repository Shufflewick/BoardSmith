import { describe, it, expect } from 'vitest';
import { CommitGame } from '../../session/testing/fixtures/simultaneous-fixture.js';

describe('SIM-01 / D3: getState() awaitingPlayers checkpoint aliasing', () => {
  it('a checkpoint captured before seat 2 completes still reports seat 2 completed:false after the flip', () => {
    const game = new CommitGame({ playerCount: 2, seed: 't' });
    game.startFlow();

    game.continueFlow('commit', {}, 1);

    const capturedAfterSeat1 = game.getFlowState();
    const seat2AtCapture = capturedAfterSeat1?.awaitingPlayers?.find((p) => p.playerIndex === 2);
    expect(seat2AtCapture?.completed).toBe(false);

    game.continueFlow('commit', {}, 2);

    const seat2AfterLaterFlip = capturedAfterSeat1?.awaitingPlayers?.find((p) => p.playerIndex === 2);
    expect(seat2AfterLaterFlip?.completed).toBe(false);
  });

  it('undo (restoreFlowState) back across a flipped completed resolves to a well-formed awaiting state, not a stranded seat', () => {
    const game = new CommitGame({ playerCount: 2, seed: 't' });
    game.startFlow();

    game.continueFlow('commit', {}, 1);
    const checkpoint = game.getFlowState();
    expect(checkpoint).toBeDefined();

    game.continueFlow('commit', {}, 2);

    game.restoreFlowState(checkpoint!);

    const restoredState = game.getFlowState();
    expect(restoredState?.awaitingInput).toBe(true);
    const restoredSeat2 = restoredState?.awaitingPlayers?.find((p) => p.playerIndex === 2);
    expect(restoredSeat2?.completed).toBe(false);
    expect(restoredSeat2?.availableActions).toContain('commit');
  });

  it('negative control: an ordinary two-seat step where both seats act and allDone naturally becomes true still completes exactly once', () => {
    const game = new CommitGame({ playerCount: 2, seed: 't' });
    game.startFlow();

    game.continueFlow('commit', {}, 1);
    game.roundClosed = true;
    const result = game.continueFlow('commit', {}, 2);

    expect(result.actionError).toBeUndefined();
    expect(result.awaitingInput).toBe(false);
    expect(result.complete).toBe(true);
  });
});

describe('SIM-01 / D3 adversarial: multi-checkpoint + caller-isolation', () => {
  it('several sequential checkpoints across multiple completed flips each retain the value live at their OWN capture', () => {
    const game = new CommitGame({ playerCount: 3, seed: 't' });
    game.startFlow();

    const t0 = game.getFlowState();
    expect(t0?.awaitingPlayers?.map((p) => p.completed)).toEqual([false, false, false]);

    game.continueFlow('commit', {}, 1);
    const t1 = game.getFlowState();
    expect(
      t1?.awaitingPlayers?.map((p) => [p.playerIndex, p.completed]),
    ).toEqual([[1, true], [2, false], [3, false]]);

    game.continueFlow('commit', {}, 2);
    const t2 = game.getFlowState();
    expect(
      t2?.awaitingPlayers?.map((p) => [p.playerIndex, p.completed]),
    ).toEqual([[1, true], [2, true], [3, false]]);

    game.continueFlow('commit', {}, 3);
    const t3 = game.getFlowState();
    expect(
      t3?.awaitingPlayers?.map((p) => [p.playerIndex, p.completed]),
    ).toEqual([[1, true], [2, true], [3, true]]);

    expect(t0?.awaitingPlayers?.map((p) => p.completed)).toEqual([false, false, false]);
    expect(
      t1?.awaitingPlayers?.map((p) => [p.playerIndex, p.completed]),
    ).toEqual([[1, true], [2, false], [3, false]]);
    expect(
      t2?.awaitingPlayers?.map((p) => [p.playerIndex, p.completed]),
    ).toEqual([[1, true], [2, true], [3, false]]);
  });

  it('a caller mutating the returned awaitingPlayers cannot corrupt the engine private array (one-directional isolation)', () => {
    const game = new CommitGame({ playerCount: 2, seed: 't' });
    game.startFlow();

    const state = game.getFlowState();
    const entry = state?.awaitingPlayers?.find((p) => p.playerIndex === 1);
    expect(entry?.completed).toBe(false);

    if (entry) entry.completed = true;
    state?.awaitingPlayers?.push({ playerIndex: 99, availableActions: ['bogus'], completed: false });

    const freshState = game.getFlowState();
    expect(freshState?.awaitingPlayers).toHaveLength(2);
    expect(freshState?.awaitingPlayers?.find((p) => p.playerIndex === 1)?.completed).toBe(false);

    const result = game.continueFlow('commit', {}, 1);
    expect(result.actionError).toBeUndefined();
  });
});
