import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { hashSkillsTree, resolveSkillsRoot, SKILLS_TREE_ABSENT } from './skills-tree-hash.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { stubHome } from '../../testing/home.test-helper.js';
import { installedSkillsTree } from '../commands/installed-skills.test-helper.js';

// A test asserting no skills root must point $HOME at an empty dir, or it passes on the real install.

let dir: string;

beforeEach(async () => {
  dir = tempTree('bs-skills-hash-');
  stubHome(tempTree('bs-skills-hash-home-'));
});

afterEach(async () => {
  vi.unstubAllEnvs();
});

async function writeSkillsTree(root: string, files: Record<string, string>, harness: '.claude' | '.agents' = '.claude'): Promise<string> {
  const skillsRoot = join(root, harness, 'skills');
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = join(skillsRoot, relPath);
    await fs.mkdir(join(fullPath, '..'), { recursive: true });
    await fs.writeFile(fullPath, content);
  }
  return skillsRoot;
}

const stamped = (hash: string) => ({
  'bs-build-chunk/SKILL.md': '# Build Chunk\nStep 1.\n',
  'bs-shared/SOURCE-HASH': `${hash}\n`,
});

describe('resolveSkillsRoot', () => {
  it('returns the project-local skills root when it exists and has a bs- entry', async () => {
    await writeSkillsTree(dir, stamped('a'));
    expect(await resolveSkillsRoot(dir)).toBe(join(dir, '.claude', 'skills'));
  });

  it('finds a project install made for Codex and Antigravity', async () => {
    await writeSkillsTree(dir, stamped('a'), '.agents');
    expect(await resolveSkillsRoot(dir)).toBe(join(dir, '.agents', 'skills'));
  });

  it('returns null when neither the project-local nor home skills roots have a bs- entry', async () => {
    expect(await resolveSkillsRoot(dir)).toBeNull();
  });

  it('falls back to the home skills root when the project has none', async () => {
    const fakeHome = tempTree('bs-skills-hash-home-');
    stubHome(fakeHome);
    await writeSkillsTree(fakeHome, stamped('a'), '.agents');
    expect(await resolveSkillsRoot(dir)).toBe(join(fakeHome, '.agents', 'skills'));
  });

  it('names a project skills root it cannot read rather than falling back to the home one (#1174)', async () => {
    const fakeHome = tempTree('bs-skills-hash-home-');
    stubHome(fakeHome);
    await writeSkillsTree(fakeHome, stamped('a'));
    const skills = join(dir, '.claude', 'skills');
    await fs.mkdir(join(dir, '.claude'), { recursive: true });
    await fs.symlink(skills, skills);
    await expect(resolveSkillsRoot(dir)).rejects.toThrow(`Could not read ${skills} (ELOOP)`);
  });
});

describe('hashSkillsTree', () => {
  it('is the source hash the install was stamped with, so it does not depend on where the skills were installed', async () => {
    await writeSkillsTree(dir, stamped('abc123'));
    expect(await hashSkillsTree(dir)).toBe('abc123');
  });

  it('reads the project install before the home one', async () => {
    const fakeHome = tempTree('bs-skills-hash-home-');
    stubHome(fakeHome);
    await writeSkillsTree(fakeHome, stamped('home'));
    await writeSkillsTree(dir, stamped('project'), '.agents');
    expect(await hashSkillsTree(dir)).toBe('project');
  });

  it('refuses a bs- skills tree with no stamp, saying how to reinstall it', async () => {
    const root = await writeSkillsTree(dir, { 'bs-build-chunk/SKILL.md': 'by hand\n' });
    await expect(hashSkillsTree(dir)).rejects.toThrow(`The BoardSmith skills in ${root} have no`);
    await expect(hashSkillsTree(dir)).rejects.toThrow('npx boardsmith skills install --force');
  });

  it('returns SKILLS_TREE_ABSENT when no skills root can be found', async () => {
    const hash = await hashSkillsTree(dir);
    expect(hash).toBe(SKILLS_TREE_ABSENT);
    expect(hash).toBe('not installed');
  });
});

describe('hashSkillsTree over a real install', () => {
  const skills = installedSkillsTree('bs-skills-hash-installed-');

  it('gives the same hash from the Claude Code copy and from the Codex and Antigravity copy', async () => {
    const fromClaude = await hashSkillsTree(skills.project);
    expect(fromClaude).toMatch(/^[0-9a-f]{64}$/);
    await fs.rm(skills.root, { recursive: true });
    expect(await hashSkillsTree(skills.project)).toBe(fromClaude);
  });
});
