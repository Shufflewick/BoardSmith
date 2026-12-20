// Removal is per file: onTestFinished throws in beforeAll, and this afterAll needs per-file module isolation.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';

const owned: string[] = [];

afterAll(() => {
  // Drained rather than iterated, so a second run in the same file cannot remove a path already gone.
  while (owned.length > 0) {
    // On Windows a system process outside the run can hold a fresh tree for seconds after the tests that made it are done.
    rmSync(owned.pop() as string, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 });
  }
});

export function tempTree(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  owned.push(dir);
  return dir;
}
