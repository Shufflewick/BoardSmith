// One seat throughout so no turn rotation can stand in for the barrier; the idle step keeps undo off the finished-game fence.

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
  score = 0;

  constructor(options: GameOptions) {
    super(options);

    this.registerAction(Action.create('act1').execute(() => ({ success: true })));
    this.registerAction(Action.create('act2').execute(() => ({ success: true })));
    this.registerAction(Action.create('idle').execute(() => ({ success: true })));

    const p1 = (ctx: { game: Game }) => ctx.game.getPlayer(1)!;

    this.setFlow({
      root: sequence(
        actionStep({ actions: ['act1'], player: p1 }),
        execute(
          (ctx) => {
            (ctx.game as ExecuteBarrierGame).score += 1;
          },
          { irreversible: true },
        ),
        // Each step is its own closed turn, pinning that undo never reaches behind the step it is offered in.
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
