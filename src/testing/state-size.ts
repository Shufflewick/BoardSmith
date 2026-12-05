// Saved size is the tree once, plus what each retained action changed, plus history and log (#804, #1939).

import { checkpointCount } from '../engine/index.js';
import { snapshotTree, type GameStateSnapshot } from '../engine/utils/index.js';
import { actionCountOf } from '../engine/utils/snapshot.js';
import { parsePositiveWholeNumber } from '../utils/positive-whole-number.js';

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

/**
 * Project what this game's snapshot will weigh after `actionCount` total
 * actions, from a measurement taken at any point in the game. This is the
 * number to assert against a host's limit; a measurement taken a few actions
 * in says little on its own.
 *
 * Assumes the tree stays roughly the size it is now, and that the measured
 * actions changed as much as later ones will. The tree and the newest
 * checkpoint count once; each older retained checkpoint adds
 * `bytesPerCheckpoint`, or a whole tree when the measurement held none older,
 * since nothing then shows what an action changes. With no `maxCheckpoints` it
 * projects full history, one checkpoint per action, which is what
 * `boardsmith dev` keeps. Pass the most checkpoints the game retains (a
 * hosted table: the longest turn plus one, or the game's `checkpoints.max`)
 * to cap the checkpoint term.
 *
 * The result still grows linearly with `actionCount` through two terms: the
 * action history (unless the game sets `checkpoints: { actionHistory: 'undo' }`)
 * and the message log, which on a long enough narrated game becomes the
 * dominant term.
 */
export function projectSnapshotSize(
  measurement: SnapshotSizeMeasurement,
  actionCount: number,
  options?: {
    maxCheckpoints?: number;
    /**
     * How big the message log will be, in bytes, at `actionCount` actions.
     *
     * Defaults to the measured rate, `messageLogBytes / observedActionCount x
     * actionCount`, which is only right when the measured game played the actions
     * that wrote its log. For a fixture that seeds its log directly, pass the
     * real figure; `measurement.messageLogBytes` is right when the log is already
     * at its final size.
     */
    messageLogBytes?: number;
  },
): number {
  const perCheckpoint = measurement.bytesPerCheckpoint || measurement.treeBytes;
  const retained = Math.min(actionCount + 1, options?.maxCheckpoints ?? Number.POSITIVE_INFINITY);
  const fixed =
    measurement.totalBytes -
    measurement.checkpointBytes -
    measurement.actionHistoryBytes -
    measurement.messageLogBytes;

  // Divides by actions taken, not checkpoints kept: under a max policy those differ by orders of magnitude.
  const observed = Math.max(1, measurement.observedActionCount);
  const historyBytes = measurement.actionHistoryTrimmed
    ? measurement.actionHistoryBytes
    : (measurement.actionHistoryBytes / observed) * actionCount;
  const logBytes =
    options?.messageLogBytes ?? (measurement.messageLogBytes / observed) * actionCount;

  return Math.round(fixed + Math.max(0, retained - 1) * perCheckpoint + historyBytes + logBytes);
}

/**
 * Fail unless the measured snapshot fits `budgetBytes`, the most a host lets a
 * saved game weigh.
 *
 * The budget is the host's to publish, so it is a required argument: read it
 * from where your host publishes it rather than copying the number into the
 * test, where it goes stale when the host changes it. The failure names the
 * measured size, the budget, and where the bytes went.
 *
 * ```ts
 * assertStateBudget(measureSnapshotSize(runner.getSnapshot()), hostBudgetBytes);
 * ```
 */
export function assertStateBudget(measurement: SnapshotSizeMeasurement, budgetBytes: number): void {
  try {
    parsePositiveWholeNumber("assertStateBudget's budgetBytes", String(budgetBytes));
  } catch (error) {
    throw new Error(`${(error as Error).message} Check where the test reads the budget from.`);
  }
  if (measurement.totalBytes <= budgetBytes) return;
  const bytes = (n: number) => `${n.toLocaleString('en-US')} bytes`;
  throw new Error(
    `The saved game state is ${bytes(measurement.totalBytes)}, over the host's budget of ${bytes(budgetBytes)}.\n` +
      `  game tree:      ${bytes(measurement.treeBytes)}\n` +
      `  checkpoints:    ${measurement.checkpointCount} checkpoints, ${bytes(measurement.checkpointBytes)} in those older than the newest\n` +
      `  action history: ${bytes(measurement.actionHistoryBytes)}\n` +
      `  message log:    ${bytes(measurement.messageLogBytes)}\n` +
      'Shrink the game state (an uncapped message log and named-key objects are the usual causes), ' +
      'make each action change less of it, or cap a long turn\'s checkpoints with `checkpoints: { max }` ' +
      'on the game definition. See docs/state-size.md.',
  );
}
