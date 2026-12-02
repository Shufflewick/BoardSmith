import { describe, it, expect, vi, afterEach } from 'vitest';
import { Game, Action, actionStep, type GameOptions } from '../engine/index.js';
import { MCTSBot } from './mcts-bot.js';
import { DIFFICULTY_PRESETS } from './types.js';

// Every Date.now() read advances a fake clock a fixed step, so no real time passes.

class ChoiceGame extends Game {
  constructor(options: GameOptions) {
    super(options);
    this.registerAction(
      Action.create('pick')
        .chooseFrom('value', { prompt: 'Pick', choices: [1, 2, 3, 4] })
        .execute(() => ({ success: true })),
    );
    this.setFlow({ root: actionStep({ actions: ['pick'] }) });
  }
}

function newGame(): ChoiceGame {
  const game = new ChoiceGame({ playerCount: 2, playerNames: ['Player 1', 'Player 2'], seed: 'game-seed' });
  game.startFlow();
  return game;
}

function installFakeClock(step: number): { now: () => number } {
  let now = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => (now += step));
  return { now: () => now };
}

describe('parallel MCTS time budget (#634)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('finishes a hard move within the preset\'s timeout', async () => {
    const step = 10;
    const clock = installFakeClock(step);
    const timeout = DIFFICULTY_PRESETS.hard.timeout;
    const bot = new MCTSBot(newGame(), ChoiceGame, 'choice', 1, { ...DIFFICULTY_PRESETS.hard, async: false });

    const start = clock.now();
    const move = await bot.play();
    const elapsed = clock.now() - start;

    expect(move).not.toBeNull();
    // The slack covers the clock reads of the one iteration that crosses the deadline.
    expect(elapsed).toBeLessThanOrEqual(timeout + 10 * step);
    // The search really ran up against the clock, so the bound above is the timeout's doing, not the iteration count's.
    expect(elapsed).toBeGreaterThanOrEqual(timeout);
  });
});

describe('parallel MCTS with fewer iterations than sub-searches (#876)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('runs no sub-search with zero iterations', async () => {
    type Internals = { config: { iterations: number }; runSearch(): Promise<unknown> };
    const proto = MCTSBot.prototype as unknown as Internals;
    const runSearch = proto.runSearch;
    const perSearch: number[] = [];
    vi.spyOn(proto, 'runSearch').mockImplementation(function (this: Internals) {
      perSearch.push(this.config.iterations);
      return runSearch.call(this);
    });
    const bot = new MCTSBot(newGame(), ChoiceGame, 'choice', 1, {
      iterations: 3, parallel: 4, seed: 'bs876', timeout: Infinity, async: false,
    });

    expect(await bot.play()).not.toBeNull();
    expect(perSearch).toEqual([1, 1, 1]);
  });
});
