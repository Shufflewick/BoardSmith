import { actionCountOf, checkpointCount, snapshotTree, type GameStateSnapshot } from './snapshot.js';

function jsonByteLength(value: unknown): number {
  if (value === undefined) return 0;
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

export interface SnapshotSizeMeasurement {
  /** Total serialized size of the snapshot, in bytes. */
  totalBytes: number;
  /** The element tree (`snapshotTree`), stored once. */
  treeBytes: number;
  /**
   * What the retained checkpoints older than the newest add: what each one's
   * action changed, and its flow state and counters. The newest checkpoint,
   * and the board held while picks are open, are fixed bytes.
   */
  checkpointBytes: number;
  /** How many checkpoints are retained right now. */
  checkpointCount: number;
  /** `snapshot.actionHistory` — grows with the game, but per action, not per tree. */
  actionHistoryBytes: number;
  /**
   * Whether the game has dropped actions from the front of its history
   * (`checkpoints: { actionHistory: 'undo' }`). Its history then stays about
   * the size it is, and `projectSnapshotSize` holds that term flat.
   */
  actionHistoryTrimmed: boolean;
  /**
   * `snapshot.messageLog`, stored once per snapshot.
   *
   * Not part of `treeBytes`, so a narration-heavy game with a small tree can
   * still have a large snapshot.
   */
  messageLogBytes: number;
  /**
   * How many actions the measured game had taken, dropped history entries
   * included.
   *
   * The denominator for every per-action rate in `projectSnapshotSize`.
   * `checkpointCount` is not a substitute: a `checkpoints: { max }` policy
   * caps it below the action count.
   */
  observedActionCount: number;
  /**
   * Average cost of ONE retained checkpoint older than the newest, in bytes:
   * what a retained action adds. `0` when none is retained.
   */
  bytesPerCheckpoint: number;
}

/** Measure where a snapshot's bytes actually are. */
export function measureSnapshotSize(snapshot: GameStateSnapshot): SnapshotSizeMeasurement {
  const older = snapshot.actionCheckpoints?.older ?? [];
  const checkpointBytes = older.length === 0 ? 0 : jsonByteLength(older);
  return {
    totalBytes: jsonByteLength(snapshot),
    treeBytes: jsonByteLength(snapshotTree(snapshot)),
    checkpointBytes,
    checkpointCount: checkpointCount(snapshot.actionCheckpoints),
    actionHistoryBytes: jsonByteLength(snapshot.actionHistory),
    actionHistoryTrimmed: (snapshot.actionHistoryBase ?? 0) > 0,
    messageLogBytes: jsonByteLength(snapshot.messageLog),
    observedActionCount: actionCountOf(snapshot),
    bytesPerCheckpoint: older.length === 0 ? 0 : Math.round(checkpointBytes / older.length),
  };
}
