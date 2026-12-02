// An unmarked execute() is bookkeeping a restore reproduces, so undo and rewind must be free to cross it.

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

class BookkeepingExecuteGame extends Game<BookkeepingExecuteGame, Player> {
  turnFlag = 0;

  constructor(options: GameOptions) {
    super(options);

    this.registerAction(Action.create('act1').execute(() => ({ success: true })));
    this.registerAction(Action.create('act2').execute(() => ({ success: true })));
    this.registerAction(Action.create('idle').execute(() => ({ success: true })));

    const p1 = (ctx: { game: Game }) => ctx.game.getPlayer(1)!;

    this.setFlow({
      root: sequence(
        actionStep({ actions: ['act1'], player: p1 }),
        execute((ctx) => {
          (ctx.game as BookkeepingExecuteGame).turnFlag += 1;
        }),
        actionStep({ actions: ['act2'], player: p1, maxMoves: 2, turnScope: 'restart' }),
        // Holds the flow open so undo reaches the commitment fence, not the finished-phase fence.
        actionStep({ actions: ['idle'], player: p1, turnScope: 'restart' }),
      ),
    });
  }
}

export { BookkeepingExecuteGame };

export const bookkeepingExecuteFixtureDefinition: GameDefinitionLike = {
  gameClass: BookkeepingExecuteGame,
  gameType: 'bookkeeping-execute',
  minPlayers: 1,
  maxPlayers: 1,
};
