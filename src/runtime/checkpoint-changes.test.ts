import { describe, it, expect } from 'vitest';
import { Game, Space, Piece, Player, Action, loop, eachPlayer, actionStep, type GameOptions } from '../engine/index.js';
import { snapshotTree, type GameStateSnapshot } from '../engine/utils/index.js';
import { measureSnapshotSize } from '../testing/state-size.js';
import { GameRunner, type RunnerCheckpointPolicy } from './runner.js';

class Card extends Piece<TableGame> {
  rank!: number;
}
class Token extends Piece<TableGame> {}
class Pile extends Space<TableGame> {}

const MOVES = ['draw', 'shuffle', 'mint', 'discard', 'reorder', 'sparse', 'pass'] as const;

class TableGame extends Game<TableGame, Player> {
  deck!: Pile;
  hand!: Pile;
  tally: Record<string, number> = { a: 1, b: 2 };
  grid: number[][] = [[1, 2], [3]];

  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Card, Token, Pile]);
    this.deck = this.create(Pile, 'deck');
    this.hand = this.create(Pile, 'hand');
    for (let i = 0; i < 200; i++) this.deck.create(Card, `card-${i}`, { rank: i });
    const step = (name: string, run: (game: TableGame) => void) =>
      Action.create(name).prompt(name).execute(() => {
        run(this);
        return { success: true };
      });
    this.registerActions(
      step('draw', (game) => game.deck.first(Card)?.putInto(game.hand)),
      step('shuffle', (game) => game.deck.shuffle()),
      step('mint', (game) => game.hand.create(Token, `token-${game.hand.all(Token).length}`)),
      step('discard', (game) => game.hand.first(Card)?.remove()),
      // Same values, keys in a new order: only the serialized text tells the two apart.
      step('reorder', (game) => {
        game.tally = Object.fromEntries(Object.entries(game.tally).reverse());
      }),
      step('sparse', (game) => {
        const row: number[] = [];
        row[2] = game.grid.length;
        game.grid = [...game.grid, row];
      }),
      step('flash', (game) => game.animate('flash', { at: game.hand.all(Card).length })),
      step('pass', () => {}),
      step('boom', (game) => {
        game.tally = { boom: 1 };
        throw new Error('boom');
      }),
    );
    this.setFlow({
      root: loop({ while: () => true, maxIterations: 1000, do: eachPlayer({ do: actionStep({ actions: [...MOVES, 'flash', 'boom'] }) }) }),
    });
  }
}

const gameOptions = { playerCount: 2, playerNames: ['Alice', 'Bob'], seed: 'checkpoint-changes' };

function newRunner(checkpoints: RunnerCheckpointPolicy = { history: 'full' }): GameRunner<TableGame> {
  const runner = new GameRunner({ GameClass: TableGame, gameType: 'table-game', gameOptions, checkpoints });
  runner.start();
  return runner;
}

/** Plays `count` moves, cycling `moves` from `offset`, and returns the board's text at every action count. */
function play(runner: GameRunner<TableGame>, count: number, offset = 0, moves: readonly string[] = MOVES): Map<number, string> {
  const trees = new Map([[runner.actionCount, JSON.stringify(runner.game.toJSON())]]);
  for (let i = 0; i < count; i++) {
    const seat = runner.game.getFlowState()!.currentPlayer!;
    const move = moves[(i * 3 + offset) % moves.length];
    expect(runner.performAction(move, seat, {}).success, move).toBe(true);
    trees.set(runner.actionCount, JSON.stringify(runner.game.toJSON()));
  }
  return trees;
}

const reloaded = (snapshot: GameStateSnapshot): GameStateSnapshot => JSON.parse(JSON.stringify(snapshot)) as GameStateSnapshot;

function restoredAt(snapshot: GameStateSnapshot, actionIndex: number, discardBufferedAnimations = false): GameRunner<TableGame> {
  const runner = GameRunner.fromCheckpoint(snapshot, actionIndex, TableGame, { checkpoints: { history: 'full' }, discardBufferedAnimations });
  if (!runner) throw new Error(`no checkpoint at ${actionIndex}`);
  return runner;
}

describe('undo checkpoints are stored as changes from one whole tree (#1939)', () => {
  it('keeps the saved game near one tree in size however many checkpoints its small moves leave', () => {
    const runner = newRunner();
    play(runner, 40, 0, ['draw', 'mint', 'discard', 'pass']);

    const size = measureSnapshotSize(runner.getSnapshot());

    expect(size.checkpointCount).toBe(41);
    expect(size.bytesPerCheckpoint).toBeLessThan(size.treeBytes / 10);
  });

  it('restores every checkpoint to exactly the board it held, after a save and reload', () => {
    const runner = newRunner();
    const trees = play(runner, 60);
    const snapshot = reloaded(runner.getSnapshot());

    for (const [actionIndex, tree] of trees) {
      expect(JSON.stringify(restoredAt(snapshot, actionIndex).game.toJSON()), `action ${actionIndex}`).toBe(tree);
    }
  });

  it('rewinds again from a restored game, and plays on from it', () => {
    const runner = newRunner();
    const trees = play(runner, 30);
    const restored = restoredAt(reloaded(runner.getSnapshot()), 20);

    const again = restoredAt(reloaded(restored.getSnapshot()), 7);
    expect(JSON.stringify(again.game.toJSON())).toBe(trees.get(7));

    const replayed = play(restored, 12, 5);
    const later = reloaded(restored.getSnapshot());
    for (const [actionIndex, tree] of [...trees].filter(([index]) => index <= 20).concat([...replayed])) {
      expect(JSON.stringify(restoredAt(later, actionIndex).game.toJSON()), `action ${actionIndex}`).toBe(tree);
    }
  });

  it('restores a newest checkpoint refreshed without an action, and the one before it', () => {
    const runner = newRunner();
    const trees = play(runner, 6);
    runner.game.deck.first(Card)!.putInto(runner.game.hand);
    runner.getSnapshot();
    runner.game.tally = { z: 26 };
    const changed = JSON.stringify(runner.game.toJSON());
    runner.getSnapshot();
    play(runner, 4);

    const snapshot = reloaded(runner.getSnapshot());
    expect(JSON.stringify(restoredAt(snapshot, 6).game.toJSON())).toBe(changed);
    expect(JSON.stringify(restoredAt(snapshot, 5).game.toJSON())).toBe(trees.get(5));
  });

  it('rolls a failed action after an undo back to the board the undo restored', () => {
    const runner = newRunner();
    play(runner, 14, 0, ['flash', 'draw']);
    const restored = restoredAt(reloaded(runner.getSnapshot()), 7, true);
    const undone = JSON.stringify(restored.game.toJSON());
    expect(undone).not.toContain('animationEvents');

    const seat = restored.game.getFlowState()!.currentPlayer!;
    expect(restored.performAction('boom', seat, {}).success).toBe(false);

    expect(JSON.stringify(restored.game.toJSON())).toBe(undone);
  });

  it('refuses to restore a checkpoint whose stored changes no longer rebuild its board', () => {
    const runner = newRunner();
    play(runner, 10);
    const snapshot = reloaded(runner.getSnapshot());
    const window = snapshot.actionCheckpoints!;
    const [id, record] = Object.entries(window.older[4].changes).find(([, value]) => value !== null)!;
    window.older[4].changes[id] = { ...record!, attributes: { ...record!.attributes, rank: -1 } };

    expect(() => restoredAt(snapshot, 4)).toThrow(/cannot be restored.*does not match/s);
    expect(JSON.stringify(restoredAt(snapshot, 5).game.toJSON())).toBe(JSON.stringify(snapshotTree(reloaded(restoredAt(snapshot, 5).getSnapshot()))));
  });

  it('refuses a save whose checkpoints each hold a whole board, written by an older engine', () => {
    const runner = newRunner();
    play(runner, 2);
    const tree = runner.game.toJSON();
    const { actionCheckpoints: _window, ...rest } = runner.getSnapshot();
    const old = { ...rest, actionCheckpoints: { baseIndex: 0, entries: [{ state: tree }, { state: tree }, { state: tree }] } };

    expect(() => GameRunner.fromSnapshot(old as unknown as GameStateSnapshot, TableGame)).toThrow(/older version of BoardSmith.*whole board/s);
    expect(() => restoredAt(old as unknown as GameStateSnapshot, 1)).toThrow(/older version of BoardSmith.*whole board/s);
  });
});
