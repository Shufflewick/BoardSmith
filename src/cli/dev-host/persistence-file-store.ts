// Disk I/O lives here, not in boardsmith/persistence, which runs in a Worker; the file stays out of .boardsmith/, which the CLI deletes.

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { PersistenceStore, type PersistenceStoreState } from '../../persistence/index.js';
import { atomicWriteFile } from '../lib/atomic-write-file.js';

export function devStorePath(projectRoot: string): string {
  return join(projectRoot, '.boardsmith-dev-store.json');
}

// A missing file is an empty store, but an unparseable one throws: starting empty would look like the platform wiped the world.
export function loadDevStore(path: string): {
  store: PersistenceStore;
  save: () => Promise<void>;
} {
  const store = new PersistenceStore(readState(path));
  const write = async () => {
    mkdirSync(dirname(path), { recursive: true });
    // Written whole or not at all, so a crash mid-save cannot tear the developer's store (#887).
    await atomicWriteFile(path, `${JSON.stringify(store.toState(), null, 2)}\n`);
  };
  let last: Promise<void> = Promise.resolve();
  return {
    store,
    // One after another, so an older snapshot never lands last; each caller still sees its own failure.
    save: () => (last = last.catch(() => undefined).then(write)),
  };
}

function readState(path: string): PersistenceStoreState | undefined {
  if (!existsSync(path)) return undefined;
  const text = readFileSync(path, 'utf8');
  try {
    return JSON.parse(text) as PersistenceStoreState;
  } catch (error) {
    throw new Error(
      `The dev persistence store at ${path} is not valid JSON, so this game's stored ` +
        `state could not be read: ${error instanceof Error ? error.message : String(error)}. ` +
        `Fix the file, or delete it to start this game's store from empty.`,
    );
  }
}
