// The engine keeps no clock and never closes a step; the host does, with the game's idleAction (#300).
import type { FlowContext, FlowNode, StepTiming } from './types.js';
import type { Game } from '../element/game.js';
import { walkFlowNodes } from './walk-flow-nodes.js';

export interface TimedStepState {
  complete?: boolean;
  timed?: true;
  watchSeconds?: number;
}

export function timedStepFields(flowState: TimedStepState | undefined | null): { timed?: true; watchSeconds?: number } {
  if (!flowState || flowState.complete || flowState.timed !== true) return {};
  return flowState.watchSeconds === undefined ? { timed: true } : { timed: true, watchSeconds: flowState.watchSeconds };
}

export function resolveWatchSeconds<G extends Game>(
  timing: Exclude<StepTiming<G>, true>,
  context: FlowContext<G>,
  stepName: string,
): number {
  const watchSeconds = timing.watchSeconds(context);
  if (Number.isFinite(watchSeconds) && watchSeconds >= 0) return watchSeconds;
  throw new Error(
    `Step '${stepName}' reported ${watchSeconds} seconds of watch time. ` +
      'watchSeconds must return a finite number of seconds, 0 or more.',
  );
}

export function timedStepNames(roots: readonly FlowNode[]): { timed: string[]; watching: string[] } {
  const timed = new Set<string>();
  const watching = new Set<string>();
  for (const root of roots) {
    for (const node of walkFlowNodes(root)) {
      if (node.type !== 'action-step' && node.type !== 'simultaneous-action-step') continue;
      const timing = node.config.timed;
      if (!timing) continue;
      const name = node.config.name ?? node.type;
      timed.add(name);
      if (timing !== true) watching.add(name);
    }
  }
  return { timed: [...timed], watching: [...watching] };
}
