// Serialization utilities
export {
  serializeAction,
  deserializeAction,
  isSerializedReference,
  type SerializedReference,
} from '../engine/utils/serializer.js';

// State snapshots
export {
  createSnapshot,
  createSeatSnapshot,
  createPlayerView,
  createAllPlayerViews,
  type GameStateSnapshot,
  type PlayerStateView,
  type CheckpointPolicy,
  type UndoPolicy,
} from '../engine/utils/snapshot.js';

// Game runner (runtime-specific)
export {
  GameRunner,
  type GameRunnerOptions,
  type RunnerCheckpointPolicy,
  type ActionExecutionResult,
} from './runner.js';

// History entry types (used by callers that invoke GameRunner.replay)
export type { SerializedAction, SerializedSeatExpiry, HistoryEntry } from '../engine/action/types.js';
