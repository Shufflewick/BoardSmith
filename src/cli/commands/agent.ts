import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ESCALATION_LADDER, type Role, type WorkRole, agentTypeFor, defaultAgentType, nextRole, parseRole, readProjectConfig } from '../lib/agent-roles.js';
import { projectDirOption } from '../lib/user-path.js';

function isInstalled(projectDir: string, agentType: string): boolean {
  return [projectDir, homedir()].some((dir) => existsSync(join(dir, '.claude', 'agents', `${agentType}.md`)));
}

function dispatchableAgent(projectDir: string, config: Record<string, unknown>, role: Role): string {
  const agentType = agentTypeFor(config, role);
  if (agentType === defaultAgentType(role) && !isInstalled(projectDir, agentType)) {
    throw new Error(
      `The ${role} role is dispatched as ${agentType}, which is not installed in this project or in your home directory. ` +
        'Run `npx boardsmith skills install` to install BoardSmith\'s role agents, or map the role to an agent you have in ' +
        `boardsmith.json, e.g. "agents": { "${role}": "<agent type>" }.`,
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

export async function agentCommand(roleName: string, options: { project?: string; escalate?: boolean }): Promise<void> {
  const projectDir = projectDirOption(options.project);
  const asked = parseRole(roleName);
  const role = options.escalate ? escalatedRole(asked) : asked;
  const config = await readProjectConfig(projectDir, { command: 'boardsmith-pipeline agent', purpose: 'tell which agent each role is dispatched as' });
  console.log(`${role}: ${dispatchableAgent(projectDir, config, role)}`);
}
