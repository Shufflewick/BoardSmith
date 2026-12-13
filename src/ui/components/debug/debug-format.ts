import type { HistoryEntry } from '../../composables/useDebugBridge.js';
import type { DebugEdit } from '../../../engine/action/types.js';
import { formatActionName } from '../../composables/actionControllerHelpers.js';

export function getTypeColor(value: unknown): string {
  if (value === null) return 'var(--bsg-danger)';
  if (value === undefined) return 'var(--bsg-away)';
  if (typeof value === 'string') return 'var(--bsg-ok)';
  if (typeof value === 'number') return 'var(--bsg-accent)';
  if (typeof value === 'boolean') return 'var(--bsg-warn)';
  if (Array.isArray(value)) return 'var(--bsg-ink-2)';
  if (typeof value === 'object') return 'var(--bsg-accent-2)';
  return 'var(--bsg-ink)';
}

export function formatValue(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') return `"${value}"`;
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (Array.isArray(value)) return `Array(${value.length})`;
  if (typeof value === 'object') return `{${Object.keys(value as object).length} keys}`;
  return String(value);
}

export function isExpandable(value: unknown): boolean {
  return value !== null && typeof value === 'object';
}

export function formatConditionValue(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'boolean') return value.toString();
  if (typeof value === 'number') return value.toString();
  if (typeof value === 'string') return `"${value}"`;
  if (Array.isArray(value)) return `[${value.length} items]`;
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export function formatHistoryEntry(entry: HistoryEntry): string {
  if ('name' in entry) return formatActionName(entry.name);
  switch (entry.kind) {
    case 'externalResult': return `Result of ${entry.step} applied`;
    case 'seatExpiry': return 'Time ran out (seat closed)';
    case 'seatUndo': return 'Undid its last action';
    case 'debugEdit': return `Debug: ${describeDebugEdit(entry.edit)}`;
  }
}

function describeDebugEdit(edit: DebugEdit): string {
  switch (edit.type) {
    case 'move': return `moved #${edit.elementId} into #${edit.destinationId}`;
    case 'shuffle': return `shuffled #${edit.spaceId}`;
    case 'reorder': return `put #${edit.elementId} at place ${edit.targetIndex + 1}`;
    case 'setAttribute': return `set ${edit.attribute} of #${edit.elementId} to ${edit.value === null ? 'none' : JSON.stringify(edit.value)}`;
  }
}

export function formatActionArgs(args: Record<string, unknown>): string {
  if (!args || Object.keys(args).length === 0) return '';

  const parts: string[] = [];
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined || value === null) continue;
    if (typeof value === 'object') {
      const obj = value as Record<string, unknown>;
      if (obj.__elementRef) {
        parts.push(`${key}: ${obj.__elementRef}`);
      } else if (obj.__elementId) {
        parts.push(`${key}: #${obj.__elementId}`);
      } else {
        parts.push(`${key}: ${JSON.stringify(value)}`);
      }
    } else {
      parts.push(`${key}: ${value}`);
    }
  }
  return parts.join(', ');
}

export function formatTimestamp(timestamp?: number): string {
  if (!timestamp) return '';
  return new Date(timestamp).toLocaleTimeString();
}

export function formatState(state: unknown): string {
  if (!state) return 'No state available';
  try {
    return JSON.stringify(state, null, 2);
  } catch {
    return 'Error formatting state';
  }
}
