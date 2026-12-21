import { describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROLES, type Role } from '../lib/agent-roles.js';
import { installSkillsCommand, uninstallSkillsCommand } from './skills-command.js';
import { HARNESSES, type Harness } from './role-agent-files.js';
import { globalInstallInTempHome, installedSkillsTree } from './installed-skills.test-helper.js';
import { skillMarkdown } from '../slash-command/skill-markdown.test-helper.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { stubHome } from '../../testing/home.test-helper.js';

const GLOBAL_DIRS: Record<Harness, string[]> = {
  claude: ['.claude', 'agents'],
  codex: ['.codex', 'agents'],
  antigravity: ['.gemini', 'config', 'agents'],
};

const LOCAL_DIRS: Record<Harness, string[]> = {
  claude: ['.claude', 'agents'],
  codex: ['.codex', 'agents'],
  antigravity: ['.agents', 'agents'],
};

const FILE: Record<Harness, (role: Role) => string> = {
  claude: (role) => `bs-${role}.md`,
  codex: (role) => `bs-${role}.toml`,
  antigravity: (role) => `bs-${role}.md`,
};

// Each harness's fields as JSON-quoted values: YAML frontmatter for the Markdown files, TOML for Codex.
function fields(harness: Harness, text: string): Record<string, unknown> {
  const body = harness === 'codex' ? text : /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1];
  if (body === undefined) throw new Error('agent file has no frontmatter');
  const separator = harness === 'codex' ? ' = ' : ': ';
  return Object.fromEntries(
    body.trim().split('\n').map((line) => {
      const at = line.indexOf(separator);
      return [line.slice(0, at), JSON.parse(line.slice(at + separator.length))];
    }),
  );
}

function prompt(harness: Harness, text: string): string {
  return harness === 'codex' ? (fields(harness, text).developer_instructions as string) : text.replace(/^---\n[\s\S]*?\n---\n\n/, '');
}

describe('the role agents a global install writes into the home directory', () => {
  const { home } = globalInstallInTempHome('bs-install-role-agents-home-');
  const read = (harness: Harness, role: Role) => readFileSync(join(home(), ...GLOBAL_DIRS[harness], FILE[harness](role)), 'utf-8');

  it.each(HARNESSES)('installs one %s agent per role, named bs-<role>, with the role\'s shipped prompt', (harness) => {
    for (const role of ROLES) {
      const text = read(harness, role);
      expect(fields(harness, text).name).toBe(`bs-${role}`);
      expect(fields(harness, text).description).toMatch(/^BoardSmith .* role\./);
      expect(prompt(harness, text)).toBe(skillMarkdown(`agents/bs-${role}.md`));
    }
  });

  it('gives each agent its harness\'s model and effort for the role', () => {
    const settings = Object.fromEntries(
      HARNESSES.map((harness) => {
        const effortKey = harness === 'codex' ? 'model_reasoning_effort' : 'effort';
        return [harness, Object.fromEntries(ROLES.map((role) => {
          const f = fields(harness, read(harness, role));
          return [role, [f.model, f[effortKey]]];
        }))];
      }),
    );
    expect(settings).toEqual({
      claude: {
        mechanical: ['haiku', 'low'],
        bounded: ['sonnet', 'medium'],
        judgement: ['opus', 'medium'],
        review: ['opus', 'high'],
        'second-opinion': ['sonnet', 'high'],
      },
      codex: {
        mechanical: ['gpt-6-luna', 'low'],
        bounded: ['gpt-6.2-sol', 'medium'],
        judgement: ['gpt-6.3-astra', 'medium'],
        review: ['gpt-6.3-astra', 'high'],
        'second-opinion': ['gpt-6.2-sol', 'high'],
      },
      antigravity: {
        mechanical: ['flash', undefined],
        bounded: ['flash', undefined],
        judgement: ['pro', undefined],
        review: ['pro', undefined],
        'second-opinion': ['flash', undefined],
      },
    });
  });

  it('gives every Antigravity agent the tools to edit, run commands and start a child agent, since one with no tools list gets a read-only set', () => {
    for (const role of ROLES) {
      expect(fields('antigravity', read('antigravity', role)).tools, `bs-${role}`).toEqual(
        expect.arrayContaining(['read_file', 'edit_file', 'write_file', 'run_command', 'invoke_subagent']),
      );
    }
  });

  it.each(HARNESSES)('puts the %s second opinion on a different model from the judgement it checks, so the two stay independent', (harness) => {
    expect(fields(harness, read(harness, 'second-opinion')).model).not.toBe(fields(harness, read(harness, 'judgement')).model);
  });

  it('tells every agent its prompt starts with the work package, and every agent that reviews to refuse a review prompt without the verify brief', () => {
    for (const role of ROLES) {
      expect(read('claude', role)).toContain('Your prompt starts with `Work package: <id>`');
    }
    const refusal =
      'review nothing and reply only: `REVIEW REFUSED: no verify result in the prompt. Run npx --no-install boardsmith-pipeline review-gate <slug> and put its brief in the review prompt.`';
    for (const role of ['review', 'judgement'] as const) {
      const text = read('claude', role).split(/\s+/).join(' ');
      expect(text, `bs-${role}`).toContain('Fast checks: done.');
      expect(text, `bs-${role}`).toContain(refusal);
    }
  });

  it('uninstall removes every harness\'s role agents and leaves an agent of the user\'s own alone', async () => {
    for (const harness of HARNESSES) writeFileSync(join(home(), ...GLOBAL_DIRS[harness], `senior.${harness}`), 'mine\n');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await uninstallSkillsCommand();
    } finally {
      log.mockRestore();
    }
    for (const harness of HARNESSES) expect(readdirSync(join(home(), ...GLOBAL_DIRS[harness]))).toEqual([`senior.${harness}`]);
  });
});

describe('a global install with CODEX_HOME set', () => {
  it('writes the Codex agents into $CODEX_HOME/agents, where Codex reads them', async () => {
    stubHome(tempTree('bs-install-role-agents-codex-home-'));
    const codexHome = tempTree('bs-install-role-agents-codex-');
    vi.stubEnv('CODEX_HOME', codexHome);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await installSkillsCommand({ force: true, skipLink: true });
    } finally {
      log.mockRestore();
      vi.unstubAllEnvs();
    }
    expect(readdirSync(join(codexHome, 'agents')).sort()).toEqual(ROLES.map((role) => `bs-${role}.toml`).sort());
  });
});

describe('the role agents a local install writes into the project', () => {
  const skills = installedSkillsTree('bs-install-role-agents-local-');

  it.each(HARNESSES)('installs the %s agents in the project', (harness) => {
    expect(readdirSync(join(skills.project, ...LOCAL_DIRS[harness])).sort()).toEqual(ROLES.map(FILE[harness]).sort());
  });

  it.each(HARNESSES)('a non-force install puts back a %s role agent an interrupted install left out', async (harness) => {
    const dir = join(skills.project, ...LOCAL_DIRS[harness]);
    rmSync(join(dir, FILE[harness]('review')));
    mkdirSync(dir, { recursive: true });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await installSkillsCommand({ local: true, skipLink: true });
    } finally {
      log.mockRestore();
    }
    expect(existsSync(join(dir, FILE[harness]('review')))).toBe(true);
  });
});
