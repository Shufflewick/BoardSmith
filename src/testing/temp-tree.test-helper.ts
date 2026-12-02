// Removal is per file: onTestFinished throws in beforeAll, and this afterAll needs per-file module isolation.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';

const owned: string[] = [];

afterAll(() => {
  // Drained rather than iterated, so a second run in the same file cannot remove a path already gone.
  while (owned.length > 0) {
    rmSync(owned.pop() as string, { recursive: true, force: true });
  }
});

export function tempTree(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  owned.push(dir);
  return dir;
}
