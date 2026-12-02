import {
  Game,
  Player,
  Action,
  eachPlayer,
  actionStep,
  type GameOptions,
} from '../engine/index.js';
import { MCTSBot } from './mcts-bot.js';
import type { BotConfig } from './types.js';

const PICKS = ['b1', 'b2', 'b3', 'win'] as const;

class DeclaredResultGame extends Game<DeclaredResultGame, Player> {
  pick: string | null = null;

  constructor(options: GameOptions) {
    super(options);

    this.registerAction(
      Action.create<DeclaredResultGame>('pick')
        .chooseFrom('option', { prompt: 'Pick an option', choices: [...PICKS] })
        .execute((args, ctx) => {
          (ctx.game as DeclaredResultGame).pick = String(args.option);
          return { success: true };
        }),
    );

    this.setFlow({
      root: eachPlayer({ do: actionStep({ actions: ['pick'] }) }),
    });
  }

  override isFinished(): boolean {
    return this.pick !== null;
  }

  override getWinners(): Player[] {
    if (this.pick === null) return [];
    return [this.getPlayer(this.pick === 'win' ? 1 : 2)!];
  }
}

export function newDeclaredResultGame(): DeclaredResultGame {
  const game = new DeclaredResultGame({ playerCount: 2, seed: 'declared-result' });
  game.startFlow();
  return game;
}

export function declaredResultBot(game: DeclaredResultGame, seed: string, config: Partial<BotConfig> = {}) {
  return new MCTSBot(
    game,
    DeclaredResultGame,
    'declared-result',
    1,
    { async: false, timeout: Infinity, seed, ...config },
  );
}
