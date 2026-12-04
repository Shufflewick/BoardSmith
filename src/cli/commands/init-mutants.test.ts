import { describe, it, expect, vi } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { initCommand, type InitOptions } from './init.js';
import { runDiffMutationCheck } from './test-step-mutation.js';
import { changedSince, resolveBase } from './verify.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { linkGameModules } from '../../testing/installed-modules.test-helper.js';
import { commitAll, git } from '../lib/verify-result.test-helper.js';

vi.setConfig({ testTimeout: 600_000 });

// The first branch of a repository init scaffolded into carries the whole scaffold, and `boardsmith mutate` samples any of its mutants (#1915).
async function firstBranchScaffold(name: string, options: Pick<InitOptions, 'world' | 'sim' | 'realtime'>): Promise<string> {
  const tree = tempTree('bs-init-mutants-');
  const dir = join(tree, 'repo');
  mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  commitAll(dir, 'init');
  git(dir, 'switch', '-q', '-c', 'ingest-rules');
  const cwd = process.cwd();
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  process.chdir(dir);
  try {
    await initCommand(name, { withoutRulebook: true, intoExisting: true, ...options });
  } finally {
    process.chdir(cwd);
    log.mockRestore();
  }
  linkGameModules(dir);
  commitAll(dir, 'scaffold');
  return dir;
}

async function everyMutant(dir: string) {
  const base = await resolveBase(dir, 'main');
  const { code } = await changedSince(dir, base.commit);
  return runDiffMutationCheck({ projectDir: dir, added: code, log: () => {}, every: true, budget: { trials: 4, workers: 4 } });
}

describe('an untouched scaffold passes its first branch\'s mutation gate, whichever mutants are sampled (#1915)', () => {
  it.each([
    ['a table game', 'cursed', {}],
    ['a simulator with no UI yet', 'tally', { sim: true }],
    ['a persistent world', 'wilds', { world: true }],
    ['a real-time game', 'pushy', { realtime: true }],
  ] as const)('%s: a fast test kills every mutant of its code', async (_kind, name, options) => {
    const result = await everyMutant(await firstBranchScaffold(name, options));
    expect(result.notGreen).toBeUndefined();
    expect(result.summary.mutants).toBeGreaterThan(0);
    expect({ survivors: result.survivors, unreached: result.unreached, timedOut: result.timedOut }).toEqual({ survivors: [], unreached: [], timedOut: [] });
  });
});
