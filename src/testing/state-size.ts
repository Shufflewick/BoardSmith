// Saved size is roughly the tree times the checkpoints in the longest turn, plus history and log (#804).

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
  /** The element tree (`snapshotTree`). The thing that gets multiplied. */
  treeBytes: number;
  /** All retained per-action checkpoints, in total. */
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
   * `snapshot.messageLog` — the message log, stored once per snapshot.
   *
   * Broken out because it is the term most likely to dominate a narration-heavy
   * game while looking like nothing in the tree measurement: it is NOT part of
   * `treeBytes`, so a game whose tree measures 4 KB can still be megabytes.
   * Attribute it explicitly rather than inferring it from the remainder.
   */
  messageLogBytes: number;
  /**
   * How many actions the measured game had actually taken, dropped history
   * entries included.
   *
   * The denominator for every per-action rate in `projectSnapshotSize`. Using
   * `checkpointCount` instead is wrong under a `checkpoints: { max }` policy,
   * where the retained count is capped far below the action count — it inflated
   * the per-action rates by exactly the ratio between them.
   */
  observedActionCount: number;
  /**
   * Average cost of ONE retained checkpoint, in bytes: the per-action
   * multiplier. `0` when nothing is retained (checkpointing disabled).
   */
  bytesPerCheckpoint: number;
}

/** Measure where a snapshot's bytes actually are. */
export function measureSnapshotSize(snapshot: GameStateSnapshot): SnapshotSizeMeasurement {
  const count = checkpointCount(snapshot.actionCheckpoints);
  const checkpointBytes = jsonByteLength(snapshot.actionCheckpoints);
  return {
    totalBytes: jsonByteLength(snapshot),
    treeBytes: jsonByteLength(snapshotTree(snapshot)),
    checkpointBytes,
    checkpointCount: count,
    actionHistoryBytes: jsonByteLength(snapshot.actionHistory),
    actionHistoryTrimmed: (snapshot.actionHistoryBase ?? 0) > 0,
    messageLogBytes: jsonByteLength(snapshot.messageLog),
    observedActionCount: actionCountOf(snapshot),
    bytesPerCheckpoint: count === 0 ? 0 : Math.round(checkpointBytes / count),
  };
}

/**
 * Project what this game's snapshot will weigh after `actionCount` total
 * actions, from a measurement taken at any point in the game.
 *
 * This is the number to assert against a host's limit — a measurement taken
 * five actions in says almost nothing on its own, which is exactly why
 * measuring during development has historically missed the problem.
 *
 * Assumes the tree stays roughly the size it is now (true for most games:
 * pieces move rather than multiply). With no `maxCheckpoints` it projects full
 * history, one checkpoint per action, which is what `boardsmith dev` keeps.
 * Pass the most checkpoints the game retains (a hosted table: the longest turn
 * plus one, or the game's `checkpoints.max`) and the CHECKPOINT term is capped
 * with it.
 *
 * The result is NOT flat in `actionCount` even then. Two terms still grow
 * linearly: the action history (unless the game keeps only what undo reads,
 * `checkpoints: { actionHistory: 'undo' }`), and the message log. Capping checkpoints
 * removed the log's multiplier, not the log's growth — a game that narrates
 * every action accumulates that text forever, and on a long enough game it
 * becomes the dominant term on its own. That is a real remaining limit, not a
 * modelling artifact, so this projection reports it rather than flattening it.
 */
export function projectSnapshotSize(
  measurement: SnapshotSizeMeasurement,
  actionCount: number,
  options?: {
    maxCheckpoints?: number;
    /**
     * How big the message log will be, in bytes, at `actionCount` actions.
     *
     * Defaults to growing at the measured rate,
     * `messageLogBytes / observedActionCount x actionCount`. That inference is
     * only meaningful when the measured game PLAYED the actions that wrote its
     * log. A fixture that constructs an end-state directly — seeding a whole
     * season of narration and then taking a handful of actions — has a measured
     * rate inflated by exactly the ratio between the two, and projecting on it
     * overstates the total by an order of magnitude.
     *
     * Pass the real figure in that case. `measurement.messageLogBytes` is the
     * right value when the fixture's log is already at its final size.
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

  return Math.round(fixed + retained * perCheckpoint + historyBytes + logBytes);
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
      `  game tree:      ${bytes(measurement.treeBytes)}${measurement.checkpointCount > 0 ? ' (the newest checkpoint, counted below)' : ''}\n` +
      `  checkpoints:    ${measurement.checkpointCount} checkpoints, ${bytes(measurement.checkpointBytes)}\n` +
      `  action history: ${bytes(measurement.actionHistoryBytes)}\n` +
      `  message log:    ${bytes(measurement.messageLogBytes)}\n` +
      'Shrink the game state (an uncapped message log and named-key objects are the usual causes), ' +
      'or cap a long turn\'s checkpoints with `checkpoints: { max }` on the game definition. See docs/state-size.md.',
  );
}
