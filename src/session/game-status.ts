import type { FlowState } from '../engine/index.js';
import type { HistoryEntry } from '../engine/action/types.js';
import { flowBoundaryKey } from '../engine/flow/boundary-key.js';
import { dueSeats } from '../engine/flow/seat-activity.js';
import { timedStepFields } from '../engine/flow/timed-step.js';
import { snapshotFlowState, type GameStateSnapshot } from '../engine/utils/index.js';
import type { GameStatus } from './stateless-ops.js';

export function gameStatus(snapshot: GameStateSnapshot): GameStatus {
  const flowState = snapshotFlowState(snapshot);
  const isComplete = flowState?.complete ?? false;
  return {
    turnBoundary: turnBoundaryOf(snapshot, flowState, isComplete),
    ...externalWork(flowState),
    isComplete,
    winners: snapshot.winners,
    isDraw: isComplete && snapshot.draw,
    places: snapshot.places,
    ...outcomeField(isComplete, snapshot.outcome),
    yetToMove: isComplete ? [] : yetToMoveAtOnce(flowState, snapshot.actionHistory),
    history: { kept: snapshot.actionHistory.length, base: snapshot.actionHistoryBase ?? 0 },
  };
}

function turnBoundaryOf(snapshot: GameStateSnapshot, flowState: FlowState | undefined, isComplete: boolean): GameStatus['turnBoundary'] {
  return {
    key: flowBoundaryKey(flowState),
    dueSeats: isComplete ? [] : dueSeats(flowState),
    ...timedStepFields(flowState),
    ...(isComplete || snapshot.reofferAt === undefined ? {} : { reofferAt: snapshot.reofferAt }),
  };
}

function outcomeField(isComplete: boolean, outcome: GameStatus['outcome']): Pick<GameStatus, 'outcome'> {
  return isComplete && outcome !== undefined ? { outcome } : {};
}

function externalWork(flowState: FlowState | undefined): Pick<GameStatus, 'external'> {
  return flowState?.external ? { external: flowState.external } : {};
}

function yetToMoveAtOnce(flowState: FlowState | undefined, history: HistoryEntry[]): number[] {
  if (!flowState?.awaitingPlayers?.length) return [];
  const due = dueSeats(flowState);
  const counts = flowState.simultaneousActionCounts;
  if (counts) return due.filter((seat) => (counts[seat] ?? 0) === 0);
  const moved = new Set(history.slice(Math.max(0, history.length - (flowState.moveCount ?? 0))).map((entry) => entry.player));
  return due.filter((seat) => !moved.has(seat));
}
