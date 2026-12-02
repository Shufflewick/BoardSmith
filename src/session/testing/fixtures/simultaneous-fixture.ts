import {
  Game,
  Player,
  Action,
  simultaneousActionStep,
  type GameOptions,
} from '../../../engine/index.js';
import type { GameDefinitionLike } from '../../stateless-ops.js';

class CommitPlayer extends Player<CommitGame, CommitPlayer> {
  committed = false;
}

class CommitGame extends Game<CommitGame, CommitPlayer> {
  static PlayerClass = CommitPlayer;

  // Starts closed so a test can have every seat committed while allDone still reports false.
  roundClosed = false;

  constructor(options: GameOptions) {
    super(options);

    this.registerAction(
      Action.create('commit')
        .condition({
          'has not committed yet': (ctx) => !(ctx.player as CommitPlayer).committed,
        })
        .execute((_args, ctx) => {
          (ctx.player as CommitPlayer).committed = true;
          return { success: true };
        }),
    );

    this.registerAction(
      Action.create('endGame').execute((_args, ctx) => {
        ctx.game.finish();
        return { success: true };
      }),
    );

    this.registerAction(
      Action.create('lockCommit')
        .notUndoable()
        .condition({
          'has not committed yet': (ctx) => !(ctx.player as CommitPlayer).committed,
        })
        .execute((_args, ctx) => {
          (ctx.player as CommitPlayer).committed = true;
          return { success: true };
        }),
    );

    this.setFlow({
      root: simultaneousActionStep({
        name: 'commit-step',
        players: () => this.players,
        actions: ['commit', 'endGame', 'lockCommit'],
        playerDone: (_ctx, p) => (p as CommitPlayer).committed,
        allDone: () => this.roundClosed,
      }),
    });
  }
}

export { CommitGame, CommitPlayer };

export const simultaneousFixtureDefinition: GameDefinitionLike = {
  gameClass: CommitGame,
  gameType: 'simultaneous',
  minPlayers: 2,
  maxPlayers: 4,
};
