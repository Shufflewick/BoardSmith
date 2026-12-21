import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { suggestKey } from './config-schema.js';
import { readIfExists } from './read-if-exists.js';

export const ROLES = ['mechanical', 'bounded', 'judgement', 'review', 'second-opinion'] as const;

export type Role = (typeof ROLES)[number];

export const ESCALATION_LADDER = ['mechanical', 'bounded', 'judgement'] as const;

export type WorkRole = (typeof ESCALATION_LADDER)[number];

const ROLE_LIST = 'The roles are mechanical, bounded, judgement, review and second-opinion.';

const EXAMPLE = '{ "judgement": "senior", "review": "reviewer" }';

export function defaultAgentType(role: Role): string {
  return `bs-${role}`;
}

export function parseRole(value: string): Role {
  if ((ROLES as readonly string[]).includes(value)) return value as Role;
  const near = suggestKey(value, ROLES);
  throw new Error(`Unknown role "${value}"${near ? `; did you mean "${near}"?` : '.'} ${ROLE_LIST}`);
}

export function nextRole(role: WorkRole): WorkRole | undefined {
  return ESCALATION_LADDER[ESCALATION_LADDER.indexOf(role) + 1];
}

function isAgentTypeName(value: unknown): value is string {
  return typeof value === 'string' && /^\S+$/.test(value);
}

function entryProblem(key: string, value: unknown): string | undefined {
  if (!(ROLES as readonly string[]).includes(key)) {
    const near = suggestKey(key, ROLES);
    return `Unknown role "${key}" in "agents"${near ? `; did you mean "${near}"?` : '.'} ${ROLE_LIST}`;
  }
  if (isAgentTypeName(value)) return undefined;
  return (
    `"agents.${key}" must be the name of an agent your harness can start (Claude Code, Codex or Antigravity), with no spaces, e.g. "${key === 'review' ? 'reviewer' : 'senior'}". ` +
    `Got ${JSON.stringify(value)}. Leave the role out to dispatch it as ${defaultAgentType(key as Role)}.`
  );
}

export function agentsBlockProblems(block: unknown): string[] {
  if (block === undefined) return [];
  if (typeof block !== 'object' || block === null || Array.isArray(block)) {
    return [
      `"agents" must be an object mapping a role to the agent type to dispatch for it, e.g. ${EXAMPLE}. ` +
        `Got ${JSON.stringify(block)}.`,
    ];
  }
  const problems = Object.entries(block).flatMap(([key, value]) => entryProblem(key, value) ?? []);
  return problems.length > 0 ? problems : independenceProblems(block as Record<string, string>);
}

function independenceProblems(block: Record<string, string>): string[] {
  const judgement = block.judgement ?? defaultAgentType('judgement');
  const second = block['second-opinion'] ?? defaultAgentType('second-opinion');
  if (judgement !== second) return [];
  return [
    `"agents" dispatches second-opinion and judgement as the same agent type, "${judgement}". A second opinion checks ` +
      'the judgement role\'s reading independently, which the same agent cannot do. Map second-opinion to an agent on a ' +
      `different model, or leave it out to use ${defaultAgentType('second-opinion')}.`,
  ];
}

export function agentTypeFor(config: Record<string, unknown>, role: Role): string {
  const problems = agentsBlockProblems(config.agents);
  if (problems.length > 0) {
    throw new Error(`boardsmith.json has a problem in "agents": ${problems.join(' ')}`);
  }
  const mapped = (config.agents as Record<string, string> | undefined)?.[role];
  return mapped ?? defaultAgentType(role);
}

export function rolesDispatchedAs(config: Record<string, unknown>, agent: string): Role[] {
  return ROLES.filter((role) => agentTypeFor(config, role) === agent);
}

// A missing boardsmith.json is refused, never read as an empty block, so no role silently falls back to its default (#1202).
export async function readProjectConfig(
  projectDir: string,
  reader: { command: string; purpose: string },
): Promise<Record<string, unknown>> {
  const { command, purpose } = reader;
  const text = await readIfExists(join(projectDir, 'boardsmith.json'), (path) => fs.readFile(path, 'utf-8'));
  if (text === undefined) {
    throw new Error(
      `${command} reads boardsmith.json to ${purpose}, and ${projectDir} has no boardsmith.json. ` +
        "Run it in the game's directory, or pass --project <dir>.",
    );
  }
  let config: unknown;
  try {
    config = JSON.parse(text);
  } catch (error) {
    throw new Error(`boardsmith.json in ${projectDir} is not valid JSON (${(error as Error).message}), so ${command} cannot ${purpose}. Fix it, then run ${command} again.`);
  }
  if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    throw new Error(`boardsmith.json in ${projectDir} holds ${jsonKind(config)}, not an object, so ${command} cannot ${purpose}. Fix it, then run ${command} again.`);
  }
  return config as Record<string, unknown>;
}

function jsonKind(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'a list';
  return `a ${typeof value}`;
}
