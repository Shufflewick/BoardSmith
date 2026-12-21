import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Carried } from '../../stepped/index.js';
import { atomicWriteFile } from '../lib/atomic-write-file.js';

// Outside .boardsmith/, which the CLI deletes.
export function devStorePath(projectRoot: string): string {
  return join(projectRoot, '.boardsmith-dev-store.json');
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const FIX = 'Fix the file, or start the campaign again with `boardsmith dev --reset`';

// A missing file is a campaign's first sitting; an unreadable one throws, as starting over would look like the campaign was lost.
export function readCarried(path: string, seats: number): Carried | null {
  if (!existsSync(path)) return null;
  let file: unknown;
  try {
    file = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`What this campaign carried, kept at ${path}, is not valid JSON: ${error instanceof Error ? error.message : String(error)}. ${FIX}.`);
  }
  const carried = isObject(file) ? file.carried : undefined;
  if (!isObject(carried) || !Object.hasOwn(carried, 'shared') || !isObject(carried.seats)) {
    throw new Error(`${path} holds no carried value with shared and seats, so it is not what a campaign carried. ${FIX}, which deletes it.`);
  }
  // Dev's seat N is the same player in every sitting, so a seat the last table did not have starts with nothing.
  const stored = carried.seats;
  return { shared: carried.shared as Carried['shared'], seats: Object.fromEntries(Array.from({ length: seats }, (_, i) => [i + 1, (stored[i + 1] ?? null) as Carried['shared']])) };
}

export function writeCarried(path: string, carried: Carried): Promise<void> {
  return atomicWriteFile(path, `${JSON.stringify({ carried }, null, 2)}\n`);
}

// True when there was something to forget.
export function clearCarried(path: string): boolean {
  if (!existsSync(path)) return false;
  rmSync(path);
  return true;
}
