import { describe, it, expect, vi } from 'vitest';
import {
  Game,
  Player,
  Piece,
  Action,
  loop,
  eachPlayer,
  actionStep,
  execute,
  sequence,
  defineMetrics,
  type GameOptions,
} from '../engine/index.js';
import { createTestGame } from './test-game.js';

const metrics = defineMetrics(({ count, category }) => ({
  dealt: count(),
  takes: count({ by: 'element' }),
  rounds: count(),
  size: category(['small', 'big']),
}));

const undeclared = defineMetrics(({ count }) => ({ stray: count() }));

class Gem extends Piece<GemGame, Player> {}

class GemGame extends Game<GemGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Gem]);
    this.create(Gem, 'ruby');
    for (const _player of this.players) metrics.dealt.add(this);
    this.registerAction(
      Action.create<GemGame>('take')
        .chooseFrom('value', { choices: [1, 2, 3] })
        .execute((args, ctx) => {
          metrics.takes.add(ctx.game, ctx.game.first(Gem)!, args.value as number);
          if (args.value === 3) throw new Error('Three is too many.');
          metrics.size.record(ctx.game, args.value === 1 ? 'small' : 'big');
        }),
    );
    this.registerAction(Action.create<GemGame>('stray').execute((_args, ctx) => undeclared.stray.add(ctx.game)));
    this.setFlow({
      root: loop({
        while: () => true,
        maxIterations: 10,
        do: sequence(
          execute((ctx) => metrics.rounds.add(ctx.game)),
          eachPlayer({ do: actionStep({ actions: ['take', 'stray'] }) }),
        ),
      }),
    });
  }
}

describe('metric records in a TestGame (#1917)', () => {
  it("keeps the constructor's, each flow step's and each successful action's records, and drops a failed action's", () => {
    const testGame = createTestGame(GemGame, { playerCount: 2, metrics });
    testGame.doAction(1, 'take', { value: 2 });
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(testGame.tryAction(2, 'take', { value: 3 }).success).toBe(false);
    quiet.mockRestore();
    testGame.doAction(2, 'take', { value: 1 });

    expect(testGame.metricRecords()).toEqual([
      { metric: 'dealt', key: '', value: 1 },
      { metric: 'dealt', key: '', value: 1 },
      { metric: 'rounds', key: '', value: 1 },
      { metric: 'takes', key: 'ruby', value: 2 },
      { metric: 'size', key: 'big', value: 1 },
      { metric: 'takes', key: 'ruby', value: 1 },
      { metric: 'size', key: 'small', value: 1 },
      { metric: 'rounds', key: '', value: 1 },
    ]);
  });

  it('hands out a snapshot that later actions do not change', () => {
    const testGame = createTestGame(GemGame, { playerCount: 2, metrics });
    const before = testGame.metricRecords();
    testGame.doAction(1, 'take', { value: 1 });
    expect(before).toHaveLength(3);
    expect(testGame.metricRecords()).toHaveLength(5);
  });

  it('refuses a record of a metric the declaration does not hold, naming it', () => {
    const testGame = createTestGame(GemGame, { playerCount: 2, metrics });
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => testGame.tryAction(1, 'stray')).toThrow(/Metric 'stray' was refused: it is not in gameDefinition.metrics/);
    quiet.mockRestore();
  });

  it("keeps the constructor's records before the game starts", () => {
    const testGame = createTestGame(GemGame, { playerCount: 2, metrics, autoStart: false });
    expect(testGame.metricRecords()).toEqual([
      { metric: 'dealt', key: '', value: 1 },
      { metric: 'dealt', key: '', value: 1 },
    ]);
  });

  it('refuses records made by an op the test game did not run, rather than giving them to the next action', () => {
    const testGame = createTestGame(GemGame, { playerCount: 2, metrics });
    testGame.runner.performAction('take', 1, { value: 1 });
    expect(() => testGame.metricRecords()).toThrow(/Metric 'takes' was recorded by an op this test game did not run/);
    expect(() => testGame.tryAction(2, 'take', { value: 1 })).toThrow(/Metric 'takes' was recorded by an op/);
  });

  it('says how to turn capture on when the game was made without metrics', () => {
    const testGame = createTestGame(GemGame, { playerCount: 2 });
    expect(() => testGame.metricRecords()).toThrow(/createTestGame\(GameClass, \{ playerCount, metrics: gameDefinition\.metrics \}\)/);
  });
});
