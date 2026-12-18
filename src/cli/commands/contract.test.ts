import { describe, it, expect, vi } from 'vitest';

import { nextContract, nextProtocol, nextRealtime, nextRulesWire, protocolProblems, realtimeProblems, rulesWireProblems } from './contract.js';
import { createProgram } from '../cli.js';
import type { EngineContract, PlatformProtocolVersion } from '../../contract/index.js';

import.meta.glob(['../../contract/realtime-protocol.json', '../../contract/rules-wire.json']);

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
  it('is what verify checks in this repository: the stored world format, the platform protocol, the real-time protocol and the rules wire', () => {
    expect(repoCheck.printed).toContain('The engine stores a world\'s partitions in the recorded format');
    expect(repoCheck.printed).toContain('The platform protocol matches its newest recorded version');
    expect(repoCheck.printed).toContain('The real-time protocol matches the fingerprint recorded for its version');
    expect(repoCheck.printed).toContain('The rules wire matches its newest recorded version');
    expect(repoCheck.exitCode).toBeUndefined();
  });

  it('refuses a --summary that would record nothing, so no one thinks it recorded a revision', async () => {
    const refused = await runContract('--summary', 'Deck API changed');
    expect(refused.printed).toContain('--summary goes with --update or --bump-protocol');
    expect(refused.exitCode).toBe(1);
  });

  it('refuses --record-realtime alongside another option, so a check never records', async () => {
    const refused = await runContract('--record-realtime', '--since', 'HEAD');
    expect(refused.printed).toContain('--record-realtime records the real-time protocol on its own');
    expect(refused.exitCode).toBe(1);
  });

  it('refuses both record flags together, so neither records alone (#2052)', async () => {
    const refused = await runContract('--record-realtime', '--record-rules-wire');
    expect(refused.printed).toContain('cannot be combined with --since, --update, --regenerate-format, --bump-protocol or --record-rules-wire');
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

describe('the real-time protocol version (#1971)', () => {
  it('passes a wire that matches the fingerprint recorded for its version', () => {
    expect(realtimeProblems({ 3: 'r3' }, { 3: 'r3' }, 3, 'r3')).toEqual([]);
  });

  it('passes the first fingerprint recorded where the base had none', () => {
    expect(realtimeProblems({}, { 3: 'r3' }, 3, 'r3')).toEqual([]);
  });

  it('passes a wire change that raises the version and records it', () => {
    expect(realtimeProblems({ 3: 'r3' }, { 3: 'r3', 4: 'r4' }, 4, 'r4')).toEqual([]);
  });

  it('refuses a wire change that keeps the version', () => {
    const [problem] = realtimeProblems({ 3: 'r3' }, { 3: 'r3' }, 3, 'r9');
    expect(problem).toContain('real-time protocol version 3 records it as it was');
    expect(problem).toContain('REALTIME_PROTOCOL_VERSION in src/realtime/protocol.ts');
    expect(problem).toContain('boardsmith contract --record-realtime');
  });

  it('refuses a fingerprint refreshed under the version it was recorded for', () => {
    expect(realtimeProblems({ 3: 'r3' }, { 3: 'r9' }, 3, 'r9').join('\n')).toContain('rewrites the fingerprint of real-time protocol version 3');
  });

  it('refuses a recorded version dropped', () => {
    expect(realtimeProblems({ 3: 'r3' }, { 4: 'r4' }, 4, 'r4').join('\n')).toContain('rewrites the fingerprint of real-time protocol version 3');
  });

  it('refuses a version raised without recording its fingerprint', () => {
    const [problem] = realtimeProblems({ 3: 'r3' }, { 3: 'r3' }, 4, 'r4');
    expect(problem).toContain('Real-time protocol version 4 has no recorded fingerprint');
    expect(problem).toContain('boardsmith contract --record-realtime');
  });

  it('refuses a version below one already recorded, which a published page may still speak (#1971 review F1)', () => {
    expect(realtimeProblems({ 3: 'r3' }, { 2: 'r2', 3: 'r3' }, 2, 'r2').join('\n')).toContain('below version 3');
    expect(realtimeProblems({ 3: 'r3' }, { 3: 'r3', 4: 'r4' }, 3, 'r3').join('\n')).toContain('below version 4');
  });

  it('records the fingerprint of a new version, keeping every earlier one', () => {
    expect(nextRealtime({ 3: 'r3' }, 4, 'r4')).toEqual({ 3: 'r3', 4: 'r4' });
  });

  it('refuses to record over a version that holds another fingerprint, so the version has to be raised', () => {
    expect(() => nextRealtime({ 3: 'r3' }, 3, 'r9')).toThrow('REALTIME_PROTOCOL_VERSION in src/realtime/protocol.ts');
  });

  it('refuses to record a version below one already recorded', () => {
    expect(() => nextRealtime({ 3: 'r3' }, 2, 'r2')).toThrow('below version 3');
  });
});

describe('the rules wire only grows (#2052)', () => {
  const V1 = { 1: { play: 'p', setup: 's' } };

  it('passes a wire whose members match the newest version', () => {
    expect(rulesWireProblems(V1, V1, { play: 'p', setup: 's' })).toEqual([]);
  });

  it('passes a new version that adds a member and keeps the rest', () => {
    expect(rulesWireProblems(V1, { ...V1, 2: { play: 'p', setup: 's', undo: 'u' } }, { play: 'p', setup: 's', undo: 'u' })).toEqual([]);
  });

  it('refuses a member that changed, naming it and the version that recorded it', () => {
    const [problem] = rulesWireProblems(V1, V1, { play: 'p2', setup: 's' });
    expect(problem).toContain('The rules wire member play changed since version 1 recorded it');
    expect(problem).toContain('add a member with a new name');
  });

  it('refuses a member taken away', () => {
    expect(rulesWireProblems(V1, V1, { setup: 's' }).join('\n')).toContain('The rules wire no longer has play, which version 1 has');
  });

  it('refuses a member added without recording a version', () => {
    const [problem] = rulesWireProblems(V1, V1, { play: 'p', setup: 's', undo: 'u' });
    expect(problem).toContain('gained undo since version 1');
    expect(problem).toContain('boardsmith contract --record-rules-wire');
  });

  it('refuses a recorded version rewritten or dropped', () => {
    expect(rulesWireProblems(V1, { 1: { play: 'p', setup: 's', undo: 'u' } }, { play: 'p', setup: 's', undo: 'u' }).join('\n')).toContain('rewrites version 1 of the rules wire');
    expect(rulesWireProblems(V1, {}, {}).join('\n')).toContain('rewrites version 1 of the rules wire');
  });

  it('records an addition as the next version, keeping every earlier one', () => {
    expect(nextRulesWire(V1, { play: 'p', setup: 's', undo: 'u' })).toEqual({ ...V1, 2: { play: 'p', setup: 's', undo: 'u' } });
    expect(nextRulesWire({}, { play: 'p' })).toEqual({ 1: { play: 'p' } });
  });

  it('refuses to record a wire that changed or lost a member, or that adds nothing', () => {
    expect(() => nextRulesWire(V1, { play: 'p2', setup: 's' })).toThrow('The rules wire member play changed');
    expect(() => nextRulesWire({ 1: V1[1], 3: V1[1] }, { play: 'p', setup: 's' })).toThrow('Nothing to record');
  });

  it('names a changed member once, from the first version that recorded it', () => {
    expect(rulesWireProblems({}, { ...V1, 2: V1[1] }, { play: 'p2', setup: 's' })).toEqual([expect.stringContaining('member play changed since version 1')]);
  });

  it('refuses a version that drops a member of the one before', () => {
    expect(rulesWireProblems({}, { ...V1, 2: { play: 'p' } }, { play: 'p', setup: 's' }).join('\n')).toContain('version 2 drops or changes a member of version 1');
  });
});
