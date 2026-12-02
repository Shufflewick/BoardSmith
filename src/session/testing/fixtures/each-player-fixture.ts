import {
  Game,
  Player,
  Action,
  actionStep,
  loop,
  eachPlayer,
  type GameOptions,
} from '../../../engine/index.js';
import type { GameDefinitionLike } from '../../stateless-ops.js';

class EachPlayerGame extends Game<EachPlayerGame, Player> {
  constructor(options: GameOptions) {
    super(options);

    this.registerAction(Action.create('pass').execute(() => ({ success: true })));

    this.setFlow({
      root: loop({
        maxIterations: 100,
        do: eachPlayer({
          // At a one-seat table eachPlayer re-prompts the same seat every iteration, and each of those is its own turn.
          do: actionStep({ actions: ['pass'], turnScope: 'restart' }),
        }),
      }),
    });
  }
}

export { EachPlayerGame };

export const eachPlayerFixtureDefinition: GameDefinitionLike = {
  gameClass: EachPlayerGame,
  gameType: 'each-player',
  minPlayers: 2,
  maxPlayers: 4,
};
