import { describe, it, expect } from 'vitest';
import { Game, Player, Action, FlowEngine, simultaneousActionStep } from '../index.js';

class OrderPlayer extends Player<OrderGame, OrderPlayer> {
  ready: boolean = true;
  order?: string;
}

class OrderGame extends Game<OrderGame, OrderPlayer> {
  static PlayerClass = OrderPlayer;
}

const registerOrderAction = (game: OrderGame) => {
  game.registerAction(
    Action.create<OrderGame>('submitOrder')
      .condition({ 'is ready': (ctx) => (ctx.player as OrderPlayer).ready })
      .execute((_args, ctx) => {
        (ctx.player as OrderPlayer).order = 'given';
        return { success: true };
      })
  );
};

const orderStep = (allDone?: (ctx: { game: OrderGame }) => boolean) =>
  simultaneousActionStep({
    name: 'orders',
    actions: ['submitOrder'],
    playerDone: (_ctx, player) => (player as OrderPlayer).order !== undefined,
    ...(allDone ? { allDone: allDone as never } : {}),
  });

describe('simultaneousActionStep default allDone', () => {
  it('silently skips a seat that had no legal move when the step opened', () => {
    const game = new OrderGame({ playerCount: 3, seed: 'trap' });
    registerOrderAction(game);
    game.getPlayerOrThrow(2).ready = false;

    const engine = new FlowEngine(game, { root: orderStep() });
    engine.start();

    expect(
      engine.getState().awaitingPlayers?.map(p => p.playerIndex),
      'seat 2 was never added to the awaiting set'
    ).toEqual([1, 3]);

    engine.resume('submitOrder', {}, 1);
    const state = engine.resume('submitOrder', {}, 3);

    expect(state.awaitingInput).toBe(false);
    expect(game.getPlayerOrThrow(2).order).toBeUndefined();
  });

  it('an explicit allDone turns the silent skip into a visible stall', () => {
    const game = new OrderGame({ playerCount: 3, seed: 'trap' });
    registerOrderAction(game);
    game.getPlayerOrThrow(2).ready = false;

    const engine = new FlowEngine(
      game,
      { root: orderStep(ctx => ctx.game.all(OrderPlayer).every(p => p.order !== undefined)) }
    );
    engine.start();

    engine.resume('submitOrder', {}, 1);
    const afterEligible = engine.resume('submitOrder', {}, 3);

    expect(afterEligible.awaitingInput).toBe(true);

    game.getPlayerOrThrow(2).ready = true;
    const rejected = engine.resume('submitOrder', {}, 2);

    expect(rejected.actionError).toBe('Player 2 is not awaiting action');
    expect(game.getPlayerOrThrow(2).order).toBeUndefined();
  });

  it('a seat another seat unblocks is admitted in the same entry (#1551)', () => {
    const game = new OrderGame({ playerCount: 3, seed: 'trap' });
    game.registerAction(
      Action.create<OrderGame>('submitOrder')
        .condition({
          'is unblocked': (ctx) =>
            ctx.player.seat !== 2 || ctx.game.getPlayerOrThrow(1).order !== undefined,
        })
        .execute((_args, ctx) => {
          (ctx.player as OrderPlayer).order = 'given';
          return { success: true };
        })
    );

    const engine = new FlowEngine(game, { root: orderStep() });

    engine.start();
    expect(engine.getState().awaitingPlayers?.map(p => p.playerIndex)).toEqual([1, 3]);

    const afterSeat1 = engine.resume('submitOrder', {}, 1);
    expect(afterSeat1.awaitingPlayers?.map(p => p.playerIndex)).toEqual([1, 3, 2]);

    engine.resume('submitOrder', {}, 3);
    const done = engine.resume('submitOrder', {}, 2);
    expect(game.getPlayerOrThrow(2).order).toBe('given');
    expect(done.awaitingInput).toBe(false);
  });
});
