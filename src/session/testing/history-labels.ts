import { isSeatExpiry, isSeatUndo } from '../../engine/index.js';
import type { HistoryEntry, SerializedAction } from '../../engine/action/types.js';

export function historyLabels(history: readonly HistoryEntry[]): string[] {
  return history.map((entry) => ('name' in entry ? `${entry.name}:${entry.player}` : `${entry.kind}:${entry.player}`));
}

export function recordedAction(history: readonly HistoryEntry[], index: number): SerializedAction {
  const entry = history[index];
  if (entry === undefined) throw new Error(`The history has ${history.length} entries, so there is none at index ${index}.`);
  if (isSeatExpiry(entry)) throw new Error(`The entry at index ${index} is seat ${entry.player}'s expiry, not an action.`);
  if (isSeatUndo(entry)) throw new Error(`The entry at index ${index} is seat ${entry.player}'s undo, not an action.`);
  return entry;
}
