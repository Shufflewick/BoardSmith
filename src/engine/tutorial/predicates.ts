import type { TutorialAdvanceCondition, TutorialGateContext } from './types.js';

/**
 * Returns a labeled `advanceWhen` predicate that fires when `actionName` is
 * the ONLY action available to the tutorial learner — i.e., the action is
 * "forced" (no other legal moves exist).
 *
 * **Use case:** a generic stand-in for "a forced capture" and similar exclusive-
 * action mechanics. When the game's rules reduce the learner's action set to
 * exactly one option, this predicate fires, allowing the tutorial to advance to
 * a step that explains the forced play.
 *
 * **Implementation:** judges from the open step's offer for the seat, narrowed
 * to the actions whose condition holds now: the same set the Action Panel
 * shows, read through `game.getActionSpace(seat)`. An action the open step
 * does not offer never counts, even when its condition holds, and a seat the
 * step is not waiting on is never forced.
 *
 * Does NOT fire if multiple actions are available (even if all others are
 * tutorial-gated). Combine with a `gate` on the advanced step to restrict
 * the learner to the forced action once the step advances.
 *
 * @param actionName - The action that must be the sole available action.
 */
export function whenForced(actionName: string): TutorialAdvanceCondition {
  return {
    [`${actionName} is the only available action`]: (ctx: TutorialGateContext): boolean => {
      const { actions } = ctx.game.getActionSpace(ctx.seat);
      return actions.length === 1 && actions[0].name === actionName;
    },
  };
}
