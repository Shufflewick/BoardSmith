import type { FlowDebugInfo } from './types.js';
import type { Game } from '../element/game.js';
import type { FlowNode, FlowPosition, FlowState } from './types.js';
import { flowNodeName, resolveFlowChild } from './flow-navigation.js';

function stepAt<G extends Game = Game>(root: FlowNode<G>, position: FlowPosition): string {
  let node = root;
  for (const [depth, index] of position.path.entries()) {
    const child = resolveFlowChild(node, index, position.frameData?.[`__frame_${depth}`]);
    if (!child) break;
    node = child;
  }
  return flowNodeName(node) ?? node.type;
}

function formatDescribe(phase: string | undefined, step: string | undefined, flowState: FlowState): string {
  const parts: string[] = [];

  if (phase) {
    parts.push(`phase *${phase}*`);
  }

  if (step) {
    parts.push(parts.length > 0 ? `-> step *${step}*` : `step *${step}*`);
  }

  let waiting = '';
  if (typeof flowState.currentPlayer === 'number') {
    waiting = `, waiting on seat ${flowState.currentPlayer}`;
  } else if (flowState.awaitingPlayers && flowState.awaitingPlayers.length > 0) {
    const seats = flowState.awaitingPlayers.map(p => p.playerIndex).join(', ');
    waiting = `, waiting on seat${flowState.awaitingPlayers.length > 1 ? 's' : ''} ${seats}`;
  }

  if (parts.length === 0) {
    return waiting ? `no active flow position${waiting}` : 'no active flow position';
  }

  return `${parts.join(' ')}${waiting}`;
}

// Phase comes from flowState, never the path, which would diverge on each-player and for-each re-entry.
export function describeFlowPosition<G extends Game = Game>(
  root: FlowNode<G>,
  position: FlowPosition,
  flowState: FlowState,
): FlowDebugInfo {
  const step = stepAt(root, position);
  const phase = flowState.currentPhase;

  return {
    phase,
    step,
    path: position.path,
    awaiting: {
      currentPlayer: flowState.currentPlayer,
      awaitingPlayers: flowState.awaitingPlayers?.map(p => p.playerIndex),
    },
    describe(): string {
      return formatDescribe(phase, step, flowState);
    },
  };
}
