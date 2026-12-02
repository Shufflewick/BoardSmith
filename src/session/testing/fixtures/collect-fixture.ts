import {
  Game,
  Player,
  Piece,
  Space,
  Action,
  actionStep,
  loop,
  type GameOptions,
} from '../../../engine/index.js';
import type { GameDefinitionLike } from '../../stateless-ops.js';

class Equipment extends Piece<CollectGame> {}

class Stash extends Space<CollectGame> {}

class Held extends Space<CollectGame> {}

class Room extends Space<CollectGame> {
  stash!: Stash;
}

class CollectGame extends Game<CollectGame, Player> {
  room!: Room;
  held!: Held;

  constructor(options: GameOptions) {
    super(options);

    this.room = this.create(Room, 'room');
    this.room.stash = this.room.create(Stash, 'stash');
    this.room.stash.create(Equipment, 'Sword');
    this.room.stash.create(Equipment, 'Shield');
    this.room.stash.create(Equipment, 'Bow');

    this.held = this.create(Held, 'held');

    this.registerAction(
      Action.create('explore').execute(() => ({
        success: true,
        followUp: {
          action: 'collect',
          args: { holderId: this.held.id, roomId: this.room.id },
        },
      })),
    );

    this.registerAction(
      Action.create('collect')
        .followUpArgs<{ holderId: number; roomId: number }>()
        .condition({ 'has room arg': (ctx) => ctx.args.roomId != null })
        .chooseElement('item', {
          optional: true,
          elementClass: Equipment,
          filter: (el) => el.parent === this.room.stash,
        })
        .execute((_args, ctx) => {
          const item = ctx.args.item as Equipment | undefined;
          if (!item) {
            return { success: true };
          }

          // Follow-up args are plain numbers that resolveArgs no longer turns into elements, so resolve them by id.
          const held = ctx.game.getElementById(ctx.args.holderId) as Held;
          const room = ctx.game.getElementById(ctx.args.roomId) as Room;
          item.putInto(held);

          if (room.stash.all(Equipment).length > 0) {
            return {
              success: true,
              followUp: {
                action: 'collect',
                args: { holderId: held.id, roomId: room.id },
              },
            };
          }

          return { success: true };
        }),
    );

    this.setFlow({
      root: loop({
        maxIterations: 1000,
        do: actionStep({
          actions: ['explore'],
          player: (ctx) => ctx.game.getPlayer(1)!,
          turnScope: 'restart',
        }),
      }),
    });
  }
}

export { CollectGame, Equipment, Stash, Held, Room };

export const collectFixtureDefinition: GameDefinitionLike = {
  gameClass: CollectGame,
  gameType: 'collect',
  minPlayers: 1,
  maxPlayers: 4,
};
