import { describe, it, expect } from 'vitest';
import {
  Game,
  Player,
  Action,
  actionStep,
  simultaneousActionStep,
  loop,
  eachPlayer,
  execute,
  sequence,
  type GameOptions,
} from '../engine/index.js';
import { MCTSBot } from './mcts-bot.js';

class SimultaneousGame extends Game<SimultaneousGame, Player> {
  picks!: Record<number, string>;

  constructor(options: GameOptions) {
    super(options);
    this.picks = {};

    this.registerAction(
      Action.create('pick')
        .chooseFrom('choice', {
          prompt: 'Pick one',
          choices: (ctx) => {
            const game = ctx.game as SimultaneousGame;
            const taken = new Set(Object.values(game.picks));
            return ['x', 'y', 'z'].filter((c) => !taken.has(c));
          },
        })
        .execute((args, ctx) => {
          const game = ctx.game as SimultaneousGame;
          game.picks = { ...game.picks, [ctx.player.seat]: args.choice as string };
          return { success: true };
        })
    );

    this.setFlow({
      root: simultaneousActionStep({
        actions: ['pick'],
        playerDone: (ctx, player) =>
          (ctx.game as SimultaneousGame).picks[player.seat] !== undefined,
      }),
    });
  }

  override isFinished(): boolean {
    return super.isFinished() || Object.keys(this.picks).length >= this.players.length;
  }
}

function createSimultaneousGame(seed: string) {
  const game = new SimultaneousGame({
    playerCount: 2,
    playerNames: ['Bot', 'Opponent'],
    seed,
  });
  game.startFlow();
  return game;
}

describe('MCTS undo restores flow-bookkeeping (v4.8-MCTS-UNDO)', () => {
  it('a re-expansion after undo is not wrongly rejected because a co-decider stayed "completed"', () => {
    const game = createSimultaneousGame('undo-bookkeeping-1');
    const bot: any = new MCTSBot(
      game,
      SimultaneousGame,
      'simultaneous',
      1,
      { iterations: 1, playoutDepth: 0, seed: 'undo-bookkeeping-1', async: false, usePNS: false, useRAVE: false },
    );

    // Set up as runSearch() does, but drive EXPAND/BACKPROPAGATE directly so the test is deterministic.
    bot.rootSnapshot = bot.captureSnapshot();
    bot.searchGame = bot.restoreGame(bot.rootSnapshot);

    const rootFlowState = bot.searchGame.getFlowState();
    const root = bot.createNode(
      rootFlowState,
      null,
      null,
      [
        { action: 'pick', args: { choice: 'x' } },
        { action: 'pick', args: { choice: 'y' } },
        { action: 'pick', args: { choice: 'z' } },
      ],
      bot.playerIndex,
      false,
    );

    const child = bot.expandIncremental(root, true);
    expect((bot.searchGame as SimultaneousGame).picks[1]).toBe('x');
    const seat1AfterPick = child.flowState.awaitingPlayers.find((p: any) => p.playerIndex === 1);
    expect(seat1AfterPick.completed).toBe(true);

    bot.backpropagate(child, () => 0.5, [], []);
    bot.selectWithPath(root);

    const child2 = bot.expandIncremental(root, true);

    expect(child2.flowState.actionError).toBeUndefined();
    expect((bot.searchGame as SimultaneousGame).picks[1]).toBe('y');
  });

  it('a re-expansion after undo is not wrongly rejected because game.finish() left phase/winners set', () => {
    class FinishGame extends Game<FinishGame, Player> {
      constructor(options: GameOptions) {
        super(options);

        this.registerAction(
          Action.create('play')
            .chooseFrom('option', { prompt: 'Pick', choices: ['a', 'b', 'c'] })
            .execute((_args, ctx) => {
              ctx.game.finish([ctx.game.getPlayer(1)!]);
              return { success: true };
            })
        );

        this.setFlow({
          root: loop({
            maxIterations: 5,
            do: sequence(
              execute((ctx) => {
                // no-op execute so the loop has more than one node
              }),
              eachPlayer({
                do: actionStep({ actions: ['play'], skipIf: (ctx) => ctx.game.isFinished() }),
              }),
            ),
          }),
        });
      }
    }

    const game = new FinishGame({ playerCount: 2, playerNames: ['A', 'B'], seed: 'undo-finish-1' });
    game.startFlow();

    const bot: any = new MCTSBot(
      game,
      FinishGame,
      'finish-game',
      1,
      { iterations: 1, playoutDepth: 0, seed: 'undo-finish-1', async: false, usePNS: false, useRAVE: false },
    );

    bot.rootSnapshot = bot.captureSnapshot();
    bot.searchGame = bot.restoreGame(bot.rootSnapshot);

    const rootFlowState = bot.searchGame.getFlowState();
    const root = bot.createNode(
      rootFlowState,
      null,
      null,
      [
        { action: 'play', args: { option: 'a' } },
        { action: 'play', args: { option: 'b' } },
        { action: 'play', args: { option: 'c' } },
      ],
      bot.playerIndex,
      false,
    );

    const child = bot.expandIncremental(root, true);
    expect(child.flowState.complete).toBe(true);
    expect((bot.searchGame as FinishGame).isFinished()).toBe(true);
    expect((bot.searchGame as any).settings.winners).toEqual([1]);

    bot.backpropagate(child, () => 1, [], []);
    bot.selectWithPath(root);

    expect((bot.searchGame as FinishGame).isFinished()).toBe(false);
    expect((bot.searchGame as any).settings.winners).toBeUndefined();

    const child2 = bot.expandIncremental(root, true);
    expect(child2.flowState.complete).toBe(true);
    expect((bot.searchGame as FinishGame).isFinished()).toBe(true);
  });
});
