/**
 * Fixture for the execute-barrier undo tests: `sequence(actionStep, execute,
 * actionStep, actionStep)` with one seat throughout, so no turn rotation can
 * stand in for the barrier.
 *
 *  - `execute({ irreversible: true })` stands in for a real commitment (a
 *    dealt hand, a revealed role). The marker is what fences undo; `score` is
 *    an observable proxy for its effect.
 *  - `act2` needs two moves, so an undo after the first stops short of the
 *    barrier (the negative control).
 *  - The trailing `idle` step keeps the flow open past `act2`, so undo meets
 *    the barrier rather than the finished-game fence.
 */

import {
  Game,
  Player,
  Action,
  sequence,
  actionStep,
  execute,
  type GameOptions,
} from '../../../engine/index.js';
import type { GameDefinitionLike } from '../../stateless-ops.js';

class ExecuteBarrierGame extends Game<ExecuteBarrierGame, Player> {
  /** Observable proxy for the commitment written by the irreversible
   *  execute() node. A plain Game property (not an element), so it round-trips
   *  through toJSON()/undo restore as an ordinary serialized field -- easy to
   *  assert on directly. */
  score = 0;

  constructor(options: GameOptions) {
    super(options);

    this.registerAction(Action.create('act1').execute(() => ({ success: true })));
    this.registerAction(Action.create('act2').execute(() => ({ success: true })));
    // `idle`: always available, no limits -- keeps the flow (and thus
    // `game.phase`) open past actionStep2 so undo attempts exercise the
    // barrier fence rather than the unrelated finished-phase fence. Never
    // called by the regression tests; it just holds the flow open.
    this.registerAction(Action.create('idle').execute(() => ({ success: true })));

    const p1 = (ctx: { game: Game }) => ctx.game.getPlayer(1)!;

    this.setFlow({
      root: sequence(
        actionStep({ actions: ['act1'], player: p1 }),
        execute(
          (ctx) => {
            (ctx.game as ExecuteBarrierGame).score += 1;
          },
          // Declares the commitment: this is the fence these tests exercise.
          { irreversible: true },
        ),
        // Each of these steps is its own closed turn: the barrier tests pin
        // that undo never reaches behind the step it is offered in.
        actionStep({ actions: ['act2'], player: p1, maxMoves: 2, turnScope: 'restart' }),
        actionStep({ actions: ['idle'], player: p1, turnScope: 'restart' }),
      ),
    });
  }
}

export { ExecuteBarrierGame };

export const executeBarrierFixtureDefinition: GameDefinitionLike = {
  gameClass: ExecuteBarrierGame,
  gameType: 'execute-barrier',
  minPlayers: 1,
  maxPlayers: 1,
};
