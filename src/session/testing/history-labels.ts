import { isExternalResult, isSeatExpiry, isSeatUndo } from '../../engine/index.js';
import { isDebugEdit, type HistoryEntry, type SerializedAction } from '../../engine/action/types.js';

export function historyLabels(history: readonly HistoryEntry[]): string[] {
  return history.map((entry) => {
    if ('name' in entry) return `${entry.name}:${entry.player}`;
    if (isExternalResult(entry)) return `${entry.kind}:${entry.step}`;
    return isDebugEdit(entry) ? `${entry.kind}:${entry.edit.type}` : `${entry.kind}:${entry.player}`;
  });
}

export function recordedAction(history: readonly HistoryEntry[], index: number): SerializedAction {
  const entry = history[index];
  if (entry === undefined) throw new Error(`The history has ${history.length} entries, so there is none at index ${index}.`);
  if (isSeatExpiry(entry)) throw new Error(`The entry at index ${index} is seat ${entry.player}'s expiry, not an action.`);
  if (isSeatUndo(entry)) throw new Error(`The entry at index ${index} is seat ${entry.player}'s undo, not an action.`);
  if (isExternalResult(entry)) throw new Error(`The entry at index ${index} is the result of step '${entry.step}', not an action.`);
  if (isDebugEdit(entry)) throw new Error(`The entry at index ${index} is a debug panel edit (${entry.edit.type}), not an action.`);
  return entry;
}
