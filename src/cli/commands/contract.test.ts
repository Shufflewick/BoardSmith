import { describe, it, expect, vi } from 'vitest';

import { formatProblems, nextContract, nextRulesWire, nextVersion, PAGE_FORMAT, REALTIME, rulesWireProblems } from './contract.js';
import { createProgram } from '../cli.js';
import type { EngineContract } from '../../contract/index.js';

import.meta.glob(['../../contract/realtime-protocol.json', '../../contract/page-format.json', '../../contract/rules-wire.json']);

const BASE: EngineContract = {
  revision: 4,
  history: [{ revision: 4, date: '2026-01-01', summary: 'the previous revision, long enough to be useful to a reader' }],
};

describe('nextContract', () => {
  it('bumps the revision and appends its history', () => {
    const next = nextContract(BASE, {
      summary: 'a normal engine change that keeps old bundles running',
      date: '2026-02-02',
    });

    expect(next).toEqual({
      revision: 5,
      history: [BASE.history[0], { revision: 5, date: '2026-02-02', summary: 'a normal engine change that keeps old bundles running' }],
    });
  });
});

describe('boardsmith contract options', () => {
  it('mints no revision per packed change: no --adopt or --minted-since, and --since checks the protocols (#1949)', () => {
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

// Builds a TypeScript program for the protocol fingerprints, so it runs here, where no test timeout applies.
const repoCheck = await runContract('--since', 'HEAD');

describe('boardsmith contract (#1949)', () => {
  it('is what verify checks in this repository: the real-time protocol, the page format and the rules wire', () => {
    expect(repoCheck.printed).toContain('The real-time protocol matches the fingerprint recorded for its version');
    expect(repoCheck.printed).toContain('The page format matches the fingerprint recorded for its version');
    expect(repoCheck.printed).toContain('The rules wire matches its newest recorded version');
    expect(repoCheck.exitCode).toBeUndefined();
  });

  it('refuses a --summary that would record nothing, so no one thinks it recorded a revision', async () => {
    const refused = await runContract('--summary', 'Deck API changed');
    expect(refused.printed).toContain('--summary goes with --update');
    expect(refused.exitCode).toBe(1);
  });

  it.each([
    ['--record-realtime', '--since', 'HEAD'],
    ['--record-page-format', '--update', '--summary', 'x'],
    ['--record-realtime', '--record-rules-wire'],
    ['--record-page-format', '--record-rules-wire'],
  ])('refuses %s alongside another option, so a check never records and neither of two records alone (#2052)', async (...args) => {
    const refused = await runContract(...args);
    expect(refused.printed).toContain(`${args[0]} records one thing on its own`);
    expect(refused.exitCode).toBe(1);
  });

  it('refuses --since alongside an option that records', async () => {
    const refused = await runContract('--since', 'HEAD', '--update', '--summary', 'x');
    expect(refused.printed).toContain('--since only checks');
    expect(refused.exitCode).toBe(1);
  });
});

describe.each([REALTIME, PAGE_FORMAT])('the version of the $name (#1971, #2229)', (format) => {
  const at = (version: number) => ({ ...format, version });

  it('passes messages that match the fingerprint recorded for their version, or the first recorded where the base had none', () => {
    expect(formatProblems(at(3), { 3: 'r3' }, { 3: 'r3' }, 'r3')).toEqual([]);
    expect(formatProblems(at(3), {}, { 3: 'r3' }, 'r3')).toEqual([]);
  });

  it('passes a change that raises the version and records it', () => {
    expect(formatProblems(at(4), { 3: 'r3' }, { 3: 'r3', 4: 'r4' }, 'r4')).toEqual([]);
  });

  it('refuses a change that keeps the version, saying where to raise it and how to record it', () => {
    const [problem] = formatProblems(at(3), { 3: 'r3' }, { 3: 'r3' }, 'r9');
    expect(problem).toContain(`${format.name} version 3 records it as it was`);
    expect(problem).toContain(`Raise ${format.constant} in ${format.source}`);
    expect(problem).toContain(format.record);
  });

  it('refuses a recorded version refreshed or dropped', () => {
    expect(formatProblems(at(3), { 3: 'r3' }, { 3: 'r9' }, 'r9').join('\n')).toContain(`rewrites the fingerprint of ${format.name} version 3`);
    expect(formatProblems(at(4), { 3: 'r3' }, { 4: 'r4' }, 'r4').join('\n')).toContain(`rewrites the fingerprint of ${format.name} version 3`);
  });

  it('refuses a version raised without recording its fingerprint', () => {
    const [problem] = formatProblems(at(4), { 3: 'r3' }, { 3: 'r3' }, 'r4');
    expect(problem).toContain(`Version 4 of the ${format.name} has no recorded fingerprint`);
    expect(problem).toContain(format.record);
  });

  it('refuses a version below one already recorded, which a published page may still speak (#1971 review F1)', () => {
    expect(formatProblems(at(2), { 3: 'r3' }, { 2: 'r2', 3: 'r3' }, 'r2').join('\n')).toContain('below version 3');
    expect(formatProblems(at(3), { 3: 'r3' }, { 3: 'r3', 4: 'r4' }, 'r3').join('\n')).toContain('below version 4');
  });

  it('records the fingerprint of a new version, keeping every earlier one', () => {
    expect(nextVersion(at(4), { 3: 'r3' }, 'r4')).toEqual({ 3: 'r3', 4: 'r4' });
  });

  it('refuses to record over a version that holds another fingerprint, below one already recorded, or with nothing new', () => {
    expect(() => nextVersion(at(3), { 3: 'r3' }, 'r9')).toThrow(`Raise ${format.constant} in ${format.source}`);
    expect(() => nextVersion(at(2), { 3: 'r3' }, 'r2')).toThrow('below version 3');
    expect(() => nextVersion(at(3), { 3: 'r3' }, 'r3')).toThrow('Nothing to record');
  });
});

describe('from version 16 the rules wire only grows (#2052, #2228)', () => {
  const FIRST = { 16: { play: 'p', setup: 's' } };

  it('passes a wire whose members match the newest version', () => {
    expect(rulesWireProblems(FIRST, FIRST, { play: 'p', setup: 's' })).toEqual([]);
  });

  it('passes a new version that adds a member and keeps the rest', () => {
    expect(rulesWireProblems(FIRST, { ...FIRST, 17: { play: 'p', setup: 's', undo: 'u' } }, { play: 'p', setup: 's', undo: 'u' })).toEqual([]);
  });

  it('refuses a member that changed, naming it and the version that recorded it', () => {
    const [problem] = rulesWireProblems(FIRST, FIRST, { play: 'p2', setup: 's' });
    expect(problem).toContain('The rules wire member play changed since version 16 recorded it');
    expect(problem).toContain('add a member with a new name');
  });

  it('refuses a member taken away', () => {
    expect(rulesWireProblems(FIRST, FIRST, { setup: 's' }).join('\n')).toContain('The rules wire no longer has play, which version 16 has');
  });

  it('refuses a member added without recording a version', () => {
    const [problem] = rulesWireProblems(FIRST, FIRST, { play: 'p', setup: 's', undo: 'u' });
    expect(problem).toContain('gained undo since version 16');
    expect(problem).toContain('boardsmith contract --record-rules-wire');
  });

  it('refuses a recorded version rewritten or dropped', () => {
    expect(rulesWireProblems(FIRST, { 16: { play: 'p', setup: 's', undo: 'u' } }, { play: 'p', setup: 's', undo: 'u' }).join('\n')).toContain('rewrites version 16 of the rules wire');
    expect(rulesWireProblems(FIRST, {}, {}).join('\n')).toContain('rewrites version 16 of the rules wire');
  });

  it('lets the versions before 16 go, whose members are superseded, and no later one', () => {
    const before = { 14: { play: 'old', worldPlay: 'w' }, 15: { play: 'old', worldPlay: 'w', worldMove: 'm' } };
    expect(rulesWireProblems(before, FIRST, { play: 'p', setup: 's' })).toEqual([]);
    expect(rulesWireProblems({ ...before, ...FIRST }, { 17: { play: 'p' } }, { play: 'p' }).join('\n')).toContain('rewrites version 16 of the rules wire');
  });

  it('refuses a version numbered before 16', () => {
    expect(rulesWireProblems({}, { 15: { play: 'p' } }, { play: 'p' }).join('\n')).toContain('version 15 is out of place: versions count up from 16');
  });

  it('records an addition as the next version, keeping every earlier one', () => {
    expect(nextRulesWire(FIRST, { play: 'p', setup: 's', undo: 'u' })).toEqual({ ...FIRST, 17: { play: 'p', setup: 's', undo: 'u' } });
    expect(nextRulesWire({}, { play: 'p' })).toEqual({ 16: { play: 'p' } });
  });

  it('refuses to record a wire that changed or lost a member, or that adds nothing', () => {
    expect(() => nextRulesWire(FIRST, { play: 'p2', setup: 's' })).toThrow('The rules wire member play changed');
    expect(() => nextRulesWire({ 16: FIRST[16], 18: FIRST[16] }, { play: 'p', setup: 's' })).toThrow('Nothing to record');
  });

  it('names a changed member once, from the first version that recorded it', () => {
    expect(rulesWireProblems({}, { ...FIRST, 17: FIRST[16] }, { play: 'p2', setup: 's' })).toEqual([expect.stringContaining('member play changed since version 16')]);
  });

  it('refuses a version that drops a member of the one before', () => {
    expect(rulesWireProblems({}, { ...FIRST, 17: { play: 'p' } }, { play: 'p', setup: 's' }).join('\n')).toContain('version 17 drops or changes a member of version 16');
  });
});
