import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { designProjectFixtures } from './design-project.test-helper.js';
import { secondOpinionCommand } from './second-opinion.js';

let tree: string;
let bin: string;
let out: string;
const { makeProject } = designProjectFixtures(() => tree);

const SLICE = 'rulebook/01-x.md';
const SLICE_TEXT = 'Card numbers range from 1 to 7.\n\nDerived (p.1): There are 7 unique numbers.\n';

const facts = (statement: string) => JSON.stringify({ facts: [{ statement, sourceSentence: 'Card numbers range from 1 to 7.' }] });

// Answers only a prompt carrying the enumeration contract and the slice's quotes, never its Derived line.
function answering(reply: string): string {
  return [
    'prompt="$*$(cat)"',
    'case "$prompt" in *"There are 7 unique numbers"*) echo "saw the Derived line"; exit 3;; esac',
    'case "$prompt" in *"Fact Enumeration"*"BS-ENUMERATE-V1"*"Card numbers range from 1 to 7."*) ;; *) echo "no contract or payload"; exit 4;; esac',
    `printf '%s' '${reply}'`,
  ].join('\n');
}

async function harnessCli(name: 'claude' | 'codex' | 'agy', body: string): Promise<void> {
  await fs.writeFile(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

async function project(config: Record<string, unknown> = {}): Promise<string> {
  const dir = await makeProject({ [SLICE]: SLICE_TEXT });
  await fs.writeFile(join(dir, 'boardsmith.json'), JSON.stringify({ name: 'game', ...config }));
  return dir;
}

beforeEach(async () => {
  tree = tempTree('bs-second-opinion-');
  bin = join(tree, 'bin');
  out = join(tree, 'second-opinion', 'enumerator-b.json');
  await fs.mkdir(bin);
  // Only the stubs, so a harness CLI installed on this machine is never run.
  vi.stubEnv('PATH', `${bin}:/usr/bin:/bin`);
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe.skipIf(process.platform === 'win32')('boardsmith-pipeline second-opinion', () => {
  it('asks another family than the skill\'s own, sending it the contract and the quotes, and saves its facts', async () => {
    const dir = await project();
    await harnessCli('claude', answering(facts('from claude')));
    await harnessCli('codex', answering(facts('from codex')));
    const result = await secondOpinionCommand({ project: dir, harness: 'claude', slicePath: SLICE, out });
    expect(result).toEqual({ answeredBy: 'codex', agent: 'bs-second-opinion', out, skipped: [] });
    expect(JSON.parse(await fs.readFile(out, 'utf-8')).facts[0].statement).toBe('from codex');
  });

  it('skips a family whose CLI is missing, fails, or returns no usable facts, and says why', async () => {
    const dir = await project();
    await harnessCli('agy', 'echo "Please sign in with agy login" >&2; exit 1');
    const failing = await secondOpinionCommand({ project: dir, harness: 'claude', slicePath: SLICE, out });
    expect(failing.answeredBy).toBeUndefined();
    expect(failing.skipped).toEqual([
      { harness: 'codex', problem: expect.stringMatching(/codex is not installed/) },
      { harness: 'antigravity', problem: expect.stringMatching(/exited with code 1.*Please sign in/s) },
    ]);
    expect(existsSync(out)).toBe(false);

    await harnessCli('codex', answering('I could not find any facts.'));
    await harnessCli('agy', answering(facts('from antigravity')));
    const next = await secondOpinionCommand({ project: dir, harness: 'claude', slicePath: SLICE, out });
    expect(next.skipped).toEqual([{ harness: 'codex', problem: expect.stringMatching(/no usable "facts" list/) }]);
    expect(next.answeredBy).toBe('antigravity');
  });

  it('falls back to the bs-second-opinion agent in the skill\'s own harness when no other family answers', async () => {
    const dir = await project();
    const result = await secondOpinionCommand({ project: dir, harness: 'codex', slicePath: SLICE, out });
    expect(result).toEqual({ agent: 'bs-second-opinion', skipped: [expect.objectContaining({ harness: 'claude' }), expect.objectContaining({ harness: 'antigravity' })] });
  });

  it('exits once it has an answer, even after a CLI it tried was missing', async () => {
    const dir = await project();
    await harnessCli('agy', answering(facts('from antigravity')));
    const cli = fileURLToPath(new URL('../../../bin/boardsmith-pipeline.js', import.meta.url));
    const args = [cli, 'second-opinion', '--project', dir, '--harness', 'claude', '--slice-path', SLICE, '--out', out];
    const { stdout } = await promisify(execFile)(process.execPath, args, { env: { ...process.env }, timeout: 60_000 });
    expect(stdout).toMatch(/Skipped Codex: codex is not installed.*came from Antigravity/s);
  }, 90_000);

  it('runs no other family when boardsmith.json maps second-opinion to an agent of its own', async () => {
    const dir = await project({ agents: { 'second-opinion': 'my-checker' } });
    await harnessCli('codex', answering(facts('from codex')));
    const result = await secondOpinionCommand({ project: dir, harness: 'claude', slicePath: SLICE, out });
    expect(result).toEqual({ agent: 'my-checker', skipped: [] });
    expect(existsSync(out)).toBe(false);
  });
});
