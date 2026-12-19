// Each run gets its own directory inside the project, so the bundle resolves the project's node_modules and parallel runs never delete each other's (#543).
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';

export type BuildingCommand =
  | 'add-ui'
  | 'dev'
  | 'simulate'
  | 'bot-strength'
  | 'build'
  | 'validate'
  | 'evolve-bot-weights'
  | 'verify'
  | 'mutate'
  | 'test-step-check'
  | 'typecheck'
  | 'test'
  | 'publish';

export function commandBuildDirPrefix(command: BuildingCommand): string {
  return `${command}-tmp-`;
}

export function makeCommandBuildDir(projectDir: string, command: BuildingCommand): string {
  const parent = join(projectDir, '.boardsmith');
  mkdirSync(parent, { recursive: true });
  return mkdtempSync(join(parent, commandBuildDirPrefix(command)));
}

const STOP_SIGNALS = ['SIGINT', 'SIGTERM'] as const;
const active = new Set<{ remove: () => void; onStop?: () => void | Promise<void> }>();
let stopping: Promise<void> | undefined;

function releaseSignals(): void {
  for (const signal of STOP_SIGNALS) process.off(signal, onSignal);
}

function onSignal(signal: NodeJS.Signals): void {
  if (stopping) return;
  const scopes = [...active].reverse();
  // One signal owner waits for every scope: an outer directory may contain an inner worker's files.
  stopping = (async () => {
    try {
      const results = await Promise.allSettled(scopes.map(async (scope) => scope.onStop?.()));
      for (const result of results) {
        if (result.status === 'rejected') console.error(`Could not stop command work: ${String(result.reason)}`);
      }
      if (results.every((result) => result.status === 'fulfilled')) for (const scope of scopes) scope.remove();
    } finally {
      releaseSignals();
      process.kill(process.pid, signal);
    }
  })();
}

// Node skips finally when a signal ends the process, so the handler removes the directory and re-raises the signal so a stopped run never exits 0.
export async function withCommandBuildDir<T>(
  projectDir: string,
  command: BuildingCommand,
  use: (buildDir: string) => Promise<T>,
  onStop?: () => void | Promise<void>,
): Promise<T> {
  return withDirRemovedAfter(makeCommandBuildDir(projectDir, command), use, onStop);
}

export async function withDirRemovedAfter<T>(dir: string, use: (dir: string) => Promise<T>, onStop?: () => void | Promise<void>): Promise<T> {
  return withCleanupAfter(() => rmSync(dir, { recursive: true, force: true }), () => use(dir), onStop);
}

export async function withCleanupAfter<T>(cleanup: () => void, use: () => Promise<T>, onStop?: () => void | Promise<void>): Promise<T> {
  if (stopping) {
    cleanup();
    throw new Error('The command was interrupted. Run it again to finish the check.');
  }
  const scope = { remove: cleanup, onStop };
  active.add(scope);
  if (active.size === 1) for (const signal of STOP_SIGNALS) process.on(signal, onSignal);
  try {
    return await use();
  } finally {
    if (stopping) await stopping;
    else {
      active.delete(scope);
      if (active.size === 0) releaseSignals();
      cleanup();
    }
  }
}
