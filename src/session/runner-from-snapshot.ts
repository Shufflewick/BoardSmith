import type { Game, GameClass, TutorialDefinition } from '../engine/index.js';
import {
  GameRunner,
  type GameStateSnapshot,
  type RunnerCheckpointPolicy,
  type UndoPolicy,
} from '../runtime/index.js';
import type { RestorePolicies } from '../runtime/runner.js';
import type { RandomnessPolicy } from '../engine/element/game.js';

interface RunnerPolicies {
  gameClass: GameClass;
  checkpoints?: RunnerCheckpointPolicy;
  undo?: UndoPolicy;
  tutorial?: TutorialDefinition;
  readonly randomness: RandomnessPolicy;
  readonly now?: number;
}

// Tutorials are unserializable and left out of snapshots, so every restore re-supplies them.
export function runnerFromSnapshot(snapshot: GameStateSnapshot, def: RunnerPolicies): GameRunner {
  const runner = GameRunner.fromSnapshot(
    snapshot,
    def.gameClass,
    // A host keeps the game from before a failed op, so a failed action changed nothing (#1254).
    { ...restorePolicies(def), discardsFailedOps: true },
  );
  return withHostState(runner, def);
}

export function restorePolicies(def: RestorePolicies): RestorePolicies {
  return { checkpoints: def.checkpoints, randomness: def.randomness, undo: def.undo };
}

export function withHostState<R extends GameRunner>(runner: R, def: Pick<RunnerPolicies, 'tutorial' | 'now'>): R {
  if (def.tutorial) {
    (runner.game as Game).tutorialDefinition = def.tutorial;
  }
  if (def.now !== undefined) runner.setNow(def.now);
  return runner;
}
