// repeatUntil keeps one action-step frame open, so moveCount is 1 after the first action and undo reaches the fences (UNDO-03).

import {
  Game,
  Player,
  Action,
  sequence,
  actionStep,
  execute,
  loop,
  type GameOptions,
} from '../../../engine/index.js';
import type { GameDefinitionLike } from '../../stateless-ops.js';

class UndoFenceGame extends Game<UndoFenceGame, Player> {
  // A plain number, unlike a live element flow variable, so it survives structured cloning.
  activeSeat = 1;

  constructor(options: GameOptions) {
    super(options);

    this.registerAction(Action.create('play').execute(() => ({ success: true })));

    this.registerAction(Action.create('lock').notUndoable().execute(() => ({ success: true })));

    this.registerAction(
      Action.create('endGame').execute((_args, ctx) => {
        ctx.game.finish();
        return { success: true };
      }),
    );

    const activePlayer = (ctx: { game: Game }) =>
      ctx.game.getPlayer((ctx.game as UndoFenceGame).activeSeat)!;

    this.setFlow({
      root: loop({
        maxIterations: 1000,
        while: (ctx) => !ctx.game.isFinished(),
        do: sequence(
          actionStep({ actions: ['play', 'lock', 'endGame'], player: activePlayer, repeatUntil: () => false }),
          execute((ctx) => {
            const game = ctx.game as UndoFenceGame;
            if (!game.isFinished()) {
              game.activeSeat = game.activeSeat >= game.players.length ? 1 : game.activeSeat + 1;
            }
          }),
        ),
      }),
    });
  }
}

export { UndoFenceGame };

export const undoFenceFixtureDefinition: GameDefinitionLike = {
  gameClass: UndoFenceGame,
  gameType: 'undo-fence',
  minPlayers: 2,
  maxPlayers: 2,
};
