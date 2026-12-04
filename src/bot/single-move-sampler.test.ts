import { describe, it, expect } from 'vitest';
import { Game, Player, Piece, Space, Action, actionStep, type GameOptions } from '../engine/index.js';
import { MCTSBot } from './mcts-bot.js';
import type { DeterminizeSampler } from './types.js';

class Card extends Piece<PeekGame> {
  rank = 0;
}

class PeekGame extends Game<PeekGame, Player> {
  constructor(options: GameOptions & { opponentRank: number }) {
    super(options);
    this.registerElements([Card, Space]);
    for (const player of this.players) {
      const hand = this.create(Space<PeekGame>, `hand-${player.seat}`);
      hand.player = player;
      hand.contentsVisibleToOwner();
    }
    this.hand(2).create(Card, 'held', { rank: options.opponentRank });

    this.registerAction(
      Action.create('pass').execute((_args, ctx) => {
        ctx.game.finish([ctx.game.getPlayer(2)!]);
        return { success: true };
      }),
    );
    this.registerAction(
      Action.create('peek')
        .condition({ 'the opponent holds a 3': (ctx) => (ctx.game as PeekGame).hand(2).first(Card)!.rank === 3 })
        .execute((_args, ctx) => {
          ctx.game.finish([ctx.game.getPlayer(1)!]);
          return { success: true };
        }),
    );
    this.setFlow({ root: actionStep({ actions: ['pass', 'peek'], player: (ctx) => ctx.game.getPlayer(1)! }) });
  }

  hand(seat: number): Space<PeekGame> {
    return this.first(Space<PeekGame>, `hand-${seat}`)!;
  }
}

const supposeAFour: DeterminizeSampler = (sandbox) => {
  for (const card of (sandbox as PeekGame).hand(2).all(Card)) {
    if (card.isAttributeRedacted('rank')) card.rank = 4;
  }
};

async function playWithStats(opponentRank: number) {
  const game = new PeekGame({ playerCount: 2, seed: 'peek', elementIdKey: '0000000000001930', opponentRank });
  game.startFlow();
  const bot = new MCTSBot(
    game, PeekGame, 'peek', 1,
    { iterations: 40, playoutDepth: 1, seed: 'peek', async: false, timeout: Infinity },
    { determinize: supposeAFour },
  );
  return bot.playWithStats();
}

describe('#1930 a seat with one legal move under a determinize sampler', () => {
  it('plays the move without a search when the real game offers the seat only that move', async () => {
    const { move, stats } = await playWithStats(4);
    expect(move).toEqual({ action: 'pass', args: {} });
    expect(stats).toEqual([]);
  });

  it('still searches when a sampled world shows one move but the real game offers the seat more', async () => {
    const { move, stats } = await playWithStats(3);
    expect(move).toEqual({ action: 'pass', args: {} });
    expect(stats).toHaveLength(1);
    expect(stats[0].visits).toBeGreaterThan(0);
  });
});
