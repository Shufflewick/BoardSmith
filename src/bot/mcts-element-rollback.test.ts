import { describe, it, expect } from 'vitest';
import { Game, Player, Piece, Space, Action, loop, actionStep, type GameOptions } from '../engine/index.js';
import { createSnapshot } from '../engine/utils/index.js';
import { MCTSBot } from './mcts-bot.js';

class DrawGame extends Game<DrawGame, Player> {
  deck!: Space<DrawGame>;
  handA!: Space<DrawGame>;

  constructor(options: GameOptions) {
    super(options);
    this.deck = this.create(Space<DrawGame>, 'deck');
    this.handA = this.create(Space<DrawGame>, 'handA');
    for (let i = 0; i < 3; i++) {
      this.deck.create(Piece<DrawGame>, `card${i}`);
    }

    this.registerAction(
      Action.create<DrawGame>('draw')
        .chooseFrom('card', {
          prompt: 'Draw a card',
          choices: (ctx: any) => (ctx.game as DrawGame).deck.all(Piece),
        })
        .execute((args, ctx) => {
          const card = args.card as Piece<DrawGame>;
          card.putInto((ctx.game as DrawGame).handA);
          return { success: true };
        }),
    );

    this.setFlow({
      root: loop({
        maxIterations: 20,
        do: actionStep({ actions: ['draw'], player: (ctx) => ctx.game.getPlayer(1)! }),
      }),
    });
  }
}

function createDrawGame(): DrawGame {
  const game = new DrawGame({ playerCount: 2, playerNames: ['A', 'B'], seed: 'draw' });
  game.startFlow();
  return game;
}

describe('MCTS element-tree rollback (F-01)', () => {
  it('rolls searchGame back to root for the step after EXPAND + BACKPROPAGATE (element move undone)', () => {
    const game = createDrawGame();
    expect(game.deck.all(Piece).length).toBe(3);
    expect(game.handA.all(Piece).length).toBe(0);

    const bot = new MCTSBot(game, DrawGame, 'draw', 1, {
      iterations: 1,
      playoutDepth: 0,
      async: false,
    });

    const b = bot as any;
    b.rootSnapshot = b.captureSnapshot();
    b.searchGame = b.restoreGame(b.rootSnapshot);

    const flowState = b.searchGame.getFlowState();
    const { moves } = b.movesFor(b.searchGame, flowState, b.playerIndex, { sample: false });
    expect(moves.length).toBe(3);

    const root = b.createNode(flowState, null, null, moves, b.playerIndex, false);

    const { leaf, onTurn } = b.selectWithPath(root);
    const child = b.expandIncremental(leaf, onTurn);

    expect((b.searchGame as DrawGame).handA.all(Piece).length).toBe(1);

    b.backpropagate(child, () => 0.5, [], []);
    b.selectWithPath(root);

    const restored = b.searchGame as DrawGame;
    expect(restored.handA.all(Piece).length).toBe(0);
    expect(restored.deck.all(Piece).length).toBe(3);
  });

  it('full search over a draw game returns legal moves without corrupting state', async () => {
    const game = createDrawGame();
    const bot = new MCTSBot(game, DrawGame, 'draw', 1, {
      iterations: 40,
      playoutDepth: 4,
      async: false,
    });

    const move = (await bot.play())!;
    expect(move.action).toBe('draw');
    expect(game.deck.all(Piece).length).toBe(3);
    expect(game.handA.all(Piece).length).toBe(0);
  });
});
