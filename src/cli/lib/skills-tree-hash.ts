import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readIfExists } from './read-if-exists.js';

export const SKILLS_TREE_ABSENT = 'not installed';

// Everything shared lives under one bs- prefixed root, so clean and uninstall never touch a user's skill named templates or build.
export const SHARED_ROOT = 'bs-shared';

// The hash of the skill sources an install was made from; each installed copy has its own absolute paths, so its bytes differ by machine and harness.
export const SOURCE_STAMP = join(SHARED_ROOT, 'SOURCE-HASH');

// Claude Code reads the first, Codex and Antigravity the second.
export function skillRootsUnder(base: string): string[] {
  return [join(base, '.claude', 'skills'), join(base, '.agents', 'skills')];
}

// A bs- folder with no stamp was not written by a finished install, so it is passed over. The stamp's first line is the source hash.
export async function hashSkillsTree(projectDir: string): Promise<string> {
  for (const root of [...skillRootsUnder(projectDir), ...skillRootsUnder(homedir())]) {
    const stamp = await readIfExists(join(root, SOURCE_STAMP), (p) => fs.readFile(p, 'utf-8'));
    if (stamp !== undefined) return stamp.split('\n')[0];
  }
  return SKILLS_TREE_ABSENT;
}
