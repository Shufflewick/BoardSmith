// Dev-host only: the session layer must never import this; it reports through callbacks the dev host supplies.

export const MAX_LOG_ENTRIES = 300;

export interface LogEntry {
  severity: 'error' | 'warning' | 'info';
  message: string;
  source: string;
  timestamp: number;
}

let entries: LogEntry[] = [];

export function record(severity: LogEntry['severity'], message: string, source: string): void {
  entries.push({ severity, message, source, timestamp: Date.now() });
  if (entries.length > MAX_LOG_ENTRIES) {
    entries.shift();
  }
}

export function getEntries(): readonly LogEntry[] {
  return [...entries];
}

export function clearEntries(): void {
  entries = [];
}
