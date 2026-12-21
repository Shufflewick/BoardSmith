import { spawn } from 'node:child_process';
import { mkdtempSync, promises as fs, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { agentTypeFor, defaultAgentType, readProjectConfig } from '../lib/agent-roles.js';
import { atomicWriteFile } from '../lib/atomic-write-file.js';
import { boardsmithPackageRoot } from '../lib/boardsmith-version.js';
import { projectDirOption } from '../lib/user-path.js';
import { HARNESSES, HARNESS_NAMES, type Harness, runningHarness } from './role-agent-files.js';
import { type EnumeratorFactInput, type EnumeratorReturn, parseSubagentJsonInput, readSliceArgument } from './verify-derive-check.js';
import { buildEnumeratorPayload, createEnumeratedFact } from './verify-enumerate.js';

// Each family's own CLI, run so it can change nothing: Claude with no tools, Codex in its read-only sandbox, Antigravity in plan mode.
const FAMILY_CLIS: Record<Harness, { command: string; args: (prompt: string) => string[]; stdin: boolean }> = {
  claude: { command: 'claude', args: () => ['-p', '--tools', ''], stdin: true },
  codex: { command: 'codex', args: () => ['exec', '-s', 'read-only', '--skip-git-repo-check', '-'], stdin: true },
  antigravity: { command: 'agy', args: (prompt) => ['-p', prompt, '--mode', 'plan'], stdin: false },
};

// Stops only a CLI that hangs, such as one waiting for a sign-in nobody will give.
const HUNG_AFTER_MS = 30 * 60 * 1000;

export interface SecondOpinionOptions {
  project?: string;
  harness?: string;
  slicePath?: string;
  out?: string;
  json?: boolean;
}

export interface SecondOpinionResult {
  agent: string;
  answeredBy?: Harness;
  out?: string;
  skipped: Array<{ harness: Harness; problem: string }>;
}

async function enumerationPrompt(payload: string): Promise<string> {
  const contract = await fs.readFile(join(boardsmithPackageRoot(), 'src', 'cli', 'slash-command', 'bs', 'verify', 'enumerate-facts.md'), 'utf-8');
  return [
    'You are dispatched as a fresh agent for one BoardSmith check. Read no file and change nothing: everything you need is below.',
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

function runCli(harness: Harness, prompt: string): Promise<{ ok: true; stdout: string } | { ok: false; problem: string }> {
  const { command, args, stdin } = FAMILY_CLIS[harness];
  const cwd = mkdtempSync(join(tmpdir(), 'bs-second-opinion-'));
  return new Promise((resolve) => {
    const child = spawn(command, args(prompt), { cwd });
    // Not spawn's own timeout, which a CLI that never started leaves running.
    const hung = setTimeout(() => child.kill('SIGKILL'), HUNG_AFTER_MS);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.stdin.on('error', () => {});
    child.stdin.end(stdin ? prompt : '');
    const settle = (result: { ok: true; stdout: string } | { ok: false; problem: string }) => {
      clearTimeout(hung);
      rmSync(cwd, { recursive: true, force: true });
      resolve(result);
    };
    child.on('error', (error: NodeJS.ErrnoException) => {
      settle({ ok: false, problem: error.code === 'ENOENT' ? `${command} is not installed (not found on PATH)` : `${command} could not start: ${error.message}` });
    });
    child.on('close', (code, signal) => {
      if (code === 0) return settle({ ok: true, stdout });
      const said = (stderr.trim() || stdout.trim()).split('\n').slice(-3).join(' ');
      settle({ ok: false, problem: `${command} ${signal ? `was stopped (${signal})` : `exited with code ${code}`}${said ? `: ${said}` : ''}` });
    });
  });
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
  try {
    for (const fact of facts as Array<Partial<EnumeratorFactInput> | null>) {
      if (typeof fact?.statement !== 'string' || typeof fact.sourceSentence !== 'string') throw new Error('a fact has no statement or sourceSentence');
      createEnumeratedFact({ statement: fact.statement, sourceSentence: fact.sourceSentence, numericValue: fact.numericValue, slicePath });
    }
  } catch (error) {
    return `it returned no usable "facts" list: ${(error as Error).message}`;
  }
  return { facts } as EnumeratorReturn;
}

function report(result: SecondOpinionResult, own: Harness, mapped: boolean): void {
  for (const { harness, problem } of result.skipped) console.log(`Skipped ${HARNESS_NAMES[harness]}: ${problem}.`);
  if (result.answeredBy !== undefined) {
    console.log(`The second opinion came from ${HARNESS_NAMES[result.answeredBy]}, saved to ${result.out}. Pass that file as enumerator B.`);
    console.log(`Run log: Agent: ${result.agent}; Detail: answered by ${result.answeredBy}.`);
    return;
  }
  const why = mapped ? 'boardsmith.json maps second-opinion to its own agent' : 'no other model family answered';
  console.log(`${why[0].toUpperCase()}${why.slice(1)}, so dispatch ${result.agent} as before.`);
  console.log(`Run log: Agent: ${result.agent}; Detail: answered by ${own}.`);
}

export async function secondOpinionCommand(options: SecondOpinionOptions): Promise<SecondOpinionResult> {
  const projectDir = projectDirOption(options.project);
  if (!options.slicePath) throw new Error('second-opinion requires --slice-path <path>.');
  if (!options.out) throw new Error('second-opinion requires --out <file>, where it saves the facts the other family returns.');
  const own = runningHarness(options.harness);
  const config = await readProjectConfig(projectDir, { command: 'boardsmith-pipeline second-opinion', purpose: 'tell which agent gives the second opinion' });
  const agent = agentTypeFor(config, 'second-opinion');
  const mapped = agent !== defaultAgentType('second-opinion');
  const result: SecondOpinionResult = { agent, skipped: [] };

  if (!mapped) {
    const { slicePath, text } = await readSliceArgument(projectDir, options.slicePath, 'second-opinion');
    const prompt = await enumerationPrompt(buildEnumeratorPayload({ path: slicePath, text }));
    for (const harness of HARNESSES.filter((h) => h !== own)) {
      const run = await runCli(harness, prompt);
      const facts = run.ok ? usableFacts(run.stdout, slicePath) : run.problem;
      if (typeof facts === 'string') {
        result.skipped.push({ harness, problem: facts });
        continue;
      }
      const out = resolve(projectDir, options.out);
      await fs.mkdir(dirname(out), { recursive: true });
      await atomicWriteFile(out, `${JSON.stringify(facts, null, 2)}\n`);
      Object.assign(result, { answeredBy: harness, out });
      break;
    }
  }

  if (options.json) console.log(JSON.stringify(result, null, 2));
  else report(result, own, mapped);
  return result;
}
