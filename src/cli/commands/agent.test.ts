import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { agentCommand, agentsCheckCommand } from './agent.js';
import { stubHome } from '../../testing/home.test-helper.js';
import type { Harness } from './role-agent-files.js';

let project: string;
let home: string;
let printed: string[];

beforeEach(async () => {
  const tree = tempTree('bs-agent-command-');
  project = join(tree, 'game');
  home = join(tree, 'home');
  await fs.mkdir(project, { recursive: true });
  await fs.mkdir(home, { recursive: true });
  stubHome(home);
  inHarness('claude');
  printed = [];
  vi.spyOn(console, 'log').mockImplementation((line: string) => {
    printed.push(line);
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function config(extra: Record<string, unknown> = {}): Promise<void> {
  await fs.writeFile(join(project, 'boardsmith.json'), JSON.stringify({ name: 'game', ...extra }));
}

const HARNESS_VARIABLES: Record<Harness, string> = { claude: 'CLAUDECODE', codex: 'CODEX_THREAD_ID', antigravity: 'ANTIGRAVITY_AGENT' };

// Every harness's variable is stubbed, since the test itself may run inside one of them.
function inHarness(...harnesses: Harness[]): void {
  for (const [harness, variable] of Object.entries(HARNESS_VARIABLES)) {
    vi.stubEnv(variable, harnesses.includes(harness as Harness) ? '1' : '');
  }
}

const PROJECT_AGENT_DIR: Record<Harness, string[]> = { claude: ['.claude', 'agents'], codex: ['.codex', 'agents'], antigravity: ['.agents', 'agents'] };
const HOME_AGENT_DIR: Record<Harness, string[]> = { claude: ['.claude', 'agents'], codex: ['.codex', 'agents'], antigravity: ['.gemini', 'config', 'agents'] };
const EXTENSION: Record<Harness, string> = { claude: 'md', codex: 'toml', antigravity: 'md' };

async function installAgentAt(dir: string, harness: Harness, name: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(join(dir, `${name}.${EXTENSION[harness]}`), `name = "${name}"\n`);
}

async function installAgent(base: string, name: string, harness: Harness = 'claude'): Promise<void> {
  await installAgentAt(join(base, ...(base === home ? HOME_AGENT_DIR : PROJECT_AGENT_DIR)[harness]), harness, name);
}

const ALL_AGENTS = ['bs-mechanical', 'bs-bounded', 'bs-judgement', 'bs-review', 'bs-second-opinion'];

describe('boardsmith-pipeline agent <role>', () => {
  it('prints the bs- default when the project maps the role to nothing, once it is installed', async () => {
    await config();
    await installAgent(home, 'bs-judgement');
    await agentCommand('judgement', { project });
    expect(printed).toEqual(['judgement: bs-judgement']);
  });

  it.each(['claude', 'codex', 'antigravity'] as const)('finds a bs- agent installed for %s in the project as well as in the home directory', async (harness) => {
    await config();
    inHarness(harness);
    await installAgent(project, 'bs-bounded', harness);
    await installAgent(home, 'bs-review', harness);
    await agentCommand('bounded', { project });
    await agentCommand('review', { project });
    expect(printed).toEqual(['bounded: bs-bounded', 'review: bs-review']);
  });

  it('refuses a bs- agent installed only for another harness, naming the one it runs in', async () => {
    await config();
    inHarness('codex');
    await installAgent(home, 'bs-judgement', 'claude');
    await expect(agentCommand('judgement', { project })).rejects.toThrow(/bs-judgement, which is not installed for Codex/);
  });

  it('prints the agent type boardsmith.json maps the role to, installed or not', async () => {
    await config({ agents: { judgement: 'senior', review: 'reviewer' } });
    await agentCommand('review', { project });
    expect(printed).toEqual(['review: reviewer']);
  });

  it('refuses a bs- default that is not installed, and says how to install it', async () => {
    await config();
    await expect(agentCommand('review', { project })).rejects.toThrow(
      /dispatched as bs-review, which is not installed.*Run `npx boardsmith skills install`/s,
    );
  });

  it('refuses an unknown role and a bad mapping, each in words that say what to write', async () => {
    await config({ agents: { judgment: 'senior' } });
    await expect(agentCommand('senior', { project })).rejects.toThrow(/Unknown role "senior"\. The roles are/);
    await expect(agentCommand('judgement', { project })).rejects.toThrow(/did you mean "judgement"\?/);
  });

  it('refuses a directory with no boardsmith.json', async () => {
    await expect(agentCommand('judgement', { project })).rejects.toThrow(/has no boardsmith\.json.*--project <dir>/s);
  });
});

describe('boardsmith-pipeline agent <role> --escalate', () => {
  it('names the next role up and its agent type, for a step that failed twice at that role', async () => {
    await config({ agents: { judgement: 'senior' } });
    await installAgent(home, 'bs-bounded');
    await agentCommand('mechanical', { project, escalate: true });
    await agentCommand('bounded', { project, escalate: true });
    expect(printed).toEqual(['bounded: bs-bounded', 'judgement: senior']);
  });

  it('stops at judgement and says to ask the designer, with no exceptions that get another round', async () => {
    await config();
    const refusal = agentCommand('judgement', { project, escalate: true });
    await expect(refusal).rejects.toThrow(/judgement is the top role.*failed twice at judgement goes to the designer: stop and ask them/s);
    await expect(refusal).rejects.not.toThrow(/exception/);
  });

  it('refuses to climb from review: the step it reviewed is the one that failed', async () => {
    await config();
    await expect(agentCommand('review', { project, escalate: true })).rejects.toThrow(
      /review role does not climb.*boardsmith-pipeline agent <that step's role> --escalate/s,
    );
  });
});

describe('boardsmith-pipeline agents-check', () => {
  it('passes before boardsmith.json exists when every bs- role agent is installed for the running harness', async () => {
    inHarness('antigravity');
    for (const name of ALL_AGENTS.slice(0, 2)) await installAgent(project, name, 'antigravity');
    for (const name of ALL_AGENTS.slice(2)) await installAgent(home, name, 'antigravity');
    await agentsCheckCommand({ project });
    expect(printed.join('\n')).toMatch(/Antigravity can start every role agent/);
  });

  it('refuses, naming the harness and every missing agent, so a skill stops before it dispatches anything', async () => {
    inHarness('codex');
    await installAgent(home, 'bs-mechanical', 'codex');
    await installAgent(home, 'bs-bounded', 'claude');
    const refusal = agentsCheckCommand({ project });
    await expect(refusal).rejects.toThrow(/Codex cannot start bs-bounded, bs-judgement, bs-review, bs-second-opinion\b.*npx boardsmith skills install/s);
  });

  it('looks for Codex agents in $CODEX_HOME/agents when it is set', async () => {
    inHarness('codex');
    const codexHome = join(home, 'elsewhere');
    vi.stubEnv('CODEX_HOME', codexHome);
    for (const name of ALL_AGENTS) await installAgentAt(join(codexHome, 'agents'), 'codex', name);
    await agentsCheckCommand({ project });
    expect(printed.join('\n')).toMatch(/Codex can start every role agent/);
  });

  it('needs no file for a role boardsmith.json maps to an agent of the harness\'s own, such as Codex\'s explorer', async () => {
    inHarness('codex');
    await config({ agents: { mechanical: 'explorer' } });
    for (const name of ALL_AGENTS.slice(1)) await installAgent(home, name, 'codex');
    await agentsCheckCommand({ project });
    expect(printed.join('\n')).toMatch(/Codex can start every role agent/);
  });

  it('takes --harness over what the environment says', async () => {
    inHarness('claude');
    for (const name of ALL_AGENTS) await installAgent(home, name, 'antigravity');
    await agentsCheckCommand({ project, harness: 'antigravity' });
    expect(printed.join('\n')).toMatch(/Antigravity can start every role agent/);
    await expect(agentsCheckCommand({ project, harness: 'gemini' })).rejects.toThrow(/Unknown harness "gemini".*claude, codex, antigravity/s);
  });

  it('asks for --harness when the environment names no harness, or more than one', async () => {
    inHarness();
    await expect(agentsCheckCommand({ project })).rejects.toThrow(/cannot tell which harness.*--harness claude\|codex\|antigravity/s);
    inHarness('claude', 'codex');
    await expect(agentsCheckCommand({ project })).rejects.toThrow(/Claude Code and Codex.*--harness/s);
  });
});
