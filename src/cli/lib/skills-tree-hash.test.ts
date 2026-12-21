import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { hashSkillsTree, SKILLS_TREE_ABSENT } from './skills-tree-hash.js';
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
  'bs-shared/SOURCE-HASH': `${hash}\n/where/it/was/installed\n`,
});

describe('hashSkillsTree', () => {
  it('is the source hash the install was stamped with, so it does not depend on where the skills were installed', async () => {
    await writeSkillsTree(dir, stamped('abc123'));
    expect(await hashSkillsTree(dir)).toBe('abc123');
  });

  it('finds a project install made for Codex and Antigravity', async () => {
    await writeSkillsTree(dir, stamped('agents'), '.agents');
    expect(await hashSkillsTree(dir)).toBe('agents');
  });

  it('reads the project install before the home one', async () => {
    const fakeHome = tempTree('bs-skills-hash-home-');
    stubHome(fakeHome);
    await writeSkillsTree(fakeHome, stamped('home'));
    await writeSkillsTree(dir, stamped('project'), '.agents');
    expect(await hashSkillsTree(dir)).toBe('project');
  });

  it('falls back to the home install when the project has none', async () => {
    const fakeHome = tempTree('bs-skills-hash-home-');
    stubHome(fakeHome);
    await writeSkillsTree(fakeHome, stamped('home'), '.agents');
    expect(await hashSkillsTree(dir)).toBe('home');
  });

  it('passes over a bs- folder no finished install wrote, such as a user\'s own skill', async () => {
    const fakeHome = tempTree('bs-skills-hash-home-');
    stubHome(fakeHome);
    await writeSkillsTree(fakeHome, stamped('home'));
    await writeSkillsTree(dir, { 'bs-mine/SKILL.md': 'my own skill\n' }, '.agents');
    expect(await hashSkillsTree(dir)).toBe('home');
  });

  it('names a project skills root it cannot read rather than falling back to the home one (#1174)', async () => {
    const fakeHome = tempTree('bs-skills-hash-home-');
    stubHome(fakeHome);
    await writeSkillsTree(fakeHome, stamped('home'));
    const skills = join(dir, '.claude', 'skills');
    await fs.mkdir(join(dir, '.claude'), { recursive: true });
    await fs.symlink(skills, skills);
    await expect(hashSkillsTree(dir)).rejects.toThrow(`Could not read ${join(skills, 'bs-shared', 'SOURCE-HASH')} (ELOOP)`);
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
