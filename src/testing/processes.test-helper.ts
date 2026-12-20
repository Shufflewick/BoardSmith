import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

export interface ListedProcess {
  pid: number;
  ppid: number;
  command: string;
}

// Command lines with / for \, so a test can match a path on every platform.
export function listProcesses(): ListedProcess[] {
  if (process.platform === 'win32') {
    // Windows has no ps; CIM is what reports each process's parent and command line.
    const script = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.CommandLine -replace '\\s', ' ')" }`;
    // By its full path, since a test may have narrowed PATH to a sandbox's tools.
    const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return parseRows(execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf-8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 }))
      .map((row) => ({ ...row, command: row.command.replaceAll('\\', '/') }));
  }
  return parseRows(execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf-8' }));
}

function parseRows(table: string): ListedProcess[] {
  return table
    .trim()
    .split(/\r?\n/)
    .map((line) => {
      const [, pid, ppid, command] = /^\s*(\d+)\s+(\d+)\s?(.*)$/.exec(line)!;
      return { pid: Number(pid), ppid: Number(ppid), command };
    });
}

export function processesMentioning(text: string): ListedProcess[] {
  const wanted = text.replaceAll('\\', '/');
  return listProcesses().filter((entry) => entry.pid !== process.pid && entry.command.includes(wanted) && !/\bps -axo\b|Get-CimInstance/.test(entry.command));
}

export function descendants(root: number, rows: ListedProcess[] = listProcesses()): number[] {
  const found = new Set<number>();
  // A Windows parent id can name a reused pid, so a walk could cycle without the seen set.
  for (let frontier = [root]; frontier.length > 0; ) {
    frontier = rows.filter((row) => frontier.includes(row.ppid) && row.pid !== root && !found.has(row.pid)).map((row) => row.pid);
    for (const pid of frontier) found.add(pid);
  }
  return [...found];
}

// Windows has no exit by signal: a process that re-raises one to itself ends there with code 1.
export function endedBy(signal: NodeJS.Signals): { code: number | null; signal: NodeJS.Signals | null } {
  return process.platform === 'win32' ? { code: 1, signal: null } : { code: null, signal };
}
