import { existsSync, readFileSync, rmSync } from 'node:fs';
import type { Carried } from '../../next/index.js';
import { atomicWriteFile } from '../lib/atomic-write-file.js';
// A missing file is a campaign's first sitting; an unreadable one throws, as starting over would look like the campaign was lost.
export function readCarried(path: string): Carried | null {
  if (!existsSync(path)) return null;
  const text = readFileSync(path, 'utf8');
  try {
    return (JSON.parse(text) as { carried: Carried }).carried;
  } catch (error) {
    throw new Error(
      `What this campaign carried, kept at ${path}, is not valid JSON: ${error instanceof Error ? error.message : String(error)}. ` +
        'Fix the file, or start the campaign again with `boardsmith dev --reset`.',
    );
  }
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
