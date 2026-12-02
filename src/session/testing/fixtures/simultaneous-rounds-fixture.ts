import {
  Game,
  Player,
  Action,
  simultaneousActionStep,
  sequence,
  execute,
  loop,
  type GameOptions,
} from '../../../engine/index.js';
import type { GameDefinitionLike } from '../../stateless-ops.js';

export const TOTAL_ROUNDS = 3;

class RoundCommitPlayer extends Player<SimultaneousRoundsGame, RoundCommitPlayer> {
  committed = false;
}

class SimultaneousRoundsGame extends Game<SimultaneousRoundsGame, RoundCommitPlayer> {
  static PlayerClass = RoundCommitPlayer;

  round = 1;

  constructor(options: GameOptions) {
    super(options);

    // No condition guard on purpose: an author's guard would hide the engine's missing round protection.
    this.registerAction(
      Action.create('commit').execute((_args, ctx) => {
        (ctx.player as RoundCommitPlayer).committed = true;
        return { success: true };
      }),
    );

    this.setFlow({
      root: sequence(
        loop({
          name: 'rounds',
          maxIterations: TOTAL_ROUNDS,
          while: () => this.round <= TOTAL_ROUNDS,
          do: sequence(
            execute(() => {
              for (const player of this.players) {
                player.committed = false;
              }
            }),
            simultaneousActionStep({
              name: 'commit-step',
              players: () => this.players,
              actions: ['commit'],
              playerDone: (_ctx, p) => (p as RoundCommitPlayer).committed,
            }),
            execute(() => {
              this.round += 1;
            }),
          ),
        }),
        execute(() => {
          this.finish();
        }),
      ),
    });
  }
}

export { SimultaneousRoundsGame, RoundCommitPlayer };

export const simultaneousRoundsFixtureDefinition: GameDefinitionLike = {
  gameClass: SimultaneousRoundsGame,
  gameType: 'simultaneous-rounds',
  minPlayers: 2,
  maxPlayers: 4,
};
