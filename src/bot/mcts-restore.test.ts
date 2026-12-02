import { describe, it, expect } from 'vitest';
import { Game, Player, Piece, Space, Action, sequence, actionStep, execute, loop, eachPlayer, type GameOptions } from '../engine/index.js';
import { createSnapshot } from '../engine/utils/index.js';
import { MCTSBot } from './mcts-bot.js';

// A chooseFrom with several moves, since MCTS skips cloning when there is only one move.

class ExecuteFinishGame extends Game<ExecuteFinishGame, Player> {
  roundCount!: number;

  constructor(options: GameOptions) {
    super(options);
    this.roundCount = 0;

    this.registerAction(
      Action.create('play')
        .chooseFrom('option', {
          prompt: 'Pick an option',
          choices: ['a', 'b', 'c'],
        })
        .execute((_args, ctx) => {
          (ctx.game as ExecuteFinishGame).roundCount++;
          return { success: true };
        })
    );

    this.setFlow({
      root: loop({
        maxIterations: 20,
        do: sequence(
          execute((ctx) => {
            if ((ctx.game as ExecuteFinishGame).roundCount >= 3) {
              ctx.game.finish([ctx.game.getPlayer(1)!]);
            }
          }),
          eachPlayer({
            do: actionStep({
              actions: ['play'],
              skipIf: (ctx) => ctx.game.isFinished(),
            }),
          }),
        ),
      }),
    });
  }
}

function createExecuteFinishGame() {
  const game = new ExecuteFinishGame({
    playerCount: 2,
    playerNames: ['Alice', 'Bot'],
    seed: 'test-execute-finish',
  });
  game.startFlow();
  return game;
}

describe('MCTSBot restoreGame with execute block', () => {
  it('restoreGame handles flow completing during replay', () => {
    const game = createExecuteFinishGame();
    const history: any[] = [];

    while (!game.isFinished()) {
      const flowState = game.getFlowState()!;
      if (!flowState.awaitingInput) break;
      const player = flowState.currentPlayer!;
      game.continueFlow('play', { option: 'a' }, player);
      history.push({ name: 'play', player, args: { option: 'a' } });
    }

    expect(game.isFinished()).toBe(true);
    expect(history.length).toBeGreaterThan(0);

    const snapshot = createSnapshot(game, 'execute-finish', history, 'test-execute-finish');

    const bot = new MCTSBot(
      game,
      ExecuteFinishGame,
      'execute-finish',
      2,
      { iterations: 1, playoutDepth: 1 }
    );

    const restoredGame = (bot as any).restoreGame(snapshot);
    expect(restoredGame).toBeDefined();
    expect(restoredGame.isFinished()).toBe(true);
  });

  it('restoreGame preserves direct tree mutations not recorded in action history', () => {
    class MutationGame extends Game<MutationGame, Player> {
      stash!: Space<MutationGame>;
      held!: Space<MutationGame>;
      token!: Piece<MutationGame>;

      constructor(options: GameOptions) {
        super(options);
        this.stash = this.create(Space<MutationGame>, 'stash');
        this.held = this.create(Space<MutationGame>, 'held');
        this.token = this.stash.create(Piece<MutationGame>, 'Token');

        this.registerAction(
          Action.create('noop')
            .chooseFrom('opt', { prompt: 'Pick', choices: ['a', 'b'] })
            .execute(() => ({ success: true })),
        );

        this.setFlow({
          root: loop({
            maxIterations: 20,
            do: actionStep({ actions: ['noop'], player: (ctx) => ctx.game.getPlayer(1)! }),
          }),
        });
      }
    }

    const game = new MutationGame({ playerCount: 2, playerNames: ['A', 'B'], seed: 'mut' });
    game.startFlow();

    game.token.putInto(game.held);
    expect(game.token.parent?.name).toBe('held');

    const snapshot = createSnapshot(game, 'mutation', [], 'mut');

    const bot = new MCTSBot(
      game,
      MutationGame,
      'mutation',
      2,
      { iterations: 1, playoutDepth: 1 },
    );

    const restored = (bot as any).restoreGame(snapshot) as MutationGame;
    const restoredToken = restored.getElementById(game.token.id);

    expect(restoredToken?.parent?.name).toBe('held');
  });
});
