import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ESCALATION_LADDER, ROLES, type Role, type WorkRole, agentTypeFor, defaultAgentType, nextRole, parseRole, readProjectConfig } from '../lib/agent-roles.js';
import { projectDirOption } from '../lib/user-path.js';
import { HARNESS_NAMES, type Harness, agentSearchDirs, isRoleAgentInstalled, runningHarness } from './role-agent-files.js';

const INSTALL_HINT = 'Run `npx boardsmith skills install` to install BoardSmith\'s role agents, or map the role to an agent you have in boardsmith.json';

// A role mapped to another agent needs no file: it may be one the harness has built in, such as Codex's explorer.
function needsFile(config: Record<string, unknown>, role: Role): boolean {
  return agentTypeFor(config, role) === defaultAgentType(role);
}

function dispatchableAgent(projectDir: string, harness: Harness, config: Record<string, unknown>, role: Role): string {
  const agentType = agentTypeFor(config, role);
  if (needsFile(config, role) && !isRoleAgentInstalled(projectDir, harness, role)) {
    throw new Error(
      `The ${role} role is dispatched as ${agentType}, which is not installed for ${HARNESS_NAMES[harness]} in this project or in your home directory ` +
        `(looked in ${agentSearchDirs(projectDir, harness).join(' and ')}). ${INSTALL_HINT}, e.g. "agents": { "${role}": "<agent name>" }.`,
    );
  }
  return agentType;
}

function escalatedRole(role: Role): Role {
  if (!(ESCALATION_LADDER as readonly string[]).includes(role)) {
    throw new Error(
      `The ${role} role does not climb: it checks another step's work, and when it finds a problem, the step whose work ` +
        "it checked is the one that failed. Run `npx --no-install boardsmith-pipeline agent <that step's role> --escalate`.",
    );
  }
  const next = nextRole(role as WorkRole);
  if (next === undefined) {
    throw new Error(
      'judgement is the top role, so no role above it takes this step. A step that has failed twice at judgement goes to ' +
        'the designer: stop and ask them. Tell them, in their terms, what the step was for, what failed, and what each ' +
        'attempt tried, and dispatch nothing more for this step until they answer.',
    );
  }
  return next;
}

export async function agentCommand(roleName: string, options: { project?: string; escalate?: boolean; harness?: string }): Promise<void> {
  const projectDir = projectDirOption(options.project);
  const asked = parseRole(roleName);
  const role = options.escalate ? escalatedRole(asked) : asked;
  const harness = runningHarness(options.harness);
  const config = await readProjectConfig(projectDir, { command: 'boardsmith-pipeline agent', purpose: 'tell which agent each role is dispatched as' });
  console.log(`${role}: ${dispatchableAgent(projectDir, harness, config, role)}`);
}

// Runs before init writes boardsmith.json, so a missing one means every role is its bs- default.
export async function agentsCheckCommand(options: { project?: string; harness?: string }): Promise<void> {
  const projectDir = projectDirOption(options.project);
  const harness = runningHarness(options.harness);
  const config = existsSync(join(projectDir, 'boardsmith.json'))
    ? await readProjectConfig(projectDir, { command: 'boardsmith-pipeline agents-check', purpose: 'tell which agent each role is dispatched as' })
    : {};
  const missing = ROLES.filter((role) => needsFile(config, role) && !isRoleAgentInstalled(projectDir, harness, role));
  if (missing.length > 0) {
    throw new Error(
      `${HARNESS_NAMES[harness]} cannot start ${missing.map(defaultAgentType).join(', ')}: there is no such agent file in this project or in your home directory ` +
        `(looked in ${agentSearchDirs(projectDir, harness).join(' and ')}). Nothing has been dispatched. ${INSTALL_HINT}, e.g. "agents": { "${missing[0]}": "<agent name>" }.`,
    );
  }
  console.log(`${HARNESS_NAMES[harness]} can start every role agent: ${ROLES.map((role) => agentTypeFor(config, role)).join(', ')}.`);
}
