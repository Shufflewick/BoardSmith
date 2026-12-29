import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  parsePageMessage,
  parseRelayMessage,
  REALTIME_PROTOCOL_VERSION,
  snapshotStateProblem,
  stateChecksum,
  type InputValue,
  type PageMessage,
  type RelayMessage,
  type StepRecord,
} from './protocol.js';
import guide from '../../docs/realtime-games.md?raw';

// Built once, at the top of the file, where no test timeout applies: a Workers runtime has crypto but no DOM and no Node, and a Nuxt app compiles this source under its strict flags (#1918).
const PROTOCOL = join(dirname(fileURLToPath(import.meta.url)), 'protocol.ts');
const WORKER_GLOBALS = join(dirname(PROTOCOL), 'worker-globals.d.ts');
const workerOptions: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ['lib.es2022.d.ts'],
  types: [],
  strict: true,
  noUncheckedIndexedAccess: true,
  noImplicitOverride: true,
  verbatimModuleSyntax: true,
  skipLibCheck: true,
  noEmit: true,
};
const workerHost = ts.createCompilerHost(workerOptions);
const readFile = workerHost.readFile;
// TypeScript names a Windows file with /, so the name is resolved before it is compared.
const isWorkerGlobals = (file: string) => resolve(file) === WORKER_GLOBALS;
workerHost.readFile = (file) => (isWorkerGlobals(file) ? 'declare const crypto: { getRandomValues<T extends Uint8Array>(array: T): T };' : readFile(file));
const fileExists = workerHost.fileExists;
workerHost.fileExists = (file) => isWorkerGlobals(file) || fileExists(file);
const workerProblems = ts
  .getPreEmitDiagnostics(ts.createProgram([PROTOCOL, WORKER_GLOBALS], workerOptions, workerHost))
  .map((problem) => `${problem.file?.fileName ?? ''}: ${ts.flattenDiagnosticMessageText(problem.messageText, ' ')}`);

const match = { id: 'm-1', seed: 's', seats: 2 };
const status = { paused: false, stepsPerSecond: 20 };
const step = { inputs: { 1: { move: 'down' } }, reveal: 7 };

const pageMessages: PageMessage<InputValue>[] = [
  { type: 'hello', version: REALTIME_PROTOCOL_VERSION, match: null, seat: null, held: null },
  { type: 'hello', version: REALTIME_PROTOCOL_VERSION, match, seat: 2, held: { step: 40, checksum: 123 } },
  { type: 'hello', version: REALTIME_PROTOCOL_VERSION, match: { ...match, scenario: 'Lava' }, seat: 1, held: null },
  { type: 'input', step: 3, input: { move: 'left' } },
  { type: 'checksums', snapshot: 1, from: 0, checksums: [0, 2 ** 32 - 1] },
  { type: 'state', step: 4, state: { x: 1 } },
  { type: 'control', command: 'pause' },
  { type: 'control', command: 'resume' },
  { type: 'control', command: 'speed', stepsPerSecond: 60 },
];

const relayMessages: RelayMessage<InputValue>[] = [
  { type: 'snapshot', version: REALTIME_PROTOCOL_VERSION, match, seat: 1, base: { from: 'setup' }, steps: [step], status },
  { type: 'snapshot', version: REALTIME_PROTOCOL_VERSION, match: { ...match, scenario: 'Lava' }, seat: 1, base: { from: 'setup' }, steps: [], status },
  { type: 'snapshot', version: REALTIME_PROTOCOL_VERSION, match, seat: null, base: { from: 'state', step: 9, checksum: 5, state: { x: 1 } }, steps: [], status },
  { type: 'snapshot', version: REALTIME_PROTOCOL_VERSION, match, seat: 2, base: { from: 'held', step: 9, checksum: 5 }, steps: [step, step], status: { paused: true, stepsPerSecond: 1 } },
  { type: 'step', index: 0, step },
  { type: 'step', index: 1, step: { inputs: { 1: 'up' }, bots: [2], reveal: 8 } },
  { type: 'capture', step: 1, base: { from: 'setup' }, steps: [step, step] },
  { type: 'capture', step: 10, base: { from: 'state', step: 9, checksum: 5, state: { x: 1 } }, steps: [step] },
  { type: 'capture', step: 9, base: { from: 'held', step: 9, checksum: 5 }, steps: [] },
  { type: 'status', status },
  { type: 'refused', reason: 'This match is full.' },
];

const json = (value: unknown) => JSON.stringify(value);

describe('the real-time message format', () => {
  it('reads back every message a page sends, as a relay receives it', () => {
    expect(pageMessages.map((message) => parsePageMessage(json(message)))).toEqual(pageMessages);
  });

  it('reads back every message a relay sends, as a page receives it', () => {
    expect(relayMessages.map((message) => parseRelayMessage(json(message)))).toEqual(relayMessages);
  });

  it('refuses what is not JSON, and names the messages it takes when the type is unknown', () => {
    expect(() => parsePageMessage('{')).toThrow('The relay takes JSON messages, got "{".');
    expect(() => parsePageMessage(json({ type: 'nap' }))).toThrow(
      'The relay takes "hello", "input", "checksums", "state" and "control" messages, got {"type":"nap"}.',
    );
    expect(() => parseRelayMessage(json(['step']))).toThrow(
      'A real-time page takes "snapshot", "step", "capture", "status" and "refused" messages, got ["step"].',
    );
  });

  it('refuses a message from another protocol version for its version, before reading the rest of it', () => {
    expect(() => parsePageMessage(json({ type: 'hello', version: REALTIME_PROTOCOL_VERSION + 1, whatever: true }))).toThrow(
      `The relay takes real-time protocol version ${REALTIME_PROTOCOL_VERSION}, got a "hello" message for version ${REALTIME_PROTOCOL_VERSION + 1}. ` +
        'The game page and its relay come from different BoardSmith versions: reload the page, and if this stays, publish the game again.',
    );
    expect(() => parseRelayMessage(json({ ...relayMessages[0], version: undefined }))).toThrow('got a "snapshot" message for version undefined.');
  });

  it('checks the counters: whole steps, checksums and relay numbers in range, seats within the match', () => {
    const refusedByPage = [
      { type: 'step', index: -1, step },
      { type: 'step', index: 0, step: { inputs: { 0: {} }, reveal: 1 } },
      { type: 'step', index: 0, step: { inputs: {}, reveal: 2 ** 32 } },
      { type: 'step', index: 0, step: { inputs: {}, bots: [], reveal: 1 } },
      { type: 'step', index: 0, step: { inputs: {}, bots: [2, 1], reveal: 1 } },
      { type: 'step', index: 0, step: { inputs: {}, bots: [1, 1], reveal: 1 } },
      { type: 'step', index: 0, step: { inputs: {}, bots: [0], reveal: 1 } },
      { type: 'step', index: 0, step: { inputs: {}, bots: [1.5], reveal: 1 } },
      { type: 'step', index: 0, step: { inputs: {}, bots: 1, reveal: 1 } },
      { type: 'step', index: 0, step: { inputs: { 1: 'up' }, bots: [1], reveal: 1 } },
      { ...relayMessages[0], steps: [{ inputs: {}, bots: [3], reveal: 1 }] },
      { ...relayMessages[0], seat: 3 },
      { ...relayMessages[0], match: { ...match, scenario: '' } },
      { ...relayMessages[0], match: { ...match, scenario: null } },
      { ...relayMessages[1], base: { from: 'state', step: 9, checksum: 5 } },
      { ...relayMessages[2], base: { from: 'held', step: 1.5, checksum: 5 } },
      { type: 'status', status: { paused: false, stepsPerSecond: 61 } },
      { type: 'capture', step: 12 },
      { type: 'capture', step: 2, base: { from: 'setup' }, steps: [step, step] },
      { type: 'capture', step: 10, base: { from: 'held', step: 9, checksum: 5 }, steps: [] },
      { type: 'refused' },
    ];
    for (const message of refusedByPage) expect(() => parseRelayMessage(json(message)), json(message)).toThrow(/^A real-time page takes \{ "type"/);
    const refusedByRelay = [
      { type: 'hello', version: REALTIME_PROTOCOL_VERSION, match: null, seat: 1, held: null },
      { type: 'hello', version: REALTIME_PROTOCOL_VERSION, match: { ...match, seats: 0 }, seat: null, held: null },
      { type: 'hello', version: REALTIME_PROTOCOL_VERSION, match: { ...match, scenario: 5 }, seat: null, held: null },
      { type: 'hello', version: REALTIME_PROTOCOL_VERSION, match, seat: null, held: { step: 1, checksum: 2 ** 32 } },
      { type: 'input', step: 0 },
      { type: 'checksums', snapshot: 1, from: 0, checksums: [1.5] },
      { type: 'checksums', snapshot: 0, from: 0, checksums: [] },
      { type: 'state', step: 0 },
      { type: 'control', command: 'speed', stepsPerSecond: 0 },
      { type: 'control', command: 'rewind' },
    ];
    for (const message of refusedByRelay) expect(() => parsePageMessage(json(message)), json(message)).toThrow(/^The relay takes \{ "type"/);
    expect(() => parsePageMessage(json({ type: 'checksums', snapshot: 1, from: 2, checksums: [-1] }))).toThrow(
      'The relay takes { "type": "checksums", "snapshot": <whole number of at least 1>, "from": <whole number of at least 0>, "checksums": [<whole number from 0 to 4294967295>, ...] }, got {"type":"checksums","snapshot":1,"from":2,"checksums":[-1]}.',
    );
  });
});

describe('@boardsmith/engine/realtime/protocol', () => {
  it('compiles for a platform relay on a runtime with no DOM, and under a consumer\'s noUncheckedIndexedAccess, with the checksum and step types it needs (#1918)', () => {
    const step: StepRecord<InputValue> = { inputs: { 1: 'left' }, reveal: 3 };
    expect(Number.isInteger(stateChecksum(step))).toBe(true);
    expect(workerProblems).toEqual([]);
  });
});

describe('snapshotStateProblem', () => {
  it('adopts a state only when its own checksum is the one claimed for it', () => {
    const state = { pawns: [{ x: 1 }] };
    expect(snapshotStateProblem({ step: 3, checksum: stateChecksum(state) }, state)).toBeNull();
    expect(snapshotStateProblem({ step: 3, checksum: 7 }, state)).toBe(`its state after step 3 has checksum ${stateChecksum(state)}, not the 7 it claims`);
    expect(snapshotStateProblem({ step: 3, checksum: 7 }, { x: 0.5 })).toMatch(/^its state after step 3 cannot be checked: .* but state\.x is 0\.5\.$/);
  });
});

describe('docs/realtime-games.md', () => {
  it('describes every message kind of the format, for a platform relay to follow', () => {
    for (const { type } of [...pageMessages, ...relayMessages]) expect(guide).toContain(`- \`${type}\`:`);
  });
});
