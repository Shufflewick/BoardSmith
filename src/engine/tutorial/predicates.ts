import type { TutorialAdvanceCondition, TutorialGateContext } from './types.js';

/**
 * Returns a labeled `advanceWhen` predicate that fires when `actionName` is the only action
 * available to the tutorial learner, that is, the action is forced.
 *
 * Judges from the open step's offer for the seat, narrowed to the actions whose condition holds
 * now, plus a follow-up the seat holds, as `game.getActionSpace(seat)` reports them. Any other
 * action the open step does not offer never counts, even when its condition holds, and a seat the
 * step is not waiting on is never forced.
 *
 * Does not fire if multiple actions are available, even if all others are tutorial-gated. Combine
 * with a `gate` on the advanced step to restrict the learner to the forced action once the step
 * advances.
 */
export function whenForced(actionName: string): TutorialAdvanceCondition {
  return {
    [`${actionName} is the only available action`]: (ctx: TutorialGateContext): boolean => {
      const { actions } = ctx.game.getActionSpace(ctx.seat);
      return actions.length === 1 && actions[0].name === actionName;
    },
  };
}
