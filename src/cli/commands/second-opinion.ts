import { spawn } from 'node:child_process';
import { mkdtempSync, promises as fs, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { agentTypeFor, defaultAgentType, readProjectConfig } from '../lib/agent-roles.js';
import { atomicWriteFile } from '../lib/atomic-write-file.js';
import { boardsmithPackageRoot } from '../lib/boardsmith-version.js';
import { projectDirOption } from '../lib/user-path.js';
import { HARNESSES, HARNESS_NAMES, type Harness, runningHarness } from './role-agent-files.js';
import { type EnumeratorFactInput, type EnumeratorReturn, parseSubagentJsonInput, readSliceArgument } from './verify-derive-check.js';
import { buildEnumeratorPayload, createEnumeratedFact } from './verify-enumerate.js';

const PROMPT_FILE = 'prompt.md';

// Each family's own CLI, run so it can change nothing: Claude with no tools, Codex in its read-only sandbox, Antigravity in plan mode.
// Antigravity takes no prompt on stdin, and a whole slice may not fit on a command line, so it reads the prompt from a file.
const FAMILY_CLIS: Record<Harness, { command: string; args: string[]; prompt: 'stdin' | 'file' }> = {
  claude: { command: 'claude', args: ['-p', '--tools', ''], prompt: 'stdin' },
  codex: { command: 'codex', args: ['exec', '-s', 'read-only', '--skip-git-repo-check', '-'], prompt: 'stdin' },
  antigravity: {
    command: 'agy',
    args: ['-p', `Your whole dispatch prompt is in the file ${PROMPT_FILE} in the current folder. Read it and do exactly what it says.`, '--mode', 'plan'],
    prompt: 'file',
  },
};

// Stops only a CLI that hangs, such as one waiting for a sign-in nobody will give.
const HUNG_AFTER_MS = 30 * 60 * 1000;

export interface SecondOpinionOptions {
  project?: string;
  harness?: string;
  slicePath?: string;
  json?: boolean;
}

export interface SecondOpinionResult {
  agent: string;
  answeredBy?: Harness;
  out?: string;
  detail: string;
  skipped: Array<{ harness: Harness; problem: string }>;
}

type CliRun = { ok: true; stdout: string } | { ok: false; problem: string };

async function enumerationPrompt(payload: string): Promise<string> {
  const contract = await fs.readFile(join(boardsmithPackageRoot(), 'src', 'cli', 'slash-command', 'bs', 'verify', 'enumerate-facts.md'), 'utf-8');
  return [
    'You are dispatched as a fresh agent for one BoardSmith check. Read no other file and change nothing: everything you need is here.',
    'Follow this contract exactly.',
    '',
    contract,
    '',
    '---',
    '',
    'Your dispatch prompt:',
    '',
    payload,
    '',
    '---',
    '',
    'Return only the one object the contract describes, as strict JSON with quoted keys, and no other text.',
  ].join('\n');
}

function notFound(command: string): string {
  // Node runs no .cmd or .bat without a shell, so an npm-installed CLI on Windows cannot be started here.
  return process.platform === 'win32'
    ? `${command} was not found as a program on PATH (a ${command}.cmd installed by npm cannot be run from here)`
    : `${command} is not installed (not found on PATH)`;
}

// Run in an empty folder of its own, so the CLI has nothing of the game to read.
function runCli(harness: Harness, prompt: string): Promise<CliRun> {
  const { command, args, prompt: via } = FAMILY_CLIS[harness];
  const cwd = mkdtempSync(join(tmpdir(), 'bs-second-opinion-'));
  if (via === 'file') writeFileSync(join(cwd, PROMPT_FILE), prompt);
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd });
    let settled = false;
    const settle = (run: CliRun) => {
      if (settled) return;
      settled = true;
      clearTimeout(hung);
      rmSync(cwd, { recursive: true, force: true });
      resolve(run);
    };
    // Settles itself: a grandchild the CLI started can keep the pipes open after the CLI is killed.
    const hung = setTimeout(() => {
      child.kill('SIGKILL');
      child.stdout.destroy();
      child.stderr.destroy();
      settle({ ok: false, problem: `${command} gave no answer in ${HUNG_AFTER_MS / 60_000} minutes, so it was stopped` });
    }, HUNG_AFTER_MS);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.stdin.on('error', () => {});
    child.stdin.end(via === 'stdin' ? prompt : '');
    child.on('error', (error: NodeJS.ErrnoException) => {
      settle({ ok: false, problem: error.code === 'ENOENT' ? notFound(command) : `${command} could not start: ${error.message}` });
    });
    child.on('close', (code, signal) => {
      if (code === 0) return settle({ ok: true, stdout });
      const said = (stderr.trim() || stdout.trim()).split('\n').slice(-3).join(' ');
      settle({ ok: false, problem: `${command} ${signal ? `was stopped (${signal})` : `exited with code ${code}`}${said ? `: ${said}` : ''}` });
    });
  });
}

function factProblem(fact: Partial<EnumeratorFactInput> | null, slicePath: string): string | undefined {
  if (typeof fact?.statement !== 'string' || typeof fact.sourceSentence !== 'string') return 'a fact has no statement or sourceSentence';
  try {
    createEnumeratedFact({ statement: fact.statement, sourceSentence: fact.sourceSentence, numericValue: fact.numericValue, slicePath });
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
}

function usableFacts(stdout: string, slicePath: string): EnumeratorReturn | string {
  let value: unknown;
  try {
    value = parseSubagentJsonInput(stdout, 'second opinion', 'its output').value;
  } catch {
    return 'it returned no usable "facts" list: its output is not JSON';
  }
  const facts = (value as { facts?: unknown } | null)?.facts;
  if (!Array.isArray(facts) || facts.length === 0) return 'it returned no usable "facts" list';
  const problem = facts.map((fact) => factProblem(fact as Partial<EnumeratorFactInput> | null, slicePath)).find((p) => p !== undefined);
  return problem === undefined ? ({ facts } as EnumeratorReturn) : `it returned no usable "facts" list: ${problem}`;
}

function report(result: SecondOpinionResult, mapped: boolean): void {
  for (const { harness, problem } of result.skipped) console.log(`Skipped ${HARNESS_NAMES[harness]}: ${problem}.`);
  if (result.answeredBy !== undefined) {
    console.log(`The second opinion came from ${HARNESS_NAMES[result.answeredBy]}, saved to ${result.out}. Pass that file as enumerator B.`);
  } else {
    const why = mapped ? 'boardsmith.json maps second-opinion to its own agent' : 'no other model family answered';
    console.log(`${why[0].toUpperCase()}${why.slice(1)}, so dispatch ${result.agent} as before.`);
  }
  console.log(`Run log: Agent: ${result.agent}; Detail: ${result.detail}.`);
}

export async function secondOpinionCommand(options: SecondOpinionOptions): Promise<SecondOpinionResult> {
  const projectDir = projectDirOption(options.project);
  if (!options.slicePath) throw new Error('second-opinion requires --slice-path <path>.');
  const own = runningHarness(options.harness);
  const config = await readProjectConfig(projectDir, { command: 'boardsmith-pipeline second-opinion', purpose: 'tell which agent gives the second opinion' });
  const agent = agentTypeFor(config, 'second-opinion');
  const mapped = agent !== defaultAgentType('second-opinion');
  const { slicePath, text } = await readSliceArgument(projectDir, options.slicePath, 'second-opinion');
  // Keyed by the whole slice path, and cleared first, so no run can pass on another slice's or an older run's facts.
  const out = join(projectDir, '.boardsmith', 'second-opinion', `${slicePath}.json`);
  await fs.rm(out, { force: true });
  const result: SecondOpinionResult = { agent, detail: mapped ? `answered by ${agent}` : `answered by ${own}`, skipped: [] };

  if (!mapped) {
    const prompt = await enumerationPrompt(buildEnumeratorPayload({ path: slicePath, text }));
    for (const harness of HARNESSES.filter((h) => h !== own)) {
      const run = await runCli(harness, prompt);
      const facts = run.ok ? usableFacts(run.stdout, slicePath) : run.problem;
      if (typeof facts === 'string') {
        result.skipped.push({ harness, problem: facts });
        continue;
      }
      await fs.mkdir(dirname(out), { recursive: true });
      await atomicWriteFile(out, `${JSON.stringify(facts, null, 2)}\n`);
      Object.assign(result, { answeredBy: harness, out, detail: `answered by ${harness}` });
      break;
    }
  }

  if (options.json) console.log(JSON.stringify(result, null, 2));
  else report(result, mapped);
  return result;
}
