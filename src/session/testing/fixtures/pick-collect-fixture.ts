/**
 * A pick-by-pick action of three picks, which exist only in the seat's pending
 * state until the last pick, `done`, completes the action. `execute` moves the
 * two tokens picked into the hand and records the picks it received in
 * `collected`. Used by the authoritative restore tests (F42) and the
 * SnapshotSessionHost pending-selection restore tests (#320).
 *
 * Player 1 keeps the turn (`repeatUntil: () => false`), so undo stays
 * available after a completed collect.
 */
import {
  Game,
  Player,
  Piece,
  Space,
  Action,
  actionStep,
  type GameOptions,
} from '../../../engine/index.js';
import type { GameDefinitionLike } from '../../stateless-ops.js';

export class Token extends Piece<PickCollectGame> {}
class Stash extends Space<PickCollectGame> {}
class Hand extends Space<PickCollectGame> {}

export class PickCollectGame extends Game<PickCollectGame, Player> {
  stash!: Stash;
  hand!: Hand;
  /** The picks the last completed `collect` was handed, in order. */
  collected: unknown = null;

  constructor(options: GameOptions) {
    super(options);

    this.stash = this.create(Stash, 'stash');
    this.hand = this.create(Hand, 'hand');
    this.stash.create(Token, 'p1');
    this.stash.create(Token, 'p2');
    this.stash.create(Token, 'p3');

    const takeToken = (name: string) => this.stash.all(Token).find((t) => t.name === name)?.putInto(this.hand);
    this.registerAction(
      Action.create('collect')
        .chooseFrom('first', { choices: ['p1', 'p2', 'p3'] })
        .chooseFrom('second', { choices: ['p1', 'p2', 'p3'] })
        .chooseFrom('done', { choices: ['stop'] })
        .execute((args, ctx) => {
          takeToken(args.first);
          takeToken(args.second);
          (ctx.game as PickCollectGame).collected = [args.first, args.second, args.done];
          return { success: true };
        }),
    );

    this.setFlow({
      root: actionStep({
        actions: ['collect'],
        player: (ctx) => ctx.game.getPlayer(1)!,
        repeatUntil: () => false,
        maxMoves: 10,
      }),
    });
  }
}

export const pickCollectDefinition: GameDefinitionLike = {
  gameClass: PickCollectGame,
  gameType: 'collect',
  minPlayers: 1,
  maxPlayers: 2,
};
