import { describe, it, expect } from 'vitest';
import {
  Game,
  Player,
  Piece,
  Space,
  Action,
  actionStep,
  type GameOptions,
} from '../engine/index.js';
import { GameRunner } from '../runtime/index.js';
import { snapshotTree } from '../engine/utils/index.js';
import type { TutorialDefinition, TutorialProgress } from '../engine/tutorial/types.js';

class Pawn extends Piece<TutorialGame> {}
class Square extends Space<TutorialGame> {}

class TutorialGame extends Game<TutorialGame, Player> {
  a!: Square;
  b!: Square;

  constructor(options: GameOptions) {
    super(options);

    this.a = this.create(Square, 'a');
    this.b = this.create(Square, 'b');
    this.a.create(Pawn, 'pawn');

    this.registerAction(
      Action.create('movePawn')
        .execute((_args, ctx) => {
          const game = ctx.game as TutorialGame;
          const pawn = game.all(Pawn)[0];
          if (!pawn) return { success: false };
          const target = pawn.parent === game.a ? game.b : game.a;
          pawn.putInto(target);
          return { success: true };
        })
    );

    this.setFlow(
      {
        root: actionStep({
          actions: ['movePawn'],
          player: (ctx) => ctx.game.getPlayer(1)!,
          repeatUntil: () => false,
          maxMoves: 10,
        }),
      }
    );
  }
}

const TUTORIAL_DEF: TutorialDefinition = {
  learnerSeat: 1,
  steps: [
    { id: 's1', gate: { action: 'movePawn' } },
    { id: 's2', gate: { action: 'movePawn' } },
  ],
};

function buildRunner(withTutorial = false): GameRunner<TutorialGame> {
  const runner = new GameRunner<TutorialGame>({
    GameClass: TutorialGame,
    gameType: 'tutorial-test',
    gameOptions: {
      playerCount: 1,
      seed: 'tut-test-seed',
      ...(withTutorial ? { tutorial: TUTORIAL_DEF } : {}),
    },
  });
  runner.start();
  return runner;
}

describe('tutorialProgress serialization round-trip', () => {
  it('survives runner.getSnapshot() → GameRunner.fromSnapshot() byte-identically', () => {
    const runner = buildRunner();

    const progressBefore: TutorialProgress = { stepId: 's1', status: 'running' };
    runner.game.tutorialProgress.set(1, progressBefore);

    const snapshot = runner.getSnapshot();

    const snapshotJson = JSON.parse(JSON.stringify(snapshot));

    const restored = GameRunner.fromSnapshot<TutorialGame>(snapshotJson, TutorialGame);

    expect(restored.game.tutorialProgress).toBeInstanceOf(Map);

    expect(restored.game.tutorialProgress.has(1)).toBe(true);
    expect(restored.game.tutorialProgress.has('1' as unknown as number)).toBe(false);

    const restoredProgress = restored.game.tutorialProgress.get(1);
    expect(restoredProgress).toBeDefined();
    expect(restoredProgress?.stepId).toBe('s1');
    expect(restoredProgress?.status).toBe('running');
  });

  it('preserves tutorialProgress for multiple seats simultaneously', () => {
    const runner = buildRunner();

    runner.game.tutorialProgress.set(1, { stepId: 's1', status: 'running' });
    runner.game.tutorialProgress.set(2, { stepId: 's2', status: 'completed' });

    const snapshot = runner.getSnapshot();
    const snapshotJson = JSON.parse(JSON.stringify(snapshot));
    const restored = GameRunner.fromSnapshot<TutorialGame>(snapshotJson, TutorialGame);

    expect(restored.game.tutorialProgress.size).toBe(2);
    expect(restored.game.tutorialProgress.get(1)?.stepId).toBe('s1');
    expect(restored.game.tutorialProgress.get(2)?.status).toBe('completed');
  });

  it('round-trips an empty Map without error (initial game state)', () => {
    const runner = buildRunner();

    const snapshot = runner.getSnapshot();
    const snapshotJson = JSON.parse(JSON.stringify(snapshot));
    const restored = GameRunner.fromSnapshot<TutorialGame>(snapshotJson, TutorialGame);

    expect(restored.game.tutorialProgress).toBeInstanceOf(Map);
    expect(restored.game.tutorialProgress.size).toBe(0);
  });

  it('tutorialDefinition is NOT in the snapshot (must not serialize)', () => {
    const runner = buildRunner(true );
    expect(runner.game.tutorialDefinition).toBeDefined();
    expect(runner.game.tutorialDefinition?.steps).toHaveLength(2);

    const snapshot = runner.getSnapshot();
    const snapshotJson = JSON.parse(JSON.stringify(snapshot));

    const stateJson = JSON.stringify(snapshotTree(snapshotJson));
    expect(stateJson).not.toContain('tutorialDefinition');

    const restored = GameRunner.fromSnapshot<TutorialGame>(snapshotJson, TutorialGame);
    expect(restored.game.tutorialDefinition).toBeUndefined();
  });
});

describe('tutorialProgress undo rewind', () => {
  it('restores progress to the boundary value captured at the undo checkpoint', () => {
    const runner = buildRunner();

    // Re-capture checkpoint 0 so the undo target carries 's1' progress
    runner.game.tutorialProgress.set(1, { stepId: 's1', status: 'running' });
    runner.captureCheckpoint();

    const result = runner.performAction('movePawn', 1, {});
    expect(result.success).toBe(true);

    runner.game.tutorialProgress.set(1, { stepId: 's2', status: 'running' });
    expect(runner.game.tutorialProgress.get(1)?.stepId).toBe('s2');

    runner.captureCheckpoint();

    const snapshot = runner.getSnapshot();
    const snapshotJson = JSON.parse(JSON.stringify(snapshot));

    const undoneRunner = GameRunner.fromCheckpoint<TutorialGame>(
      snapshotJson,
      0,
      TutorialGame
    );
    expect(undoneRunner).not.toBeNull();

    const progressAfterUndo = undoneRunner!.game.tutorialProgress.get(1);
    expect(progressAfterUndo?.stepId).toBe('s1');
    expect(progressAfterUndo?.status).toBe('running');
  });

  it('undo to a checkpoint with no progress yields an empty Map', () => {
    const runner = buildRunner();

    runner.performAction('movePawn', 1, {});

    runner.game.tutorialProgress.set(1, { stepId: 's1', status: 'running' });
    runner.captureCheckpoint();

    const snapshot = runner.getSnapshot();
    const snapshotJson = JSON.parse(JSON.stringify(snapshot));

    const undoneRunner = GameRunner.fromCheckpoint<TutorialGame>(
      snapshotJson,
      0,
      TutorialGame
    );
    expect(undoneRunner).not.toBeNull();

    expect(undoneRunner!.game.tutorialProgress).toBeInstanceOf(Map);
    expect(undoneRunner!.game.tutorialProgress.size).toBe(0);
  });
});

describe('tutorialProgress MCTS clone', () => {
  it('new GameClass(options) + loadSerializedState carries root progress', () => {
    const runner = buildRunner(true );

    runner.game.tutorialProgress.set(1, { stepId: 's1', status: 'running' });

    const snapshot = runner.getSnapshot();
    const snapshotJson = JSON.parse(JSON.stringify(snapshot));

    // Mirrors MCTS restoreGame in mcts-bot.ts: a fresh instance plus loadSerializedState
    const cloneOptions = snapshotJson.gameOptions ?? {
      playerCount: snapshotTree(snapshotJson).settings.playerCount as number,
      playerNames: snapshotTree(snapshotJson).settings.playerNames as string[],
      seed: snapshotJson.seed,
    };
    const clone = new TutorialGame(cloneOptions);
    clone.loadSerializedState(snapshotTree(snapshotJson));

    expect(clone.tutorialProgress).toBeInstanceOf(Map);
    expect(clone.tutorialProgress.has(1)).toBe(true);
    expect(clone.tutorialProgress.get(1)?.stepId).toBe('s1');
    expect(clone.tutorialProgress.get(1)?.status).toBe('running');
  });

  it('MCTS clone does NOT carry tutorialDefinition (it is un-serialized static config)', () => {
    const runner = buildRunner(true );
    runner.game.tutorialProgress.set(1, { stepId: 's1', status: 'running' });

    const snapshot = runner.getSnapshot();
    const snapshotJson = JSON.parse(JSON.stringify(snapshot));

    const cloneOptions = snapshotJson.gameOptions ?? {
      playerCount: snapshotTree(snapshotJson).settings.playerCount as number,
      playerNames: snapshotTree(snapshotJson).settings.playerNames as string[],
      seed: snapshotJson.seed,
    };

    const clone = new TutorialGame(cloneOptions);
    clone.loadSerializedState(snapshotTree(snapshotJson));

    // The bot never advances the tutorial, so a clone without its definition is by design
    expect(clone.tutorialDefinition).toBeUndefined();

    expect(clone.tutorialProgress.get(1)?.stepId).toBe('s1');
  });
});

describe('tutorialDefinition threading', () => {
  it('game.tutorialDefinition is set when options.tutorial is provided', () => {
    const runner = buildRunner(true );

    expect(runner.game.tutorialDefinition).toBeDefined();
    expect(runner.game.tutorialDefinition).toBe(TUTORIAL_DEF);
    expect(runner.game.tutorialDefinition?.steps).toHaveLength(2);
    expect(runner.game.tutorialDefinition?.steps[0]?.id).toBe('s1');
  });

  it('game.tutorialDefinition is undefined when no tutorial in options', () => {
    const runner = buildRunner(false );
    expect(runner.game.tutorialDefinition).toBeUndefined();
  });

  it('Object.keys(game) includes tutorialProgress; tutorialDefinition is NOT serialized by toJSON', () => {
    const runner = buildRunner(true );
    const keys = Object.keys(runner.game);
    expect(keys).toContain('tutorialProgress');
    const snapshot = runner.getSnapshot();
    const snapshotJson = JSON.parse(JSON.stringify(snapshot));
    const stateKeys = Object.keys(snapshotTree(snapshotJson).attributes ?? {});
    expect(stateKeys).not.toContain('tutorialDefinition');
  });

  it('tutorialDefinition is in Game.unserializableAttributes', () => {
    const unser = (TutorialGame as unknown as { unserializableAttributes: string[] }).unserializableAttributes;
    expect(unser).toContain('tutorialDefinition');
    expect(unser).not.toContain('tutorialProgress');
  });
});
