import { describe, it, expect } from 'vitest';
import {
  Game,
  Player,
  Piece,
  Space,
  Action,
  simultaneousActionStep,
  type GameOptions,
} from '../engine/index.js';
import { MCTSBot } from './mcts-bot.js';

class Mark extends Piece<PayoffMatrixGame> {
  pick!: string;
  owner!: number;
}

class PayoffMatrixGame extends Game<PayoffMatrixGame, Player> {
  board!: Space<PayoffMatrixGame>;

  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Mark]);
    this.board = this.create(Space<PayoffMatrixGame>, 'board');

    this.registerAction(
      Action.create('commit')
        .chooseFrom('pick', {
          prompt: 'Commit secretly',
          choices: (ctx) =>
            ctx.player.seat === 1 ? ['safe', 'gamble', 'dud'] : ['x', 'y', 'z'],
        })
        .execute((args, ctx) => {
          (ctx.game as PayoffMatrixGame).board.create(Mark, 'mark', {
            pick: args.pick as string,
            owner: ctx.player.seat,
          });
          return { success: true };
        })
    );

    this.setFlow(
      {
        root: simultaneousActionStep({
          actions: ['commit'],
          playerDone: (ctx, player) =>
            (ctx.game as PayoffMatrixGame).board.all(Mark).some((m) => m.owner === player.seat),
        }),
      }
    );
  }

  override isFinished(): boolean {
    return super.isFinished() || this.board.all(Mark).length >= 2;
  }

  override getWinners(): Player[] {
    if (!this.isFinished()) return [];
    const bot = this.board.all(Mark).find((m) => m.owner === 1)?.pick;
    const opp = this.board.all(Mark).find((m) => m.owner === 2)?.pick;
    if (bot === 'gamble' && opp !== 'z') return [this.getPlayer(1)!];
    if (bot === 'safe') return [];
    return [this.getPlayer(2)!];
  }

  override isDraw(): boolean {
    return this.isFinished() && this.board.all(Mark).find((m) => m.owner === 1)?.pick === 'safe';
  }
}

// timeout: Infinity: the 2000ms default would truncate the search on a loaded machine and change the move.
function searchPayoffMatrix() {
  const game = new PayoffMatrixGame({
    playerCount: 2,
    playerNames: ['Bot', 'Opponent'],
    seed: 'payoff-matrix',
  });
  game.startFlow();

  const bot = new MCTSBot(game, PayoffMatrixGame, 'payoff-matrix', 1, {
    iterations: 600,
    playoutDepth: 4,
    seed: 'payoff-matrix',
    timeout: Infinity,
    async: false,
  });

  return (bot as unknown as {
    runSearch(): Promise<{ move: { action: string; args: Record<string, unknown> }; root: any }>;
  }).runSearch();
}

describe('MCTSBot simultaneous co-decider seat attribution', () => {
  it('attributes a co-decider node to the AWAITING opponent seat, not the bot', async () => {
    const { root } = await searchPayoffMatrix();

    expect(root.children.length).toBe(3);

    // currentPlayer is stuck at 1 for the whole simultaneous step.
    for (const child of root.children) {
      expect(child.currentPlayer).toBe(2);
    }
  });

  it('does not take a gamble the opponent can refute (opponent modeled as adversary)', async () => {
    const { move, root } = await searchPayoffMatrix();

    expect(root.children.length).toBe(3);

    expect(move.action).toBe('commit');
    expect(move.args.pick).not.toBe('gamble');
    expect(move.args.pick).toBe('safe');

    const byPick = new Map<string, number>(
      root.children.map((c: any) => [c.parentMove.args.pick as string, c.visits as number])
    );
    expect(byPick.get('safe')!).toBeGreaterThan(byPick.get('gamble')!);
  });
});
