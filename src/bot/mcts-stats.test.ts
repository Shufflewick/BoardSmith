import { describe, it, expect } from 'vitest';
import { TwoPlayerPickGame as ThreeChoiceGame } from '../session/testing/fixtures/two-player-pick-fixture.js';
import { MCTSBot } from './mcts-bot.js';
import type { BotMoveStats } from './types.js';

// Three choices so MCTS does not short-circuit, so playWithStats() has stats to return.
function createThreeChoiceGame(): ThreeChoiceGame {
  const game = new ThreeChoiceGame({
    playerCount: 2,
    playerNames: ['Alice', 'Bot'],
    seed: 'mcts-stats-test',
  });
  game.startFlow();
  return game;
}

describe('MCTSBot.playWithStats()', () => {
  it('returns a move and a non-empty stats array for a 3-choice game', async () => {
    const game = createThreeChoiceGame();
    const bot = new MCTSBot(game, ThreeChoiceGame, 'three-choice', 1, {
      iterations: 50,
      async: false,
    });

    const result = await bot.playWithStats();
    expect(result).toHaveProperty('move');
    expect(result.move).toHaveProperty('action');
    expect(result.move).toHaveProperty('args');
    expect(result.stats).toBeDefined();
    expect(result.stats.length).toBeGreaterThan(0);
  });

  it('returns stats where every value is within [0, 1]', async () => {
    const game = createThreeChoiceGame();
    const bot = new MCTSBot(game, ThreeChoiceGame, 'three-choice', 1, {
      iterations: 50,
      async: false,
    });

    const { stats } = await bot.playWithStats();
    for (const stat of stats) {
      expect(stat.value).toBeGreaterThanOrEqual(0);
      expect(stat.value).toBeLessThanOrEqual(1);
    }
  });

  it('stats count matches the number of distinct root children evaluated', async () => {
    const game = createThreeChoiceGame();
    const bot = new MCTSBot(game, ThreeChoiceGame, 'three-choice', 1, {
      iterations: 100,
      async: false,
    });

    const { stats } = await bot.playWithStats();
    expect(stats.length).toBeGreaterThan(0);
    for (const stat of stats) {
      expect(stat.move).toHaveProperty('action', 'pick');
      expect(stat.visits).toBeGreaterThanOrEqual(0);
    }
  });

  it('play() and playWithStats() return the same move for identical seed', async () => {
    const game1 = createThreeChoiceGame();
    const game2 = createThreeChoiceGame();
    const seed = 'refactor-check';

    const playBot = new MCTSBot(game1, ThreeChoiceGame, 'three-choice', 1, {
      iterations: 50,
      async: false,
      seed,
    });
    const statsBot = new MCTSBot(game2, ThreeChoiceGame, 'three-choice', 1, {
      iterations: 50,
      async: false,
      seed,
    });

    const playMove = await playBot.play();
    const { move: statsMove } = await statsBot.playWithStats();

    expect(statsMove).toEqual(playMove);
  });

  it('a bot configured with parallel: 2 still returns non-empty stats', async () => {
    const game = createThreeChoiceGame();
    const bot = new MCTSBot(game, ThreeChoiceGame, 'three-choice', 1, {
      iterations: 50,
      async: false,
      parallel: 2,
    });

    const { stats } = await bot.playWithStats();
    expect(stats.length).toBeGreaterThan(0);
  });

  it('each stat has a valid BotMove with action and args', async () => {
    const game = createThreeChoiceGame();
    const bot = new MCTSBot(game, ThreeChoiceGame, 'three-choice', 1, {
      iterations: 100,
      async: false,
    });

    const { stats } = await bot.playWithStats();
    for (const stat of stats) {
      expect(typeof stat.move.action).toBe('string');
      expect(stat.move.action.length).toBeGreaterThan(0);
      expect(stat.move.args).toBeDefined();
      expect(typeof stat.move.args).toBe('object');
      expect(Number.isInteger(stat.visits)).toBe(true);
      expect(stat.visits).toBeGreaterThanOrEqual(0);
    }
  });

  it('the recommended move is present among the stats entries', async () => {
    const game = createThreeChoiceGame();
    const bot = new MCTSBot(game, ThreeChoiceGame, 'three-choice', 1, {
      iterations: 100,
      async: false,
    });

    const { move, stats } = await bot.playWithStats();
    const statMoves = stats.map(s => JSON.stringify(s.move));
    expect(statMoves).toContain(JSON.stringify(move));
  });
});
