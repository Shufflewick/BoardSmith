// Saved size is the tree once, plus what each retained action changed, plus history and log (#804, #1939).

import { parsePositiveWholeNumber } from '../utils/positive-whole-number.js';
import type { SnapshotSizeMeasurement } from '../engine/utils/snapshot-size.js';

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
