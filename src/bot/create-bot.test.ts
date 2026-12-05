import { describe, it, expect, expectTypeOf } from 'vitest';
import {
  Game,
  Player,
  Action,
  loop,
  eachPlayer,
  actionStep,
  type GameOptions,
  type FlowContext,
} from '../engine/index.js';
import { GameRunner } from '../runtime/index.js';
import { createBot, MCTSBot, DIFFICULTY_PRESETS, MAX_BOT_ITERATIONS, type BotStrategy } from './index.js';

class RaceGame extends Game<RaceGame, Player> {
  scores: Record<number, number> = {};

  constructor(options: GameOptions) {
    super(options);
    for (const player of this.players) this.scores[player.seat] = 0;

    this.registerAction(
      Action.create<RaceGame>('take')
        .chooseFrom('value', { choices: [1, 2, 3] })
        .execute((args, ctx) => {
          const game = ctx.game as RaceGame;
          game.scores[ctx.player.seat] = (game.scores[ctx.player.seat] ?? 0) + (args.value as number);
          const best = Math.max(...Object.values(game.scores));
          if (best >= 4) {
            game.finish(game.players.filter((p) => game.scores[p.seat] === best));
          }
          return { success: true };
        }),
    );

    this.setFlow({
      root: loop({
        while: (ctx) => !ctx.game.isFinished(),
        maxIterations: 50,
        do: eachPlayer({ do: actionStep({ actions: ['take'] }) }),
      }),
    });
  }
}

const newRunner = (seed = 'bot-seed') => {
  const runner = new GameRunner({
    GameClass: RaceGame,
    gameType: 'race',
    gameOptions: { playerCount: 2, seed },
  });
  runner.start();
  return runner;
};

type Runner = ReturnType<typeof newRunner>;

const botFor = (
  runner: Runner,
  seat = 1,
  difficulty: Parameters<typeof createBot>[4] = 20,
  botStrategy?: unknown,
  reproducible?: Parameters<typeof createBot>[6],
) => createBot(
  runner.game, RaceGame, 'race', seat, difficulty, botStrategy as never, reproducible,
);

describe('createBot', () => {
  it('builds an MCTS bot', () => {
    expect(botFor(newRunner())).toBeInstanceOf(MCTSBot);
  });

  it('reads a numeric difficulty as an iteration budget', () => {
    const bot = botFor(newRunner(), 1, 250) as unknown as { config: { iterations: number } };
    expect(bot.config.iterations).toBe(250);
  });

  it('applies a named difficulty preset', () => {
    for (const level of ['easy', 'medium', 'hard'] as const) {
      const bot = botFor(newRunner(), 1, level) as unknown as {
        config: { iterations: number; playoutDepth: number };
      };
      expect(bot.config.iterations).toBe(DIFFICULTY_PRESETS[level].iterations);
      expect(bot.config.playoutDepth).toBe(DIFFICULTY_PRESETS[level].playoutDepth);
    }
  });

  it('runs the search size the game sets for a level in place of the preset', async () => {
    const strategy: BotStrategy = { levels: { medium: { iterations: 37, playoutDepth: 1 } } };
    const { stats } = await botFor(newRunner(), 1, 'medium', strategy, { seed: 'levels' }).playWithStats();
    expect(stats.reduce((sum, stat) => sum + stat.visits, 0)).toBe(37);
  });

  it('keeps the preset for a level the game does not set', async () => {
    const strategy: BotStrategy = { levels: { hard: { iterations: 37 } } };
    const { stats } = await botFor(newRunner(), 1, 'easy', strategy, { seed: 'levels' }).playWithStats();
    expect(stats.reduce((sum, stat) => sum + stat.visits, 0)).toBe(DIFFICULTY_PRESETS.easy.iterations);
  });

  it('keeps the preset for a field the game leaves undefined in a level', async () => {
    const strategy: BotStrategy = { levels: { easy: { iterations: undefined, playoutDepth: 1 } } };
    const { stats } = await botFor(newRunner(), 1, 'easy', strategy, { seed: 'levels' }).playWithStats();
    expect(stats.reduce((sum, stat) => sum + stat.visits, 0)).toBe(DIFFICULTY_PRESETS.easy.iterations);
  });

  it('runs the number of searches the game sets for a level, so hard can search one tree', () => {
    const strategy: BotStrategy = { levels: { hard: { iterations: 1200, parallel: 1 } } };
    const bot = botFor(newRunner(), 1, 'hard', strategy) as unknown as { config: { parallel?: number } };
    expect(bot.config.parallel).toBe(1);
  });

  it('refuses a game level search count that is not a whole number of at least 1', () => {
    for (const parallel of [0, 1.5, -2]) {
      const strategy: BotStrategy = { levels: { hard: { parallel } } };
      expect(() => botFor(newRunner(), 1, 'hard', strategy), String(parallel)).toThrow(
        `The bot's hard level asks for ${parallel} searches. Set levels.hard.parallel in the game's bot strategy to a whole number of at least 1.`,
      );
    }
  });

  it('refuses a game level iteration count outside 1 to the most a bot runs', () => {
    for (const iterations of [0, 2.5, MAX_BOT_ITERATIONS + 1]) {
      const strategy: BotStrategy = { levels: { medium: { iterations } } };
      expect(() => botFor(newRunner(), 1, 'medium', strategy), String(iterations)).toThrow(
        `The bot's medium level asks for ${iterations} search iterations`,
      );
    }
  });

  it('names only the real presets as difficulty levels, so a misspelt one is a type error', () => {
    expectTypeOf<Parameters<typeof createBot>[4]>().toEqualTypeOf<'easy' | 'medium' | 'hard' | number | undefined>();
  });

  it('defaults to the medium preset', () => {
    const runner = newRunner();
    const bot = createBot(runner.game, RaceGame, 'race', 1) as unknown as {
      config: { iterations: number };
    };
    expect(bot.config.iterations).toBe(DIFFICULTY_PRESETS.medium.iterations);
  });

  it('fills unset fields from the default config, so no field is undefined', () => {
    const bot = botFor(newRunner(), 1, 'easy') as unknown as { config: Record<string, unknown> };
    for (const key of ['iterations', 'playoutDepth', 'timeout', 'async']) {
      expect(bot.config[key], key).toBeDefined();
    }
  });

  it('returns a legal move for the seat it plays', async () => {
    const move = (await botFor(newRunner()).play())!;
    expect(move.action).toBe('take');
    expect([1, 2, 3]).toContain(move.args.value);
  });

  it('produces a move the engine actually accepts', async () => {
    const runner = newRunner();
    const move = (await botFor(runner).play())!;
    expect(runner.performAction(move.action, 1, move.args).success).toBe(true);
  });

  it('plays for the seat it was given, not always the first', async () => {
    const runner = newRunner();
    runner.performAction('take', 1, { value: 1 });
    const move = (await botFor(runner, 2).play())!;
    expect(runner.performAction(move.action, 2, move.args).success).toBe(true);
    expect(runner.game.scores[2]).toBeGreaterThan(0);
  });

  it('is reproducible for the same bot seed', async () => {
    // The bot draws from its own random source, so only the bot's seed fixes its move.
    const move = async () => botFor(newRunner('fixed'), 1, 30, undefined, { seed: 'bot-fixed' }).play();
    const first = await move();
    for (let run = 0; run < 3; run++) {
      expect(await move()).toEqual(first);
    }
  });

  it('bounds a seeded search by iterations alone, so the clock cannot cut it short', () => {
    for (const level of ['easy', 'medium', 'hard', 30] as const) {
      const bot = botFor(newRunner(), 1, level, undefined, { seed: 'bot-fixed' }) as unknown as {
        config: { seed?: string; timeout?: number };
      };
      expect(bot.config.seed, String(level)).toBe('bot-fixed');
      expect(bot.config.timeout, String(level)).toBe(Infinity);
    }
  });

  it('keeps the difficulty\'s own clock when no seed is given', () => {
    const bot = botFor(newRunner(), 1, 'easy') as unknown as { config: { seed?: string; timeout?: number } };
    expect(bot.config.seed).toBeUndefined();
    expect(bot.config.timeout).toBe(DIFFICULTY_PRESETS.easy.timeout);
  });

  it('accepts a bot config with objectives and still returns a move', async () => {
    const bot = botFor(newRunner(), 1, 20, {
      objectives: () => [{ id: 'lead', weight: 1, checker: () => true }],
    });
    expect(bot).toBeInstanceOf(MCTSBot);
    expect((await bot.play())!.action).toBe('take');
  });

  it('takes the winning move when the game is one move from over', async () => {
    // Reached through real actions, so it survives the search's clone-and-replay, which rebuilds scores.
    const runner = newRunner();
    runner.performAction('take', 1, { value: 3 });
    runner.performAction('take', 2, { value: 1 });
    expect(runner.game.scores[1]).toBe(3);

    const move = (await botFor(runner, 1, 200, undefined, { seed: 'winning-move' }).play())!;
    runner.performAction(move.action, 1, move.args);

    expect(runner.game.isFinished()).toBe(true);
    expect(runner.game.getWinners().map((p) => p.seat)).toEqual([1]);
  });

  it('leaves the live game untouched while searching', async () => {
    const runner = newRunner();
    const before = JSON.stringify(runner.game.toJSON());
    await botFor(runner, 1, 50).play();
    expect(JSON.stringify(runner.game.toJSON())).toBe(before);
    expect(runner.game.scores).toEqual({ 1: 0, 2: 0 });
  });
});
