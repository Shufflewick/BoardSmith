import { inject, type InjectionKey } from 'vue';
import type { WorldHost } from './useWorldHost.js';

/**
 * What a game's world UI is handed: the whole world and the one verb.
 *
 * `WorldShell` provides it; any component under it injects it with `useWorld()`
 * rather than threading `view` and `act` through props. The shell also passes
 * the same refs as props to the UI it mounts.
 */
export type WorldContext = Pick<
  WorldHost,
  | 'phase'
  | 'view'
  | 'seat'
  | 'actions'
  // Empty actions means both 'not told yet' and 'nothing to do'; offersPending tells them apart (#244).
  | 'offersPending'
  | 'notice'
  | 'worldName'
  | 'presence'
  | 'events'
  | 'acting'
  | 'act'
>;

export const WORLD_CONTEXT_KEY: InjectionKey<WorldContext> = Symbol('boardsmith-world');

/**
 * The world this component is inside.
 *
 * Throws rather than answering `undefined`: a world UI rendered outside a
 * `WorldShell` has no world, and a silent `undefined` turns that into a blank
 * board somewhere far from the mistake.
 */
export function useWorld(): WorldContext {
  const world = inject(WORLD_CONTEXT_KEY, null);
  if (world === null) {
    throw new Error(
      'useWorld() was called outside a WorldShell. A world UI is mounted by ' +
        '<WorldShell :ui="..."/> from the bundle\'s world entry (world.html); ' +
        'nothing else provides a world.',
    );
  }
  return world;
}
