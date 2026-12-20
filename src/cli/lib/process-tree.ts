import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

// Windows has no process groups, so taskkill /T walks the process and everything it started.
export function killTreeWindows(pid: number): Promise<void> {
  const systemRoot = process.env.SystemRoot;
  const candidate = systemRoot ? join(systemRoot, 'System32', 'taskkill.exe') : undefined;
  const command = candidate && existsSync(candidate) ? candidate : 'taskkill';
  return new Promise((done) => {
    const killer = spawn(command, ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    killer.once('error', () => done());
    killer.once('close', () => done());
  });
}

const STOP_SIGNALS = ['SIGINT', 'SIGTERM'] as const;
type StopSignal = (typeof STOP_SIGNALS)[number];

const STOP_MESSAGE = 'boardsmithStop';

function stopSignalOf(message: unknown): StopSignal | undefined {
  if (typeof message !== 'object' || message === null) return undefined;
  const signal = (message as Record<string, unknown>)[STOP_MESSAGE];
  return STOP_SIGNALS.find((name) => name === signal);
}

// The IPC message stands in for the signal on Windows, where one process cannot signal another without ending it outright.
export function onStopSignal(handler: (signal: NodeJS.Signals) => void): () => void {
  const onMessage = (message: unknown) => {
    const signal = stopSignalOf(message);
    if (signal) handler(signal);
  };
  for (const signal of STOP_SIGNALS) process.on(signal, handler);
  process.on('message', onMessage);
  return () => {
    for (const signal of STOP_SIGNALS) process.off(signal, handler);
    process.off('message', onMessage);
  };
}

// A child must be spawned with an 'ipc' channel for the Windows request to reach its onStopSignal handler.
export function requestStop(child: ChildProcess, signal: StopSignal): boolean {
  if (process.platform === 'win32' && child.connected) {
    child.send({ [STOP_MESSAGE]: signal });
    return true;
  }
  return child.kill(signal);
}
