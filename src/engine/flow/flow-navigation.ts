import type { Game } from '../element/game.js';
import type { FlowNode, SwitchConfig } from './types.js';

export function flowNodeName<G extends Game>(node: FlowNode<G>): string | undefined {
  return node.type === 'external-result' ? node.config.work.name : node.config.name;
}

// A sequence frame's index points one past the child in progress: executeSequence pushes, then increments.

export function flowChildren<G extends Game>(node: FlowNode<G>): FlowNode<G>[] {
  switch (node.type) {
    case 'sequence':
      return node.config.steps;
    case 'if':
      return node.config.else ? [node.config.then, node.config.else] : [node.config.then];
    case 'switch': {
      const cases = Object.values(node.config.cases);
      return node.config.default ? [...cases, node.config.default] : cases;
    }
    case 'action-step':
    case 'simultaneous-action-step':
    case 'execute':
    case 'external-result':
      return [];
    case 'loop':
    case 'repeat':
    case 'each-player':
    case 'for-each':
    case 'phase':
      return [node.config.do];
    default: {
      const unknown: never = node;
      throw new Error(`Unknown flow node type "${(unknown as { type: unknown }).type}": flowChildren needs a case for it.`);
    }
  }
}

export function flowChildCount<G extends Game>(node: FlowNode<G>): number {
  return flowChildren(node).length;
}

export const SWITCH_DEFAULT_KEY = '__default';

function switchBranchIndex<G extends Game>(config: SwitchConfig<G>, branchKey: unknown): number {
  const caseKeys = Object.keys(config.cases);
  if (branchKey === SWITCH_DEFAULT_KEY) {
    return config.default ? caseKeys.length : -1;
  }
  return typeof branchKey === 'string' ? caseKeys.indexOf(branchKey) : -1;
}

function ifBranchIndex(frameData: Record<string, unknown> | undefined, frameIndex: number): number {
  return typeof frameData?.branchIndex === 'number' ? frameData.branchIndex : frameIndex;
}

function navigationIndex<G extends Game>(
  node: FlowNode<G>,
  frameIndex: number,
  frameData: Record<string, unknown> | undefined,
): number {
  switch (node.type) {
    case 'sequence':
      return Math.max(0, frameIndex - 1);
    case 'if':
      return ifBranchIndex(frameData, frameIndex);
    case 'switch':
      return switchBranchIndex(node.config, frameData?.branchKey);
    case 'action-step':
    case 'simultaneous-action-step':
    case 'execute':
    case 'external-result':
      return frameIndex;
    default:
      return 0;
  }
}

export function resolveFlowChild<G extends Game>(
  node: FlowNode<G>,
  frameIndex: number,
  frameData: Record<string, unknown> | undefined,
): FlowNode<G> | undefined {
  const index = navigationIndex(node, frameIndex, frameData);
  return index >= 0 ? flowChildren(node)[index] : undefined;
}
