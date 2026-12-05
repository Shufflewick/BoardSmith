import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';

import { diffContract, nextContract, nextProtocol, protocolProblems, recordable, unmintedPackedChanges } from './contract.js';
import { createProgram } from '../cli.js';
import type { EngineContract, PlatformProtocolVersion } from '../../contract/index.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';

const BASE: EngineContract = {
  revision: 4,
  surfaceHash: 'aaaa',
  payloadHash: 'bbbb',
  formatHash: 'ffff',
  history: [
    {
      revision: 4,
      date: '2026-01-01',
      surfaceHash: 'aaaa',
      payloadHash: 'bbbb',
      formatHash: 'ffff',
      summary: 'the previous revision, long enough to be useful to a reader',
    },
  ],
};

describe('diffContract', () => {
  it('reports no drift when both fingerprints match', () => {
    expect(diffContract(BASE, { surfaceHash: 'aaaa', payloadHash: 'bbbb', formatHash: 'ffff' }))
      .toEqual({
        surfaceChanged: false,
        payloadChanged: false,
        formatChanged: false,
        drifted: false,
      });
  });

  it('reports drift when the committed contract declares no format at all', () => {
    const undeclared = { ...BASE, formatHash: undefined } as unknown as EngineContract;
    expect(diffContract(undeclared, { surfaceHash: 'aaaa', payloadHash: 'bbbb', formatHash: 'ffff' }))
      .toMatchObject({ formatChanged: true, drifted: true });
  });

  it('separates a format change from a payload change', () => {
    expect(diffContract(BASE, { surfaceHash: 'aaaa', payloadHash: 'zzzz', formatHash: 'ffff' }))
      .toMatchObject({ formatChanged: false, payloadChanged: true, drifted: true });
    expect(diffContract(BASE, { surfaceHash: 'aaaa', payloadHash: 'bbbb', formatHash: 'zzzz' }))
      .toMatchObject({ formatChanged: true, payloadChanged: false, drifted: true });
  });

  it('distinguishes a surface change from a payload change', () => {
    expect(diffContract(BASE, { surfaceHash: 'zzzz', payloadHash: 'bbbb', formatHash: 'ffff' }))
      .toMatchObject({ surfaceChanged: true, payloadChanged: false, drifted: true });
    expect(diffContract(BASE, { surfaceHash: 'aaaa', payloadHash: 'zzzz', formatHash: 'ffff' }))
      .toMatchObject({ surfaceChanged: false, payloadChanged: true, drifted: true });
  });
});

describe('nextContract', () => {
  const computed = { surfaceHash: 'cccc', payloadHash: 'dddd', formatHash: 'eeee' };

  it('bumps the revision and appends history', () => {
    const next = nextContract(BASE, computed, {
      summary: 'a normal engine change that keeps old bundles running',
      date: '2026-02-02',
    });

    expect(next.revision).toBe(5);
    expect(next.surfaceHash).toBe('cccc');
    expect(next.history).toHaveLength(2);
    expect(next.history[1]).toMatchObject({ revision: 5, date: '2026-02-02' });
  });

  it('keeps the head of history in sync with the top-level fields', () => {
    const next = nextContract(BASE, computed, {
      summary: 'a change whose head entry must mirror the top-level fields',
      date: '2026-02-02',
    });
    const head = next.history[next.history.length - 1]!;

    expect({
      revision: head.revision,
      surfaceHash: head.surfaceHash,
      payloadHash: head.payloadHash,
      formatHash: head.formatHash,
    }).toEqual({
      revision: next.revision,
      surfaceHash: next.surfaceHash,
      payloadHash: next.payloadHash,
      formatHash: next.formatHash,
    });
  });

  it('never rewrites earlier history entries', () => {
    const next = nextContract(BASE, computed, {
      summary: 'a change that must leave the historical record alone',
      date: '2026-02-02',
    });

    expect(next.history[0]).toEqual(BASE.history[0]);
  });
});

describe('recordable', () => {
  const still = { surfaceChanged: false, payloadChanged: false, formatChanged: false, drifted: false };
  const moved = { surfaceChanged: true, payloadChanged: false, formatChanged: false, drifted: true };

  it('records a revision whenever a fingerprint moved', () => {
    expect(recordable(moved, { adopt: false })).toEqual({ record: true, reason: 'drift' });
  });

  it('refuses a revision that would mean nothing', () => {
    expect(recordable(still, { adopt: false })).toEqual({
      record: false,
      reason: 'nothing',
    });
  });

  it('records a revision the platform must ADOPT though no fingerprint can see it', () => {
    expect(recordable(still, { adopt: true })).toEqual({
      record: true,
      reason: 'adopt',
    });
  });

  it('refuses --adopt when the contract moved on its own', () => {
    expect(recordable(moved, { adopt: true })).toEqual({
      record: false,
      reason: 'adopt-not-needed',
    });
  });
});

describe('boardsmith contract options (#524)', () => {
  it('has no --breaking: a true ABI break is an ordinary revision the platform answers by raising its minimum', () => {
    const contract = createProgram().commands.find((c) => c.name() === 'contract')!;
    expect(contract.options.map((o) => o.long)).not.toContain('--breaking');
  });
});

const git = (repo: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
    cwd: repo,
    encoding: 'utf8',
  }).trim();

function write(repo: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  }
}

async function unmintedAfter(files: Record<string, string>, remove: string[] = []): Promise<string[]> {
  const repo = tempTree('bs-unminted-');
  git(repo, 'init', '-q');
  write(repo, {
    'package.json': JSON.stringify({ name: 'engine', version: '0.0.1', files: ['src', '!src/**/*.test.ts'] }),
    'src/contract/engine-contract.json': JSON.stringify({ revision: 1 }),
    'src/ui.ts': 'export const label = 1;\n',
    'src/gone.ts': 'export const gone = 1;\n',
    'src/ui.test.ts': 'test\n',
    'notes.md': 'not packed\n',
  });
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'base');
  const base = git(repo, 'rev-parse', 'HEAD');
  write(repo, files);
  for (const path of remove) git(repo, 'rm', '-q', path);
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'change');
  return unmintedPackedChanges(repo, base);
}

// Slow one-time setup lives here, where no test timeout applies: each case exports and packs two trees.
const changedAndDeleted = await unmintedAfter({ 'src/ui.ts': 'export const label = 2;\n' }, ['src/gone.ts']);
const unpackedOnly = await unmintedAfter({ 'notes.md': 'edited\n', 'src/ui.test.ts': 'edited\n' });
const tabbed = await unmintedAfter({ 'src/tab\tname.ts': 'export const tab = 1;\n' });
const minted = await unmintedAfter({
  'src/ui.ts': 'export const label = 2;\n',
  'src/contract/engine-contract.json': JSON.stringify({ revision: 2 }),
});

// Builds a TypeScript program for the protocol fingerprint, so it runs here, where no test timeout applies.
const repoCheck = await (async () => {
  process.exitCode = undefined;
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    await createProgram().parseAsync(['node', 'boardsmith', 'contract', '--minted-since', 'HEAD']);
    return { printed: log.mock.calls.flat().join(''), exitCode: process.exitCode };
  } finally {
    log.mockRestore();
    process.exitCode = undefined;
  }
})();

describe('unmintedPackedChanges (#1534)', () => {
  it('names a packed file changed, and one deleted, with no new revision', () => {
    expect(changedAndDeleted).toEqual(['src/gone.ts', 'src/ui.ts']);
  });

  it('names a packed file whose name holds a tab whole (#1692)', () => {
    expect(tabbed).toEqual(['src/tab\tname.ts']);
  });

  it('passes a change to files the package does not pack', () => {
    expect(unpackedOnly).toEqual([]);
  });

  it('passes a packed change that mints a revision', () => {
    expect(minted).toEqual([]);
  });

  it('refuses --minted-since alongside an option that records a revision', async () => {
    process.exitCode = undefined;
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await createProgram().parseAsync(['node', 'boardsmith', 'contract', '--minted-since', 'HEAD', '--update', '--adopt', '--summary', 'x']);
      expect(error.mock.calls.flat().join('')).toContain('--minted-since only checks');
      expect(process.exitCode).toBe(1);
    } finally {
      error.mockRestore();
      process.exitCode = undefined;
    }
  });

  it('is what `boardsmith contract --minted-since` checks in this repository', () => {
    expect(repoCheck.printed).toContain('No file the platform packs changed since HEAD');
    expect(repoCheck.printed).toContain('The platform protocol matches its newest recorded version');
    expect(repoCheck.exitCode).toBeUndefined();
  });
});

const VERSION_1: PlatformProtocolVersion = { version: 1, date: '2026-12-01', protocolHash: 'p1', summary: 'the first protocol' };
const VERSION_2: PlatformProtocolVersion = { version: 2, date: '2026-12-02', protocolHash: 'p2', summary: 'a field added' };

describe('the platform protocol version (#1946)', () => {
  it('passes a tree whose protocol matches its newest version', () => {
    expect(protocolProblems([VERSION_1], [VERSION_1], 'p1')).toEqual([]);
  });

  it('passes a change that moves the protocol and records a new version', () => {
    expect(protocolProblems([VERSION_1], [VERSION_1, VERSION_2], 'p2')).toEqual([]);
  });

  it('passes the first version recorded where the base had none', () => {
    expect(protocolProblems([], [VERSION_1], 'p1')).toEqual([]);
  });

  it('refuses a protocol that moved without a new version', () => {
    const [problem] = protocolProblems([VERSION_1], [VERSION_1], 'p9');
    expect(problem).toContain('version 1 records it as it was');
    expect(problem).toContain('boardsmith contract --bump-protocol --summary');
  });

  it('refuses a recorded version rewritten to match a moved protocol', () => {
    const rewritten = { ...VERSION_1, protocolHash: 'p9' };
    expect(protocolProblems([VERSION_1], [rewritten], 'p9').join('\n')).toContain('rewrites version 1');
  });

  it('passes a recorded version whose keys were reordered', () => {
    const reordered = { summary: VERSION_1.summary, protocolHash: 'p1', date: VERSION_1.date, version: 1 };
    expect(protocolProblems([VERSION_1], [reordered], 'p1')).toEqual([]);
  });

  it('refuses a recorded version dropped', () => {
    expect(protocolProblems([VERSION_1, VERSION_2], [VERSION_2], 'p2').join('\n')).toContain('rewrites version 1');
  });

  it('refuses a version that skips a number', () => {
    const skipped = { ...VERSION_2, version: 3 };
    expect(protocolProblems([VERSION_1], [VERSION_1, skipped], 'p2').join('\n')).toContain('version 3 follows version 1');
  });

  it('refuses a tree that records no version', () => {
    expect(protocolProblems([], [], 'p1').join('\n')).toContain('records no platform protocol version');
  });

  it('records the next version after the newest, keeping every earlier one', () => {
    expect(nextProtocol([VERSION_1], 'p2', { summary: 'a field added', date: '2026-12-02' })).toEqual([VERSION_1, VERSION_2]);
  });
});
