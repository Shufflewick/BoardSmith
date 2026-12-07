import { describe, it, expect, vi } from 'vitest';

import { nextContract, nextProtocol, protocolProblems } from './contract.js';
import { createProgram } from '../cli.js';
import type { EngineContract, PlatformProtocolVersion } from '../../contract/index.js';

const BASE: EngineContract = {
  revision: 4,
  formatHash: 'ffff',
  history: [
    {
      revision: 4,
      date: '2026-01-01',
      formatHash: 'ffff',
      summary: 'the previous revision, long enough to be useful to a reader',
    },
  ],
};

describe('nextContract', () => {
  it('bumps the revision and appends history with the current format', () => {
    const next = nextContract(BASE, 'eeee', {
      summary: 'a normal engine change that keeps old bundles running',
      date: '2026-02-02',
    });

    expect(next).toEqual({
      revision: 5,
      formatHash: 'eeee',
      history: [
        BASE.history[0],
        { revision: 5, date: '2026-02-02', formatHash: 'eeee', summary: 'a normal engine change that keeps old bundles running' },
      ],
    });
  });
});

describe('boardsmith contract options', () => {
  it('mints no revision per packed change: no --adopt or --minted-since, and --since checks the protocol (#1949)', () => {
    const contract = createProgram().commands.find((c) => c.name() === 'contract')!;
    const options = contract.options.map((o) => o.long);
    expect(options).toContain('--since');
    expect(options).not.toContain('--adopt');
    expect(options).not.toContain('--minted-since');
  });
});

async function runContract(...args: string[]): Promise<{ printed: string; exitCode: number | string | undefined }> {
  process.exitCode = undefined;
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await createProgram().parseAsync(['node', 'boardsmith', 'contract', ...args]);
    return { printed: [...log.mock.calls, ...error.mock.calls].flat().join(''), exitCode: process.exitCode };
  } finally {
    log.mockRestore();
    error.mockRestore();
    process.exitCode = undefined;
  }
}

// Builds a TypeScript program for the protocol fingerprint, so it runs here, where no test timeout applies.
const repoCheck = await runContract('--since', 'HEAD');

describe('boardsmith contract (#1949)', () => {
  it('is what verify checks in this repository: the stored world format and the platform protocol', () => {
    expect(repoCheck.printed).toContain('The engine stores a world\'s partitions in the recorded format');
    expect(repoCheck.printed).toContain('The platform protocol matches its newest recorded version');
    expect(repoCheck.exitCode).toBeUndefined();
  });

  it('refuses a --summary that would record nothing, so no one thinks it recorded a revision', async () => {
    const refused = await runContract('--summary', 'Deck API changed');
    expect(refused.printed).toContain('--summary goes with --update or --bump-protocol');
    expect(refused.exitCode).toBe(1);
  });

  it('refuses --since alongside an option that records', async () => {
    const refused = await runContract('--since', 'HEAD', '--update', '--summary', 'x');
    expect(refused.printed).toContain('--since only checks');
    expect(refused.exitCode).toBe(1);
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
