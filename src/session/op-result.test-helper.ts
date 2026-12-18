import type { ExecutableOp, ExecutorOp, GameStatus, OpFailure, OpResultFor, StateEnvelope } from './stateless-ops.js';
import type { ExecuteOpAdapter } from './snapshot-session-host.js';
import type { GameStateSnapshot } from '../engine/utils/index.js';
import { boundaryKeyOf } from './testing/boundary-stamp.js';

export function succeeded<R extends { success: boolean }>(result: R): Extract<R, { success: true }> {
  if (!result.success) {
    const failure = result as unknown as OpFailure;
    throw new Error(
      `Expected the op to succeed, but it was refused (${failure.category}` +
        `${failure.errorCode ? `, ${failure.errorCode}` : ''}): ${failure.error}`,
    );
  }
  return result as Extract<R, { success: true }>;
}

export function refused<R extends { success: boolean }>(result: R): Extract<R, { success: false }> {
  if (result.success) throw new Error('Expected the op to be refused, but it succeeded.');
  return result as Extract<R, { success: false }>;
}

export function suggestedMoveOp(
  searched: GameStateSnapshot | null,
  found: Extract<OpResultFor<'botSuggest'>, { success: true }>,
): Extract<ExecutorOp, { type: 'action' }> {
  if (found.botPlayer === undefined) {
    throw new Error(
      found.botStalled
        ? `Expected a bot move, but seat ${found.botStalled.seat} stalled: ${found.botStalled.reason}`
        : 'Expected a bot move, but no bot seat was due.',
    );
  }
  return {
    type: 'action',
    player: found.botPlayer,
    actionName: found.suggestedAction,
    args: found.suggestedArgs,
    boundaryKey: boundaryKeyOf(searched),
  };
}

// Stub results are not checked against each op's result type; the host checks what it reads.
export function stubExecuteOp(
  stub: (snapshot: unknown, pendingState: Record<string, unknown> | null, op: ExecutableOp) => Promise<unknown>,
): ExecuteOpAdapter {
  return stub as ExecuteOpAdapter;
}

export function stubbedGame(status: Partial<GameStatus> = {}): Pick<StateEnvelope, 'status'> {
  return {
    status: {
      turnBoundary: { key: status.isComplete ? 'complete' : 'stubbed', dueSeats: [] },
      isComplete: false,
      winners: [],
      isDraw: false,
      places: [],
      yetToMove: [],
      history: { kept: 0, base: 0 },
      ...status,
    },
  };
}
