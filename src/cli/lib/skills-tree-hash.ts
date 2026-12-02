import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { listFiles } from './source-files.js';
import { readIfExists } from './read-if-exists.js';

// A hash, not just the version: --local installs change skill text without changing the package version.

export const SKILLS_TREE_ABSENT = 'not installed';

// Must mirror installClaudeCommand's --local-then-global choice, or the hash describes the wrong install.
export async function resolveSkillsRoot(projectDir: string): Promise<string | null> {
  const candidates = [join(projectDir, '.claude', 'skills'), join(homedir(), '.claude', 'skills')];

  for (const candidate of candidates) {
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

  const files = await collectBsPrefixedFiles(root);
  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const hash = createHash('sha256');
  for (const relPath of files) {
    const bytes = await fs.readFile(join(root, ...relPath.split('/')));
    hash.update(relPath);
    hash.update('\0');
    hash.update(bytes);
    hash.update('\0');
  }
  return hash.digest('hex');
}

async function collectBsPrefixedFiles(root: string): Promise<string[]> {
  const topLevel = await fs.readdir(root, { withFileTypes: true });
  return topLevel
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('bs-'))
    .flatMap((entry) => listFiles(join(root, entry.name), { sourceTree: false }))
    .map((path) => relative(root, path).split(sep).join('/'));
}
