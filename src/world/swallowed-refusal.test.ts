import { describe, expect, it } from 'vitest';
import { Game, Player, Space, type GameOptions } from '../engine/index.js';
import { worldAction, type WorldDefinition } from './index.js';
import { createTestWorld } from '../testing/test-world.js';
import { leaveNothing } from './departure.test-helper.js';

class Room extends Space<PeekWorld> {
  visits = '';
}

class PeekWorld extends Game<PeekWorld, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Room]);
  }
}

const roomOf = (seat: number): string => `room:${seat}`;

const peek = worldAction<PeekWorld>('peek')
  .prompt('Peek next door')
  .needs((ctx) => [roomOf(ctx.player.seat)])
  .execute((_args, ctx) => {
    try {
      ctx.world.partition(roomOf(ctx.player.seat === 1 ? 2 : 1));
    } catch {
      // The pattern under test: the rules treat the refusal as control flow.
    }
    const own = ctx.world.partition(roomOf(ctx.player.seat)) as Room;
    own.visits += '*';
  });

const shout = worldAction<PeekWorld>('shout')
  .prompt('Shout next door')
  .needs((ctx) => [roomOf(ctx.player.seat)])
  .execute((_args, ctx) => {
    try {
      ctx.world.emit(roomOf(ctx.player.seat === 1 ? 2 : 1), { shout: true });
    } catch {
      // The pattern under test: the rules treat the refusal as control flow.
    }
    const own = ctx.world.partition(roomOf(ctx.player.seat)) as Room;
    own.visits += '*';
  });

function peekBundle() {
  const world: WorldDefinition = {
    maxPlayers: 2,
    actions: [peek, shout, leaveNothing],
    vacate: 'leave',
    view: (seat: number) => [roomOf(seat)],
    genesis: (game: Game) => ({
      [roomOf(1)]: game.create(Room, 'room-1'),
      [roomOf(2)]: game.create(Room, 'room-2'),
    }),
  } as WorldDefinition;
  return { gameClass: PeekWorld, gameType: 'peek-world', displayName: 'Peek World', world };
}

describe('a refusal the rules caught still refuses the command', () => {
  it('refuses with undeclared-partition and leaves the world unchanged', async () => {
    const world = await createTestWorld({ definition: peekBundle() });

    await expect(world.take(1, 'peek')).rejects.toMatchObject({ code: 'undeclared-partition' });

    const state = JSON.stringify((await world.getPlayerView(1)).state);
    expect(state).not.toContain('*');
    await world.close();
  });

  it('refuses a swallowed emit in an undeclared partition the same way (#933)', async () => {
    const world = await createTestWorld({ definition: peekBundle() });

    await expect(world.take(1, 'shout')).rejects.toMatchObject({ code: 'undeclared-partition' });

    const state = JSON.stringify((await world.getPlayerView(1)).state);
    expect(state).not.toContain('*');
    await world.close();
  });
});
