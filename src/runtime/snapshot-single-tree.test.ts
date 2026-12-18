import { describe, it, expect, vi } from 'vitest';
import { Game, Space, Piece, Player, Action, loop, eachPlayer, actionStep } from '../engine/index.js';
import { createActionCheckpoint, snapshotFlowState, snapshotTree, type GameStateSnapshot } from '../engine/utils/index.js';
import { GameRunner, type RunnerCheckpointPolicy } from './runner.js';

class Token extends Piece<BoardGame> {
  label!: string;
}
class Board extends Space<BoardGame> {}

class BoardGame extends Game<BoardGame, Player> {
  board!: Board;

  constructor(options: { playerCount: number; playerNames?: string[]; seed?: string }) {
    super(options);
    this.registerElements([Token, Board]);
    this.board = this.create(Board, 'board');
    for (let i = 0; i < 60; i++) this.board.create(Token, `token-${i}`, { label: `label-${i}` });
    this.registerActions(Action.create('pass').prompt('Pass').execute(() => ({ success: true })));
    this.setFlow({
      root: loop({ while: () => true, maxIterations: 100, do: eachPlayer({ do: actionStep({ actions: ['pass'] }) }) }),
    });
  }
}

function playedRunner(checkpoints?: RunnerCheckpointPolicy): GameRunner<BoardGame> {
  const runner = new GameRunner({
    GameClass: BoardGame,
    gameType: 'board-game',
    gameOptions: { playerCount: 2, playerNames: ['Alice', 'Bob'], seed: 'single-tree' },
    checkpoints,
  });
  runner.start();
  expect(runner.performAction('pass', 1, {}).success).toBe(true);
  return runner;
}

const bytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));

describe('a snapshot carries the element tree once (#804)', () => {
  it('reads the tree from the newest checkpoint and writes no separate state', () => {
    const runner = playedRunner();
    const snapshot = runner.getSnapshot();

    expect('state' in snapshot).toBe(false);
    expect(snapshotTree(snapshot)).toEqual(runner.game.toJSON());
  });

  it('shrinks the encoded snapshot: everything besides the tree is smaller than a second tree', () => {
    const snapshot = playedRunner().getSnapshot();
    const treeBytes = bytes(snapshotTree(snapshot));

    expect(bytes(snapshot) - treeBytes).toBeLessThan(treeBytes);
  });

  it('does not compile a snapshot with both places or neither', () => {
    const disabled = playedRunner({ enabled: false }).getSnapshot();
    const { state: _state, ...withoutTree } = disabled;
    // @ts-expect-error a snapshot may not carry the tree in both places
    const both: GameStateSnapshot = { ...disabled, actionCheckpoints: { baseIndex: 0, older: [], head: { ...createActionCheckpoint(playedRunner().game) } } };
    // @ts-expect-error a snapshot must carry the tree in one place
    const neither: GameStateSnapshot = withoutTree;
    expect([both, neither]).toHaveLength(2);
  });

  it('serializes the tree once per snapshot', () => {
    const runner = playedRunner();
    const toJSON = vi.spyOn(runner.game, 'toJSON');

    runner.getSnapshot();

    expect(toJSON).toHaveBeenCalledTimes(1);
  });

  it('carries the tree as state, once, when checkpoints are disabled', () => {
    const runner = playedRunner({ enabled: false });
    const toJSON = vi.spyOn(runner.game, 'toJSON');
    const snapshot = runner.getSnapshot();

    expect(toJSON).toHaveBeenCalledTimes(1);
    expect('actionCheckpoints' in snapshot).toBe(false);
    expect(snapshotTree(snapshot)).toEqual(runner.game.toJSON());
    const restored = GameRunner.fromSnapshot(JSON.parse(JSON.stringify(snapshot)) as GameStateSnapshot, BoardGame);
    expect(restored.game.toJSON()).toEqual(runner.game.toJSON());
  });

  it('restores from the newest checkpoint even when the restoring runner keeps none', () => {
    const runner = playedRunner();
    const snapshot = JSON.parse(JSON.stringify(runner.getSnapshot())) as GameStateSnapshot;

    const restored = GameRunner.fromSnapshot(snapshot, BoardGame, { checkpoints: { enabled: false } });

    expect(restored.game.toJSON()).toEqual(runner.game.toJSON());
    expect('state' in restored.getSnapshot()).toBe(true);
  });

  it('refuses a snapshot written by an older engine, which stored the tree twice', () => {
    const runner = playedRunner();
    const current = runner.getSnapshot();
    const old = { ...current, state: runner.game.toJSON() } as unknown as GameStateSnapshot;

    expect(() => GameRunner.fromSnapshot(old, BoardGame)).toThrow(/older version of BoardSmith/);
  });

  it('refuses a snapshot that carries no tree at all', () => {
    const disabled = playedRunner({ enabled: false }).getSnapshot();
    const { state: _state, ...withoutTree } = disabled as { state?: unknown };
    const emptyWindow = { ...withoutTree, actionCheckpoints: { baseIndex: 1, older: [] } };

    expect(() => GameRunner.fromSnapshot(withoutTree as GameStateSnapshot, BoardGame)).toThrow(/no element tree/);
    expect(() => GameRunner.fromSnapshot(emptyWindow as unknown as GameStateSnapshot, BoardGame)).toThrow(/no element tree/);
  });
});

describe('a snapshot carries the flow state once (#2033)', () => {
  const occurrences = (haystack: string, needle: string): number => haystack.split(needle).length - 1;

  it('stores the current flow state only in the newest checkpoint', () => {
    const runner = playedRunner();
    const snapshot = runner.getSnapshot();
    const flow = JSON.stringify(runner.game.getFlowState());

    expect(occurrences(JSON.stringify(snapshot), flow)).toBe(1);
    expect(snapshotFlowState(snapshot)).toEqual(runner.game.getFlowState());
  });

  it('carries the flow state beside the tree when checkpoints are disabled', () => {
    const runner = playedRunner({ enabled: false });
    const snapshot = runner.getSnapshot();

    expect(snapshotFlowState(snapshot)).toEqual(runner.game.getFlowState());
  });

  it('restores the flow position from the newest checkpoint and plays on', () => {
    const runner = playedRunner();
    const restored = GameRunner.fromSnapshot(JSON.parse(JSON.stringify(runner.getSnapshot())) as GameStateSnapshot, BoardGame);

    expect(restored.game.getFlowState()).toEqual(runner.game.getFlowState());
    expect(restored.performAction('pass', 2, {}).success).toBe(true);
  });

  it('refuses, readably, a snapshot whose checkpoints an older engine wrote', () => {
    const current = playedRunner().getSnapshot();
    const wholeTrees = { ...current, actionCheckpoints: { baseIndex: 0, entries: [] } } as unknown as GameStateSnapshot;
    const noHead = { ...current, actionCheckpoints: { baseIndex: 1, older: [] } } as unknown as GameStateSnapshot;

    expect(() => snapshotFlowState(wholeTrees)).toThrow(/older version of BoardSmith/);
    expect(() => snapshotFlowState(noHead)).toThrow(/no element tree/);
  });

  it('does not compile a checkpointed snapshot that also carries the flow state', () => {
    const snapshot = playedRunner().getSnapshot();
    // @ts-expect-error the newest checkpoint already holds the flow state
    const twice: GameStateSnapshot = { ...snapshot, flowState: playedRunner().game.getFlowState() };
    expect(twice).toBeDefined();
  });
});
