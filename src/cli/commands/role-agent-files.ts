import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ROLES, type Role, defaultAgentType } from '../lib/agent-roles.js';
import { suggestKey } from '../lib/config-schema.js';

export const HARNESSES = ['claude', 'codex', 'antigravity'] as const;

export type Harness = (typeof HARNESSES)[number];

export const HARNESS_NAMES: Record<Harness, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };

// Each harness sets one of these in every command it runs; a harness started inside another inherits the outer one's too.
const HARNESS_VARIABLES: Record<Harness, string> = { claude: 'CLAUDECODE', codex: 'CODEX_THREAD_ID', antigravity: 'ANTIGRAVITY_AGENT' };

const HARNESS_FLAG = `--harness ${HARNESSES.join('|')}`;

export function parseHarness(value: string): Harness {
  if ((HARNESSES as readonly string[]).includes(value)) return value as Harness;
  const near = suggestKey(value, HARNESSES);
  throw new Error(`Unknown harness "${value}"${near ? `; did you mean "${near}"?` : '.'} The harnesses are ${HARNESSES.join(', ')}.`);
}

export function runningHarness(override: string | undefined): Harness {
  if (override !== undefined) return parseHarness(override);
  const found = HARNESSES.filter((harness) => Boolean(process.env[HARNESS_VARIABLES[harness]]));
  if (found.length === 1) return found[0];
  if (found.length === 0) {
    throw new Error(
      `This command cannot tell which harness it runs in: none of ${Object.values(HARNESS_VARIABLES).join(', ')} is set. ` +
        `Run it again with ${HARNESS_FLAG}, naming the one you are running in.`,
    );
  }
  throw new Error(
    `This command runs where ${found.map((harness) => HARNESS_NAMES[harness]).join(' and ')} have both set their variables, so it cannot tell which one is running it. ` +
      `Run it again with ${HARNESS_FLAG}, naming the one you are running in.`,
  );
}

// Where skills and role agents are installed: one project's folder, or a home folder and the Codex folder that goes with it.
export type SkillsTarget = { kind: 'project'; dir: string } | { kind: 'home'; dir: string; codexHome: string };

export function userHomeTarget(): SkillsTarget {
  const dir = homedir();
  // Codex keeps its config in $CODEX_HOME when that is set.
  return { kind: 'home', dir, codexHome: process.env.CODEX_HOME || join(dir, '.codex') };
}

export function roleAgentDirs(target: SkillsTarget): Record<Harness, string> {
  const { kind, dir } = target;
  return {
    claude: join(dir, '.claude', 'agents'),
    codex: join(kind === 'home' ? target.codexHome : join(dir, '.codex'), 'agents'),
    antigravity: kind === 'home' ? join(dir, '.gemini', 'config', 'agents') : join(dir, '.agents', 'agents'),
  };
}

// Where a harness looks for an agent file: the project's own, then the home directory's.
export function agentSearchDirs(projectDir: string, harness: Harness): string[] {
  return [roleAgentDirs({ kind: 'project', dir: projectDir })[harness], roleAgentDirs(userHomeTarget())[harness]];
}

export function isRoleAgentInstalled(projectDir: string, harness: Harness, role: Role): boolean {
  return agentSearchDirs(projectDir, harness).some((dir) => existsSync(join(dir, roleAgentFileName(harness, role))));
}

type Tier = 'small' | 'medium' | 'large';

interface RoleAgent {
  description: string;
  tier: Tier;
  // Required: Codex starts an agent with no effort at the session's, which a small model may refuse.
  effort: 'low' | 'medium' | 'high';
}

export const ROLE_AGENTS: Record<Role, RoleAgent> = {
  mechanical: {
    description:
      'BoardSmith mechanical role. Bulk edits applied the same way across many files, searches ("where is X used"), and summaries of logs or files. Work a machine can check. Never for rules questions, rulings, or deciding whether work is done.',
    tier: 'small',
    effort: 'low',
  },
  bounded: {
    description:
      "BoardSmith bounded role. Implementation where failing tests already say what done is, such as a chunk's build step after spec has observed its tests failing. Not for rules questions, design decisions, or changing what a test expects.",
    tier: 'medium',
    effort: 'medium',
  },
  judgement: {
    description:
      "BoardSmith judgement role. Spec, investigate, red team, fidelity, whole chunks, and anything touching a designer's rulings or the rulebook's meaning. Also takes a step that failed twice at the bounded role.",
    tier: 'large',
    effort: 'medium',
  },
  review: {
    description:
      "BoardSmith review role. Reviews a chunk's work once its fast checks (`boardsmith verify --chunk`) have passed, in the audit's visibility, undo and constraints lenses, the design review, and the final-acceptance pass. Checks only what no script can.",
    tier: 'large',
    effort: 'high',
  },
  'second-opinion': {
    description:
      'BoardSmith second-opinion role. An independent second reading of work the judgement role also does, such as the second enumerator in bs-verify-game. Runs on a different model from bs-judgement, so the two readings do not share blind spots.',
    tier: 'medium',
    effort: 'high',
  },
};

// Antigravity names tiers, not models, and has two; medium is flash so second-opinion never runs on judgement's model.
export const MODELS: Record<Harness, Record<Tier, string>> = {
  claude: { small: 'haiku', medium: 'sonnet', large: 'opus' },
  codex: { small: 'gpt-6-luna', medium: 'gpt-6.2-sol', large: 'gpt-6.3-astra' },
  antigravity: { small: 'flash', medium: 'flash', large: 'pro' },
};

const EXTENSION: Record<Harness, string> = { claude: 'md', codex: 'toml', antigravity: 'md' };

export function roleAgentFileName(harness: Harness, role: Role): string {
  return `${defaultAgentType(role)}.${EXTENSION[harness]}`;
}

export function roleAgentPromptSource(slashCommandDir: string, role: Role): string {
  return join(slashCommandDir, 'agents', `${defaultAgentType(role)}.md`);
}

// Antigravity gives an agent with no tools list a read-only set with no way to start a child agent.
const ANTIGRAVITY_TOOLS = ['read_file', 'edit_file', 'write_file', 'run_command', 'manage_task', 'search_web', 'invoke_subagent'];

// JSON strings are valid YAML double-quoted strings and TOML basic strings, so no text in a field can break either file.
function fieldLines(fields: Record<string, string | string[] | undefined>, separator: ': ' | ' = '): string {
  return Object.entries(fields).flatMap(([key, value]) => (value === undefined ? [] : [`${key}${separator}${JSON.stringify(value)}\n`])).join('');
}

export function renderRoleAgent(harness: Harness, role: Role, prompt: string): string {
  const { description, tier, effort } = ROLE_AGENTS[role];
  const name = defaultAgentType(role);
  const model = MODELS[harness][tier];
  if (harness === 'codex') {
    return fieldLines({ name, description, model, model_reasoning_effort: effort, developer_instructions: prompt }, ' = ');
  }
  if (harness === 'antigravity') {
    // Antigravity has no effort setting.
    return `---\n${fieldLines({ name, description, model, tools: ANTIGRAVITY_TOOLS }, ': ')}---\n\n${prompt}`;
  }
  return `---\n${fieldLines({ name, description, model, effort }, ': ')}---\n\n${prompt}`;
}

export const ROLE_AGENT_FILES: Array<{ harness: Harness; role: Role }> = HARNESSES.flatMap((harness) =>
  ROLES.map((role) => ({ harness, role })),
);
