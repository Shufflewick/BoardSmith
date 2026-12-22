import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROLES } from '../lib/agent-roles.js';
import { stubHome } from '../../testing/home.test-helper.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import '../slash-command/skill-markdown.test-helper.js';
import { initCommand } from './init.js';
import { installSkillsCommand, uninstallSkillsCommand } from './skills-command.js';

vi.setConfig({ testTimeout: 60_000 });

const originalCwd = process.cwd();
let decoy: string;

// Everything the process itself points at is a decoy, so a command that ignored its folder would write there.
beforeAll(() => {
  decoy = tempTree('bs-command-target-decoy-');
  for (const name of ['cwd', 'home', 'codex']) mkdirSync(join(decoy, name));
  stubHome(join(decoy, 'home'));
  vi.stubEnv('CODEX_HOME', join(decoy, 'codex'));
  for (const variable of ['GIT_AUTHOR_NAME', 'GIT_COMMITTER_NAME']) vi.stubEnv(variable, 'Test');
  for (const variable of ['GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_EMAIL']) vi.stubEnv(variable, 'test@example.com');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  process.chdir(join(decoy, 'cwd'));
});

afterAll(() => {
  process.chdir(originalCwd);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const decoyEntries = () => readdirSync(decoy, { recursive: true }).map(String).sort();
const files = (dir: string) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
const codexAgents = ROLES.map((role) => `bs-${role}.toml`).sort();

describe('a command writes only in the folder it is given, whatever the process\'s folder, home and CODEX_HOME are (#2132)', () => {
  it('skills install and uninstall, for a home folder and its Codex folder', async () => {
    const dir = tempTree('bs-command-target-home-');
    const codexHome = tempTree('bs-command-target-codex-');

    await installSkillsCommand({ kind: 'home', dir, codexHome }, { skipLink: true });
    expect(decoyEntries()).toEqual(['codex', 'cwd', 'home']);
    expect(existsSync(join(dir, '.claude', 'skills', 'bs-create-game', 'SKILL.md'))).toBe(true);
    expect(readdirSync(join(codexHome, 'agents')).sort()).toEqual(codexAgents);

    await uninstallSkillsCommand({ kind: 'home', dir, codexHome });
    expect(files(dir)).toEqual([]);
    expect(files(codexHome)).toEqual([]);
  });

  it('skills install and uninstall, for a project', async () => {
    const dir = tempTree('bs-command-target-project-');

    await installSkillsCommand({ kind: 'project', dir }, { skipLink: true });
    expect(decoyEntries()).toEqual(['codex', 'cwd', 'home']);
    expect(existsSync(join(dir, '.agents', 'skills', 'bs-create-game', 'SKILL.md'))).toBe(true);
    expect(readdirSync(join(dir, '.codex', 'agents')).sort()).toEqual(codexAgents);

    await uninstallSkillsCommand({ kind: 'project', dir });
    expect(files(dir)).toEqual([]);
  });

  it('init, which also reads a relative rulebook path and a local skills install from that folder', async () => {
    const dir = tempTree('bs-command-target-init-');
    writeFileSync(join(dir, 'rules.md'), '# Rules\n');
    writeFileSync(join(dir, 'cards.md'), '# Cards\n');
    await installSkillsCommand({ kind: 'project', dir }, { skipLink: true });

    await initCommand('pebble-race', dir, { rulebook: 'rules.md', additionalSource: ['cards.md'] });

    expect(decoyEntries()).toEqual(['codex', 'cwd', 'home']);
    const game = join(dir, 'pebble-race');
    expect(readFileSync(join(game, 'design', 'rulebook', 'source', 'rules.md'), 'utf-8')).toBe('# Rules\n');
    expect(readFileSync(join(game, 'design', 'rulebook', 'source', 'cards.md'), 'utf-8')).toBe('# Cards\n');
    expect(readdirSync(join(game, '.codex', 'agents')).sort()).toEqual(codexAgents);
  });
});
