// Runs far past any search horizon, so the objective is the search's only signal.
import {
  Game,
  Player,
  Action,
  loop,
  eachPlayer,
  actionStep,
  type GameOptions,
} from '../engine/index.js';
import { MCTSBot } from './mcts-bot.js';
import type { BotConfig, BotStrategy } from './types.js';

const SCORE_RACE_CHOICES = ['b1', 'b2', 'b3', 'b4', 'b5', 'good'] as const;

class RacePlayer extends Player<ScoreRaceGame, RacePlayer> {
  score = 0;
}

class ScoreRaceGame extends Game<ScoreRaceGame, RacePlayer> {
  static override PlayerClass = RacePlayer;

  constructor(options: GameOptions) {
    super(options);

    this.registerAction(
      Action.create<ScoreRaceGame>('pick')
        .chooseFrom('option', {
          prompt: 'Pick an option',
          choices: [...SCORE_RACE_CHOICES],
        })
        .execute((args, ctx) => {
          if (args.option === 'good') (ctx.player as RacePlayer).score += 10;
          return { success: true };
        }),
    );

    this.setFlow({
      root: loop({
        maxIterations: 100,
        do: eachPlayer({ do: actionStep({ actions: ['pick'] }) }),
      }),
    });
  }
}

const scoreStrategy: BotStrategy = {
  objectives: (game, seat) => ({
    score: {
      weight: 1,
      checker: (g) => Math.min(1, (g.getPlayer(seat) as RacePlayer).score / 30),
    },
  }),
};

export function newScoreRace(): ScoreRaceGame {
  const game = new ScoreRaceGame({ playerCount: 2, seed: 'score-race' });
  game.startFlow();
  return game;
}

export function scoreRaceBot(game: ScoreRaceGame, seed: string, config: Partial<BotConfig> = {}) {
  return new MCTSBot(
    game,
    ScoreRaceGame,
    'score-race',
    1,
    { async: false, timeout: Infinity, seed, ...config },
    scoreStrategy,
  );
}
