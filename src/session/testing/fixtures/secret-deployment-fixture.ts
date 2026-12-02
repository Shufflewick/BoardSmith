// Whatever seat 1 does with placePack or burnPack, seat 2 and a spectator must receive the same, or seat 2 can count its secret actions (#449).

import {
  Game,
  Player,
  Action,
  sequence,
  simultaneousActionStep,
  actionStep,
  type GameOptions,
} from '../../../engine/index.js';
import type { GameDefinitionLike } from '../../stateless-ops.js';

class SecretDeploymentPlayer extends Player<SecretDeploymentGame, SecretDeploymentPlayer> {
  static override visibleAttributes = ['isDone'];
  packs = 0;
  isDone = false;
}

class SecretDeploymentGame extends Game<SecretDeploymentGame, SecretDeploymentPlayer> {
  static override PlayerClass = SecretDeploymentPlayer;

  constructor(options: GameOptions) {
    super(options);

    const notDone = { 'has not declared done': (ctx: { player: Player }) => !(ctx.player as SecretDeploymentPlayer).isDone };

    this.registerAction(
      Action.create('placePack')
        .condition(notDone)
        .execute((_args, ctx) => {
          const player = ctx.player as SecretDeploymentPlayer;
          player.packs += 1;
          this.animateTo(player, 'packPlaced', { packs: player.packs });
          return { success: true };
        }),
    );
    this.registerAction(
      Action.create('signal')
        .condition(notDone)
        .execute((_args, ctx) => {
          this.animate('signal', { seat: ctx.player.seat });
          return { success: true };
        }),
    );
    this.registerAction(
      Action.create('burnPack')
        .condition(notDone)
        .notUndoable()
        .execute((_args, ctx) => {
          (ctx.player as SecretDeploymentPlayer).packs += 1;
          return { success: true };
        }),
    );
    this.registerAction(
      Action.create('done')
        .condition(notDone)
        .execute((_args, ctx) => {
          (ctx.player as SecretDeploymentPlayer).isDone = true;
          return { success: true };
        }),
    );
    this.registerAction(Action.create('battle').execute(() => ({ success: true })));

    this.setFlow({
      root: sequence(
        simultaneousActionStep({
          name: 'deploy',
          players: () => this.players,
          actions: ['placePack', 'burnPack', 'signal', 'done'],
          playerDone: (_ctx, p) => (p as SecretDeploymentPlayer).isDone,
        }),
        actionStep({ name: 'battle', actions: ['battle'], player: (ctx) => ctx.game.getPlayer(1)! }),
      ),
    });
  }
}

export { SecretDeploymentGame, SecretDeploymentPlayer };

export const secretDeploymentDefinition: GameDefinitionLike = {
  gameClass: SecretDeploymentGame,
  gameType: 'secret-deployment',
  minPlayers: 2,
  maxPlayers: 2,
};
