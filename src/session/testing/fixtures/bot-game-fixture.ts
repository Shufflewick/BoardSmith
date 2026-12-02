// move offers two directions because MCTS skips its search when only one move is available.

import { Game, Player, Action, actionStep, loop, type GameOptions } from '../../../engine/index.js';
import type { BotStrategy } from '../../../bot/types.js';
import type { GameDefinitionLike } from '../../stateless-ops.js';

export class BotGame extends Game<BotGame, Player> {
  moveCount = 0;

  constructor(options: GameOptions) {
    super(options);
    this.registerAction(
      Action.create('move')
        .chooseFrom('direction', { choices: ['left', 'right'] })
        .execute(() => {
          this.moveCount++;
          this.animate('moved', { n: this.moveCount });
          return { success: true };
        }),
    );
    this.setFlow({
      root: loop({
        maxIterations: 100,
        // repeatUntil keeps one frame open across moves, since undo is frame-scoped and a fresh frame has nothing to undo.
        do: actionStep({
          actions: ['move'],
          player: (ctx) => ctx.game.getPlayer(1)!,
          repeatUntil: () => false,
          turnScope: 'restart',
        }),
      }),
    });
  }
}

const botGameBotDef: BotStrategy = {
  objectives: (_game, _playerIndex) => ({
    moves: {
      checker: (game) => Math.min(1, (game as BotGame).moveCount / 20),
      weight: 1,
    },
  }),
  hintTargetFromMove: (move) => {
    const dir = (move.args as { direction?: string }).direction;
    return dir ? { notation: dir } : undefined;
  },
};

export const botGameDef: GameDefinitionLike = {
  gameClass: BotGame,
  gameType: 'bot-game',
  minPlayers: 1,
  maxPlayers: 2,
  bot: botGameBotDef,
};

export const botGameOptions = { playerCount: 2, seed: 'bot-seed' };
