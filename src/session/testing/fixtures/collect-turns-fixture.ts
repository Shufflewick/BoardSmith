// Two actions per turn make the only state undo is offered in; collect's putInto must survive undo of a later turn.

import {
  Game,
  Player,
  Piece,
  Space,
  Action,
  sequence,
  actionStep,
  execute,
  loop,
  type GameOptions,
} from '../../../engine/index.js';
import type { GameDefinitionLike } from '../../stateless-ops.js';

class Equipment extends Piece<CollectTurnsGame> {}
class Stash extends Space<CollectTurnsGame> {}
class Held extends Space<CollectTurnsGame> {}

class CollectTurnsGame extends Game<CollectTurnsGame, Player> {
  stash!: Stash;
  // A plain number, unlike a live element flow variable, so it survives structured cloning.
  activeSeat = 1;

  constructor(options: GameOptions) {
    super(options);

    this.stash = this.create(Stash, 'stash');
    this.stash.create(Equipment, 'Sword');
    this.stash.create(Equipment, 'Shield');
    this.stash.create(Equipment, 'Bow');
    this.stash.create(Equipment, 'Axe');

    for (const player of this.players) {
      this.create(Held, `held-${player.seat}`);
    }

    this.registerAction(
      Action.create('explore').execute((_args, ctx) => {
        const game = ctx.game as CollectTurnsGame;
        const held = game.heldFor(ctx.player.seat);
        return {
          success: true,
          followUp: {
            action: 'collect',
            args: { holderId: held.id, roomId: game.stash.id },
          },
        };
      }),
    );

    this.registerAction(
      Action.create('collect')
        .followUpArgs<{ holderId: number; roomId: number }>()
        .condition({ 'has room arg': (ctx) => ctx.args.roomId != null })
        .chooseElement('item', {
          optional: true,
          elementClass: Equipment,
          filter: (el) => el.parent === this.stash,
        })
        .execute((_args, ctx) => {
          const item = ctx.args.item as Equipment | undefined;
          if (!item) {
            return { success: true };
          }
          // Follow-up args are plain numbers, not resolved elements (ENG-05), so the holder is looked up by id.
          const held = ctx.game.getElementById(ctx.args.holderId) as Held;
          item.putInto(held);
          return { success: true };
        }),
    );

    this.registerAction(Action.create('pass').execute(() => ({ success: true })));

    // Turns rotate on activeSeat, not eachPlayer, whose live Player flow variable is not structured-cloneable.
    const activePlayer = (ctx: { game: Game }) =>
      ctx.game.getPlayer((ctx.game as CollectTurnsGame).activeSeat)!;
    this.setFlow({
      root: loop({
        maxIterations: 1000,
        do: sequence(
          // Together the two steps are one turn, so undo from the second stops at the turn's start.
          actionStep({ actions: ['explore', 'pass'], player: activePlayer, turnScope: 'restart' }),
          actionStep({ actions: ['pass'], player: activePlayer, turnScope: 'continue' }),
          execute((ctx) => {
            const game = ctx.game as CollectTurnsGame;
            game.activeSeat = game.activeSeat >= game.players.length ? 1 : game.activeSeat + 1;
          }),
        ),
      }),
    });
  }

  heldFor(seat: number): Held {
    const held = this.all(Held).find((h) => h.name === `held-${seat}`);
    if (!held) {
      throw new Error(`No held space for seat ${seat}`);
    }
    return held;
  }
}

export { CollectTurnsGame, Equipment, Stash, Held };

export const collectTurnsFixtureDefinition: GameDefinitionLike = {
  gameClass: CollectTurnsGame,
  gameType: 'collect-turns',
  minPlayers: 2,
  maxPlayers: 4,
};
