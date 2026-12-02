import type { FlowNode } from './types.js';
import type { Game } from '../element/game.js';
import { flowChildren } from './flow-navigation.js';

export function* walkFlowNodes<G extends Game = Game>(node: FlowNode<G>): Generator<FlowNode<G>> {
  yield node;
  for (const child of flowChildren(node)) {
    yield* walkFlowNodes(child);
  }
}
