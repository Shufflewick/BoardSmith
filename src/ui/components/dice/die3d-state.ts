import type { InjectionKey } from 'vue';

export interface DieAnimationContext {
  animatedRollCounts: Map<string | number, number>;
}

export const DIE_ANIMATION_CONTEXT_KEY: InjectionKey<DieAnimationContext> = Symbol('dieAnimationContext');

export function createDieAnimationContext(): DieAnimationContext {
  return {
    animatedRollCounts: new Map(),
  };
}

// Browsers cap live WebGL contexts (Chrome at 16) and the page may hold its own; dice draw at most this many at once.
export const MAX_LIVE_DIE_CONTEXTS = 4;

export interface QueuedRender {
  fn: () => void;
  cancelled: boolean;
  componentId: number;
}
export const pendingRenders: QueuedRender[] = [];
export let liveDieContexts = 0;
export let nextComponentId = 0;

export function countDieContext(change: 1 | -1) {
  liveDieContexts += change;
}

export function getNextComponentId(): number {
  return nextComponentId++;
}
