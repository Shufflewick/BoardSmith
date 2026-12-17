import { describe, it, expect } from 'vitest';
import { Game, Player, Action, actionStep, loop, type GameOptions, type RunOutcome } from '../index.js';
import { GameRunner } from '../../runtime/runner.js';
import { createActionCheckpoint } from '../utils/snapshot.js';

class OutcomeGame extends Game<OutcomeGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerActions(
      Action.create<OutcomeGame>('end').prompt('End').execute(() => {}),
    );
    this.setFlow({
      root: loop({ maxIterations: 5, while: () => !this.isFinished(), do: actionStep({ actions: ['end'] }) }),
    });
  }

  seats(...seats: number[]): Player[] {
    return seats.map((seat) => this.getPlayer(seat)!);
  }
}

function runnerOf(playerCount: number, GameClass: typeof OutcomeGame = OutcomeGame) {
  const runner = new GameRunner({ GameClass, gameType: 'outcome', gameOptions: { playerCount, seed: 'o2021' } });
  runner.start();
  return runner;
}

describe('a finished game optionally reports a compact run outcome (#2021)', () => {
  it('attaches score and summary via finish() to getRunOutcome(), snapshot, and action checkpoint', () => {
    const runner = runnerOf(1);
    const outcome: RunOutcome = { score: 7, summary: '7/8 souls' };
    runner.game.finish([], outcome);

    expect(runner.game.getRunOutcome()).toEqual({ score: 7, summary: '7/8 souls' });
    expect(runner.getSnapshot().outcome).toEqual({ score: 7, summary: '7/8 souls' });
    expect(createActionCheckpoint(runner.game).outcome).toEqual({ score: 7, summary: '7/8 souls' });
  });

  it('supports per-seat scores alongside places or draw', () => {
    const runner = runnerOf(3);
    const game = runner.game;
    game.finish(
      { places: [game.seats(2), game.seats(1, 3)] },
      { summary: '24 to 18', scores: { 1: 18, 2: 24, 3: 18 } },
    );

    expect(game.getRunOutcome()).toEqual({ summary: '24 to 18', scores: { 1: 18, 2: 24, 3: 18 } });
    expect(runner.getSnapshot()).toMatchObject({
      winners: [2],
      draw: false,
      places: [[2], [1, 3]],
      outcome: { summary: '24 to 18', scores: { 1: 18, 2: 24, 3: 18 } },
    });

    const drawRunner = runnerOf(2);
    drawRunner.game.finish('draw', { summary: 'Tied at 42', scores: { 1: 42, 2: 42 } });
    expect(drawRunner.getSnapshot()).toMatchObject({
      winners: [],
      draw: true,
      outcome: { summary: 'Tied at 42', scores: { 1: 42, 2: 42 } },
    });
  });

  it('omits outcome while running and when a finished game reports none', () => {
    const runner = runnerOf(2);
    expect(runner.game.getRunOutcome()).toBeUndefined();
    expect(runner.getSnapshot().outcome).toBeUndefined();
    expect('outcome' in runner.getSnapshot()).toBe(false);

    runner.game.finish(runner.game.seats(1));
    expect(runner.game.getRunOutcome()).toBeUndefined();
    expect(runner.getSnapshot().outcome).toBeUndefined();
    expect('outcome' in runner.getSnapshot()).toBe(false);
  });

  it('lets a game override getRunOutcome() to compute its run outcome on completion', () => {
    class ComputedOutcome extends OutcomeGame {
      souls = 7;

      override getRunOutcome(): RunOutcome | undefined {
        return { score: this.souls, summary: `${this.souls}/8 souls` };
      }
    }

    const runner = runnerOf(1, ComputedOutcome);
    // Mid-game snapshots do not record an outcome even when getRunOutcome() omits an isFinished() guard.
    expect(runner.getSnapshot().outcome).toBeUndefined();
    expect('outcome' in runner.getSnapshot()).toBe(false);

    runner.game.finish();
    expect(runner.getSnapshot().outcome).toEqual({ score: 7, summary: '7/8 souls' });
    expect(createActionCheckpoint(runner.game).outcome).toEqual({ score: 7, summary: '7/8 souls' });
  });

  it('leaves a game subclass with its own unrelated getOutcome() method untouched (#2021 review F1)', () => {
    class ChessLikeGame extends OutcomeGame {
      getOutcome(): { kind: 'checkmate'; winnerSeat: number } {
        return { kind: 'checkmate', winnerSeat: 1 };
      }
    }

    const runner = new GameRunner({
      GameClass: ChessLikeGame,
      gameType: 'chess-like',
      gameOptions: { playerCount: 2, seed: 'o2021' },
    });
    runner.start();
    runner.game.finish(runner.game.seats(1));
    expect(runner.game.getOutcome()).toEqual({ kind: 'checkmate', winnerSeat: 1 });
    expect(runner.getSnapshot().outcome).toBeUndefined();
    expect('outcome' in runner.getSnapshot()).toBe(false);
  });

  it('the last finish() decides the outcome, clearing a previous one when omitted', () => {
    const runner = runnerOf(2);
    runner.game.finish(runner.game.seats(1), { score: 10, summary: '10 pts' });
    expect(runner.game.getRunOutcome()).toEqual({ score: 10, summary: '10 pts' });

    runner.game.finish(runner.game.seats(2));
    expect(runner.game.getRunOutcome()).toBeUndefined();
    expect('outcome' in runner.getSnapshot()).toBe(false);
  });

  it('preserves outcome across snapshot restore and checkpoint restore', () => {
    class ActionFinishGame extends Game<ActionFinishGame, Player> {
      constructor(options: GameOptions) {
        super(options);
        this.registerActions(
          Action.create<ActionFinishGame>('finish-run').prompt('Finish').execute((_args, ctx) => {
            ctx.game.finish([ctx.player], { score: 9, summary: 'Survived 9 rounds' });
          }),
        );
        this.setFlow({
          root: actionStep({ actions: ['finish-run'] }),
        });
      }
    }

    const runner = new GameRunner({
      GameClass: ActionFinishGame,
      gameType: 'action-finish',
      gameOptions: { playerCount: 1, seed: 'r2021' },
    });
    runner.start();
    const result = runner.performAction('finish-run', runner.game.getPlayer(1)!, {});
    expect(result.success).toBe(true);

    const snapshot = runner.getSnapshot();
    expect(snapshot.outcome).toEqual({ score: 9, summary: 'Survived 9 rounds' });

    const restored = GameRunner.fromSnapshot(snapshot, ActionFinishGame);
    expect(restored.game.getRunOutcome()).toEqual({ score: 9, summary: 'Survived 9 rounds' });
    expect(restored.getSnapshot().outcome).toEqual({ score: 9, summary: 'Survived 9 rounds' });

    const fromCheckpoint = GameRunner.fromCheckpoint(snapshot, 1, ActionFinishGame);
    expect(fromCheckpoint).not.toBeNull();
    expect(fromCheckpoint!.getSnapshot().outcome).toEqual({ score: 9, summary: 'Survived 9 rounds' });
  });

  it("leaves a game's own persistentMap('outcome') alone while reserving 'declaredOutcome'", () => {
    class Tracked extends OutcomeGame {
      outcome = this.persistentMap<string, number>('outcome');
    }
    expect(() => runnerOf(1, Tracked)).not.toThrow();

    class Reserved extends OutcomeGame {
      bad = this.persistentMap<string, number>('declaredOutcome');
    }
    expect(() => runnerOf(1, Reserved)).toThrow(/declaredOutcome/);
  });

  describe('refuses invalid run outcomes', () => {
    it('non-finite score', () => {
      const runner = runnerOf(1);
      expect(() => runner.game.finish([], { score: Number.NaN })).toThrow(/score must be a finite number/);
      expect(() => runner.game.finish([], { score: Number.POSITIVE_INFINITY })).toThrow(/score must be a finite number/);
      expect(runner.game.isFinished()).toBe(false);
    });

    it('empty or whitespace-only summary', () => {
      const runner = runnerOf(1);
      expect(() => runner.game.finish([], { summary: '   ' })).toThrow(/summary must be a non-empty string/);
      expect(runner.game.isFinished()).toBe(false);
    });

    it('scores with a seat not in the game or a non-finite value', () => {
      const runner = runnerOf(2);
      expect(() => runner.game.finish([], { scores: { 3: 10 } })).toThrow(/not a seat of this game/);
      expect(() => runner.game.finish([], { scores: { 1: Number.NaN } })).toThrow(/scores\[1\] must be a finite number/);
      expect(() => runner.game.finish([], { scores: {} })).toThrow(/at least one seat/);
      expect(runner.game.isFinished()).toBe(false);
    });

    it('an empty outcome object with no score, summary, or scores', () => {
      const runner = runnerOf(1);
      expect(() => runner.game.finish([], {})).toThrow(/at least one of score, summary, or scores/);
      expect(runner.game.isFinished()).toBe(false);
    });

    it('an invalid outcome returned by an overriding getRunOutcome()', () => {
      class BadOutcome extends OutcomeGame {
        override getRunOutcome(): RunOutcome | undefined {
          return { score: Number.POSITIVE_INFINITY };
        }
      }
      const runner = runnerOf(1, BadOutcome);
      runner.game.finish();
      expect(() => runner.getSnapshot()).toThrow(/getRunOutcome\(\) score must be a finite number/);
    });
  });
});
