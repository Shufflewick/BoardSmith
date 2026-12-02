// Seat 2 acts alone in step A and first in step B, so only a per-step window keeps its undo out of step A.

import {
  Game,
  Player,
  Action,
  sequence,
  simultaneousActionStep,
  type GameOptions,
} from '../../../engine/index.js';
import type { GameDefinitionLike } from '../../stateless-ops.js';

class CrossPhasePlayer extends Player<CrossPhaseGame, CrossPhasePlayer> {
  committedA = false;
  committedB = false;
}

class CrossPhaseGame extends Game<CrossPhaseGame, CrossPhasePlayer> {
  static PlayerClass = CrossPhasePlayer;

  constructor(options: GameOptions) {
    super(options);

    this.registerAction(
      Action.create('commitA')
        .condition({ 'has not committed A yet': (ctx) => !(ctx.player as CrossPhasePlayer).committedA })
        .execute((_args, ctx) => {
          (ctx.player as CrossPhasePlayer).committedA = true;
          return { success: true };
        }),
    );

    this.registerAction(
      Action.create('commitB')
        .condition({ 'has not committed B yet': (ctx) => !(ctx.player as CrossPhasePlayer).committedB })
        .execute((_args, ctx) => {
          (ctx.player as CrossPhasePlayer).committedB = true;
          return { success: true };
        }),
    );

    this.setFlow({
      root: sequence(
        simultaneousActionStep({
          name: 'step-a',
          players: () => this.players.filter((p) => p.seat === 2),
          actions: ['commitA'],
          playerDone: (_ctx, p) => (p as CrossPhasePlayer).committedA,
        }),
        simultaneousActionStep({
          name: 'step-b',
          players: () => this.players,
          actions: ['commitB'],
          playerDone: (_ctx, p) => (p as CrossPhasePlayer).committedB,
        }),
      ),
    });
  }
}

export { CrossPhaseGame, CrossPhasePlayer };

export const crossPhaseFixtureDefinition: GameDefinitionLike = {
  gameClass: CrossPhaseGame,
  gameType: 'simultaneous-cross-phase',
  minPlayers: 2,
  maxPlayers: 2,
};
