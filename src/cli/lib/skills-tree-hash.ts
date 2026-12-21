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

export async function resolveSkillsRoot(projectDir: string): Promise<string | null> {
  for (const candidate of [...skillRootsUnder(projectDir), ...skillRootsUnder(homedir())]) {
    if (await hasBsPrefixedEntry(candidate)) {
      return candidate;
    }
  }
  return null;
}

async function hasBsPrefixedEntry(root: string): Promise<boolean> {
  const entries = await readIfExists(root, (p) => fs.readdir(p, { withFileTypes: true }));
  return (entries ?? []).some((entry) => entry.isDirectory() && entry.name.startsWith('bs-'));
}

export async function hashSkillsTree(projectDir: string): Promise<string> {
  const root = await resolveSkillsRoot(projectDir);
  if (root === null) {
    return SKILLS_TREE_ABSENT;
  }
  const stamp = await readIfExists(join(root, SOURCE_STAMP), (p) => fs.readFile(p, 'utf-8'));
  if (stamp === undefined) {
    throw new Error(
      `The BoardSmith skills in ${root} have no ${SOURCE_STAMP}, so they were installed by hand or their install was interrupted. ` +
        'Run `npx boardsmith skills install --force` (add --local for a project install), then run this again.',
    );
  }
  return stamp.trim();
}
