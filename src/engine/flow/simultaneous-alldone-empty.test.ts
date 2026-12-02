import { describe, it, expect } from 'vitest';
import { CommitGame } from '../../session/testing/fixtures/simultaneous-fixture.js';
import { Game, Player, Action, FlowEngine, type FlowDefinition, simultaneousActionStep } from '../index.js';

describe('SIM-03 / D21: allDone-on-empty awaitingPlayers', () => {
  it('a resume with no eligible actor (all seats completed, allDone false) completes cleanly instead of throwing', () => {
    const game = new CommitGame({ playerCount: 2, seed: 't' });
    game.startFlow();

    const first = game.continueFlow('commit', {}, 1);
    expect(first.awaitingInput).toBe(true);
    const second = game.continueFlow('commit', {}, 2);
    expect(second.awaitingInput).toBe(true);
    expect(second.awaitingPlayers?.every((p) => p.completed)).toBe(true);

    const result = game.continueFlow('commit', {});

    expect(result.awaitingInput).toBe(false);
    expect(result.complete).toBe(true);
  });

  it('sanity: a fresh step entered with nothing to await (allDone already true) completes without ever needing a resume', () => {
    const game = new CommitGame({ playerCount: 2, seed: 't' });
    for (const player of game.players) {
      (player as unknown as { committed: boolean }).committed = true;
    }
    game.roundClosed = true;

    const state = game.startFlow();

    expect(state.awaitingInput).toBe(false);
    expect(state.complete).toBe(true);
  });
});

describe('SIM-03 / D21 adversarial: variant route via auto-completed availableActions', () => {
  class VariantPlayer extends Player<VariantGame, VariantPlayer> {
    committed = false;
  }

  class VariantGame extends Game<VariantGame, VariantPlayer> {
    static PlayerClass = VariantPlayer;
    roundClosed = false;
  }

  it('all seats auto-completed via re-evaluated availableActions (no playerDone) still completes cleanly, not just the primary reproduction', () => {
    const game = new VariantGame({ playerCount: 2, seed: 't' });

    game.registerAction(
      Action.create('commit')
        .condition({
          'has not committed yet': (ctx) => !(ctx.player as VariantPlayer).committed,
        })
        .execute((_args, ctx) => {
          (ctx.player as VariantPlayer).committed = true;
          return { success: true };
        }),
    );

    const flow: FlowDefinition = {
      root: simultaneousActionStep({
        actions: ['commit'],
        allDone: () => game.roundClosed,
      }),
    };

    const engine = new FlowEngine(game, flow);
    const start = engine.start();
    expect(start.awaitingPlayers).toHaveLength(2);

    const afterSeat1 = engine.resume('commit', {}, 1);
    expect(afterSeat1.awaitingInput).toBe(true);
    const afterSeat2 = engine.resume('commit', {}, 2);
    expect(afterSeat2.awaitingInput).toBe(true);
    expect(afterSeat2.awaitingPlayers?.every((p) => p.completed)).toBe(true);

    const result = engine.resume('commit', {});
    expect(result.awaitingInput).toBe(false);
    expect(result.complete).toBe(true);
  });
});
