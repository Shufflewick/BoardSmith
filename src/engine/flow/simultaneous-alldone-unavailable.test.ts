import { describe, it, expect } from 'vitest';
import { Game, Player, Action, FlowEngine, type FlowDefinition, simultaneousActionStep, sequence, execute } from '../index.js';

describe('BUG 7 / simultaneousActionStep: allDone is authoritative on an empty awaiting set', () => {
  class DepletedPlayer extends Player<DepletedGame, DepletedPlayer> {
    handSize = 0;
    committed = false;
  }

  class DepletedGame extends Game<DepletedGame, DepletedPlayer> {
    static PlayerClass = DepletedPlayer;
    advanced = false;
  }

  function buildGame(handSizes: [number, number]): DepletedGame {
    const game = new DepletedGame({ playerCount: 2, seed: 't' });
    game.players.forEach((player, i) => {
      player.handSize = handSizes[i]!;
    });

    game.registerAction(
      Action.create('commit')
        .condition({
          'has at least two cards in hand': (ctx) => (ctx.player as DepletedPlayer).handSize >= 2,
        })
        .execute((_args, ctx) => {
          const player = ctx.player as DepletedPlayer;
          player.handSize -= 2;
          player.committed = true;
          return { success: true };
        }),
    );

    return game;
  }

  function buildEngine(game: DepletedGame): FlowEngine<DepletedGame> {
    const flow: FlowDefinition = {
      root: sequence(
        simultaneousActionStep({
          name: 'plan',
          actions: ['commit'],
          allDone: () => game.players.every((p) => p.committed),
        }),
        execute(() => {
          game.advanced = true;
        }),
      ),
    };
    return new FlowEngine(game, flow);
  }

  it('stays awaiting when NO seat can act and allDone returns false, instead of force-advancing', () => {
    const game = buildGame([1, 1]);
    const state = buildEngine(game).start();

    expect(state.awaitingInput).toBe(true);
    expect(state.complete).toBe(false);
    expect(state.awaitingPlayers ?? []).toHaveLength(0);
    expect(game.advanced).toBe(false);
  });

  it('completes normally once allDone is satisfied, even with an empty awaiting set', () => {
    const game = buildGame([1, 1]);
    game.players.forEach((p) => {
      p.committed = true;
    });

    const state = buildEngine(game).start();

    expect(state.awaitingInput).toBe(false);
    expect(state.complete).toBe(true);
    expect(game.advanced).toBe(true);
  });

  it('still auto-completes an empty awaiting set when the step declares no allDone at all', () => {
    const game = buildGame([1, 1]);
    const flow: FlowDefinition = {
      root: sequence(
        simultaneousActionStep({ name: 'plan', actions: ['commit'] }),
        execute(() => {
          game.advanced = true;
        }),
      ),
    };

    const state = new FlowEngine(game, flow).start();

    expect(state.awaitingInput).toBe(false);
    expect(state.complete).toBe(true);
    expect(game.advanced).toBe(true);
  });

  it('holds the step open for the depleted seat while an eligible seat can still act', () => {
    const game = buildGame([2, 1]);
    const engine = buildEngine(game);

    const start = engine.start();
    expect(start.awaitingPlayers).toHaveLength(1);
    expect(start.awaitingPlayers?.[0]?.playerIndex).toBe(1);

    const after = engine.resume('commit', {}, 1);
    expect(after.awaitingInput).toBe(true);
    expect(after.complete).toBe(false);
    expect(game.advanced).toBe(false);
  });
});
