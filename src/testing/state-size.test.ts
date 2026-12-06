import { describe, it, expect } from 'vitest';
import {
  Game,
  Player,
  Space,
  Piece,
  Action,
  loop,
  eachPlayer,
  actionStep,
  type GameOptions,
  checkpointCount,
} from '../engine/index.js';
import { GameRunner } from '../runtime/index.js';
import { assertStateBudget, projectSnapshotSize } from './state-size.js';
import { measureSnapshotSize } from '../engine/utils/snapshot-size.js';
import { createTestGame } from './test-game.js';
import { createHeadlessSession } from './headless-session.js';
import { succeeded } from '../session/op-result.test-helper.js';

class Token extends Piece<BudgetGame> {}
class Board extends Space<BudgetGame> {}

class BudgetGame extends Game<BudgetGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Token, Board]);
    const board = this.create(Board, 'board');
    for (let i = 0; i < 30; i++) board.create(Token, `t-${i}`);
    this.registerActions(
      Action.create('pass').prompt('Pass').execute(() => ({ success: true })),
    );
    this.setFlow({
      root: loop({
        while: () => true,
        maxIterations: 200,
        do: eachPlayer({ do: actionStep({ actions: ['pass'] }) }),
      }),
    });
  }
}

function play(actions: number, checkpoints?: { max?: number }) {
  const runner = new GameRunner({
    GameClass: BudgetGame,
    gameType: 'budget-game',
    gameOptions: { playerCount: 2, seed: 'budget' },
    checkpoints: { ...checkpoints, history: 'full' },
  });
  runner.start();
  for (let i = 0; i < actions; i++) {
    runner.performAction('pass', (i % 2) + 1, {});
  }
  return runner.getSnapshot();
}

describe('measureSnapshotSize', () => {
  it('counts the tree once, and the checkpoints only for what they add beyond it (#1939)', () => {
    const size = measureSnapshotSize(play(20));
    expect(size.checkpointCount).toBe(21);
    expect(size.bytesPerCheckpoint).toBeGreaterThan(0);
    expect(size.bytesPerCheckpoint).toBeLessThan(size.treeBytes);
    expect(size.treeBytes + size.checkpointBytes + size.actionHistoryBytes + size.messageLogBytes).toBeLessThan(size.totalBytes);
  });

  it('reports zero retained checkpoints for a snapshot that keeps none', () => {
    const runner = new GameRunner({
      GameClass: BudgetGame,
      gameType: 'budget-game',
      gameOptions: { playerCount: 2, seed: 'budget' },
      checkpoints: { enabled: false },
    });
    runner.start();
    const size = measureSnapshotSize(runner.getSnapshot());
    expect(size.checkpointCount).toBe(0);
    expect(size.bytesPerCheckpoint).toBe(0);
  });
});

class HeldSeatGame extends Game<HeldSeatGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Token, Board]);
    const board = this.create(Board, 'board');
    for (let i = 0; i < 30; i++) board.create(Token, `t-${i}`);
    this.registerActions(
      Action.create('scout').prompt('Scout').execute(() => ({ success: true, followUp: { action: 'loot', args: {} } })),
      Action.create('loot').prompt('Loot').condition({ 'only as a follow-up': () => false }).execute(() => {}),
    );
    this.setFlow({
      root: loop({ while: () => true, maxIterations: 200, do: eachPlayer({ do: actionStep({ actions: ['scout'] }) }) }),
    });
  }
}

describe('measureSnapshotSize — one snapshot after many actions (#802)', () => {
  it('captures every slot when a seat expires between actions', () => {
    const runner = new GameRunner({
      GameClass: HeldSeatGame,
      gameType: 'held-seat-game',
      gameOptions: { playerCount: 2, seed: 'budget' },
      checkpoints: { history: 'full' },
    });
    runner.start();
    expect(runner.performAction('scout', 1, {}).success).toBe(true);
    expect(runner.closeExpiredHeldSeat(1, 'pass')).toBeDefined();
    expect(runner.performAction('scout', 2, {}).success).toBe(true);
    const snapshot = runner.getSnapshot();
    expect(checkpointCount(snapshot.actionCheckpoints)).toBe(4);
  });

  it('measures one snapshot taken after many actions', () => {
    const size = measureSnapshotSize(play(20));
    expect(size.checkpointCount).toBe(21);
    expect(size.bytesPerCheckpoint).toBeGreaterThan(0);
    expect(size.bytesPerCheckpoint).toBeLessThan(size.treeBytes);
  });
});

class PickGame extends Game<PickGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Token, Board]);
    const board = this.create(Board, 'board');
    for (let i = 0; i < 30; i++) board.create(Token, `t-${i}`);
    this.registerActions(
      Action.create('pass').prompt('Pass').execute(() => ({ success: true })),
      Action.create('spend').chooseFrom('first', { choices: ['a', 'b'] }).chooseFrom('second', { choices: ['c', 'd'] }).execute(() => {}),
    );
    this.setFlow({
      root: loop({ while: () => true, maxIterations: 200, do: eachPlayer({ do: actionStep({ actions: ['pass', 'spend'] }) }) }),
    });
  }
}

describe('measureSnapshotSize — what the checkpoints add (#1939)', () => {
  it('counts the board held while picks are open in the fixed bytes, not per checkpoint', async () => {
    const session = createHeadlessSession({ gameClass: PickGame, gameType: 'pick-game', minPlayers: 2, maxPlayers: 2 }, { playerCount: 2, seed: 'budget' });
    await session.start();
    await session.send(1, { type: 'action', actionName: 'pass', player: 1, args: {} });
    const res = succeeded(await session.send(2, { type: 'selectionStep', actionName: 'spend', selectionName: 'first', value: 'a', player: 2 }));
    expect(res.snapshot.actionCheckpoints?.openPicks).toBeDefined();

    const size = measureSnapshotSize(res.snapshot);

    expect(size.checkpointBytes).toBeLessThan(size.treeBytes);
  });

  it('projects each checkpoint it has not seen as a whole tree, when it measured none older than the newest', () => {
    const size = measureSnapshotSize(play(0));
    expect(size.checkpointCount).toBe(1);

    expect(projectSnapshotSize(size, 10)).toBeGreaterThanOrEqual(size.totalBytes + 10 * size.treeBytes);
  });
});

describe('createTestGame checkpoints policy (issue 143)', () => {
  it('applies a retention policy instead of passing it to the game constructor', () => {
    const game = createTestGame(BudgetGame, {
      playerCount: 2,
      seed: 'budget',
      checkpoints: { max: 3 },
    });
    for (let i = 0; i < 10; i++) {
      game.doAction((i % 2) + 1, 'pass', {});
      game.runner.getSnapshot();
    }
    const size = measureSnapshotSize(game.runner.getSnapshot());
    expect(size.checkpointCount).toBe(1);
    expect(game.runner.checkpointPolicy.max).toBe(3);
    expect(game.game.getConstructorOptions().checkpoints).toBeUndefined();
  });

  it('can turn checkpointing off entirely', () => {
    const game = createTestGame(BudgetGame, {
      playerCount: 2,
      seed: 'budget',
      checkpoints: { enabled: false },
    });
    game.doAction(1, 'pass', {});
    const size = measureSnapshotSize(game.runner.getSnapshot());
    expect(size.checkpointCount).toBe(0);
  });
});

describe('projectSnapshotSize', () => {
  it('projects a full game from an early measurement, within tolerance', () => {
    const early = measureSnapshotSize(play(10));
    const projected = projectSnapshotSize(early, 100);
    const actual = measureSnapshotSize(play(100)).totalBytes;

    expect(projected).toBeGreaterThan(actual * 0.85);
    expect(projected).toBeLessThan(actual * 1.15);
  });

  it('flattens the projection under a retention cap', () => {
    const early = measureSnapshotSize(play(10, { max: 5 }));
    const at100 = projectSnapshotSize(early, 100, { maxCheckpoints: 5 });
    const at1000 = projectSnapshotSize(early, 1000, { maxCheckpoints: 5 });
    const uncapped = projectSnapshotSize(early, 1000);

    expect(uncapped).toBeGreaterThan(at1000 * 10);
    expect(at1000).toBeLessThan(at100 * 5);
  });
});

describe('a game that keeps only the history undo reads (#997)', () => {
  function playKept(actions: number) {
    const runner = new GameRunner({
      GameClass: BudgetGame,
      gameType: 'budget-game',
      gameOptions: { playerCount: 2, seed: 'budget' },
      checkpoints: { actionHistory: 'undo' },
    });
    runner.start();
    for (let i = 0; i < actions; i++) {
      runner.performAction('pass', (i % 2) + 1, {});
      runner.getSnapshot();
    }
    return runner.getSnapshot();
  }

  it('counts the dropped actions and projects the history flat', () => {
    const early = measureSnapshotSize(playKept(10));
    expect(early.observedActionCount).toBe(10);
    expect(early.actionHistoryTrimmed).toBe(true);

    const actual = measureSnapshotSize(playKept(100)).totalBytes;
    const projected = projectSnapshotSize(early, 100, { maxCheckpoints: 1 });
    expect(projected).toBeGreaterThan(actual * 0.95);
    expect(projected).toBeLessThan(actual * 1.05);
  });
});

describe('assertStateBudget (#504)', () => {
  const size = measureSnapshotSize(play(20));

  it('passes a game under the budget', () => {
    expect(() => assertStateBudget(size, size.totalBytes)).not.toThrow();
  });

  it('fails a game over the budget, naming the measured size and the budget', () => {
    const budget = size.totalBytes - 1;
    expect(() => assertStateBudget(size, budget)).toThrow(
      new RegExp(`${size.totalBytes.toLocaleString('en-US')} bytes.*${budget.toLocaleString('en-US')} bytes`),
    );
  });

  it('says where the bytes went, so the failure points at the fix', () => {
    let message = '';
    try {
      assertStateBudget(size, 1000);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain(`${size.checkpointCount} checkpoints`);
    expect(message).toContain('message log');
    expect(message).toContain('checkpoints: { max }');
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1.5])('refuses a budget of %s, saying where to look (#1047)', (budget) => {
    expect(() => assertStateBudget(size, budget)).toThrow(
      `assertStateBudget's budgetBytes takes a positive whole number, got "${budget}". Check where the test reads the budget from.`,
    );
  });
});
