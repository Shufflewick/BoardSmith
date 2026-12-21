import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  parsePageMessage,
  parseHostBridgeMessage,
  parsePageBridgeMessage,
  parseRelayMessage,
  REALTIME_BRIDGE_SOURCE,
  REALTIME_PROTOCOL_VERSION,
  snapshotStateProblem,
  stateChecksum,
  type InputValue,
  type PageBridgeMessage,
  type PageMessage,
  type HostBridgeMessage,
  type RelayAddressRequest,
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

const source = REALTIME_BRIDGE_SOURCE;
const addressRequest: RelayAddressRequest = { source, type: 'relay-request', version: REALTIME_PROTOCOL_VERSION, requestId: 'relay-0' };
const gameOvers: PageBridgeMessage[] = [
  { source, type: 'game-over', version: REALTIME_PROTOCOL_VERSION, winners: [2] },
  { source, type: 'game-over', version: REALTIME_PROTOCOL_VERSION, winners: [1, 3] },
  { source, type: 'game-over', version: REALTIME_PROTOCOL_VERSION, winners: [] },
  { source, type: 'game-over', version: REALTIME_PROTOCOL_VERSION, draw: true },
];
const hostBarMessages: PageBridgeMessage[] = [
  { source, type: 'realtime_ready', version: REALTIME_PROTOCOL_VERSION },
  { source, type: 'realtime_ready', version: REALTIME_PROTOCOL_VERSION, hostBar: true },
  { source, type: 'host_action', version: REALTIME_PROTOCOL_VERSION, action: 'leave' },
];
const hostLooks: HostBridgeMessage[] = [
  { source, type: 'safe_area', top: 47, right: 0, bottom: 34.5, left: 0 },
  { source, type: 'realtime_theme', theme: { '--bsg-accent': '#00d9ff' }, scheme: 'dark' },
  { source, type: 'realtime_theme' },
  { source, type: 'host_chrome', items: [] },
  { source, type: 'host_chrome', items: ['home', 'chat', 'leave'], unread: { chat: 3 }, connection: 'lost', notice: 'Waiting for Ada' },
];
const addressAnswers: HostBridgeMessage[] = [
  { source, type: 'relay-address', requestId: 'relay-0', url: 'wss://relay.example/t-1?code=abc' },
  { source, type: 'relay-address', requestId: 'relay-1', url: 'ws://localhost:8787/relay' },
  { source, type: 'relay-address', requestId: 'relay-3', url: 'wss://relay.example/t-1', names: ['Ada', null, 'Grace'] },
  { source, type: 'relay-refused', requestId: 'relay-2', reason: 'You are no longer seated at this table.' },
];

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

describe('the host bridge messages', () => {
  it('reads back a page\'s request for the relay address and its game over, as its host receives them, and every answer, as the page receives it', () => {
    expect([addressRequest, ...gameOvers].map(parsePageBridgeMessage)).toEqual([addressRequest, ...gameOvers]);
    expect(addressAnswers.map(parseHostBridgeMessage)).toEqual(addressAnswers);
  });

  it('reads back a page\'s ready and bar actions, and the host\'s safe area, look and bar (#2083)', () => {
    expect(hostBarMessages.map(parsePageBridgeMessage)).toEqual(hostBarMessages);
    expect(hostLooks.map(parseHostBridgeMessage)).toEqual(hostLooks);
  });

  it('refuses a bar action, safe area, look or bar it cannot read, naming what it takes (#2083)', () => {
    const refusedByHost = [
      { ...hostBarMessages[1], hostBar: false },
      { ...hostBarMessages[2], action: 'https://evil.example' },
      { ...hostBarMessages[2], action: undefined },
    ];
    for (const message of refusedByHost) expect(() => parsePageBridgeMessage(message), json(message)).toThrow(/^A real-time page's host takes \{ "source"/);
    expect(() => parsePageBridgeMessage({ ...hostBarMessages[0], version: REALTIME_PROTOCOL_VERSION - 1 })).toThrow('got a "realtime_ready" message for version');
    const refusedByPage = [
      { ...hostLooks[0], top: -1 },
      { ...hostLooks[0], left: undefined },
      { ...hostLooks[0], right: Number.POSITIVE_INFINITY },
      { ...hostLooks[1], scheme: 'sepia' },
      { ...hostLooks[1], theme: { accent: 'red' } },
      { source, type: 'host_chrome' },
      { ...hostLooks[4], items: ['navigate'] },
      { ...hostLooks[4], connection: 'offline' },
    ];
    for (const message of refusedByPage) expect(() => parseHostBridgeMessage(message), json(message)).toThrow(/^A real-time page takes \{ "source"/);
  });

  it('passes over a message that is not part of the bridge, since a window hears messages from many senders', () => {
    for (const other of [null, 'relay-request', [source], { source: 'shufflewick-game', type: 'server_request' }, { type: 'relay-address' }]) {
      expect(parsePageBridgeMessage(other), json(other)).toBeNull();
      expect(parseHostBridgeMessage(other), json(other)).toBeNull();
    }
  });

  it('refuses a bridge message of the wrong kind or shape, naming what it takes', () => {
    expect(() => parsePageBridgeMessage(addressAnswers[0])).toThrow(
      `A real-time page's host takes "relay-request", "game-over", "realtime_ready" and "host_action" messages, got ${json(addressAnswers[0])}.`,
    );
    expect(() => parseHostBridgeMessage(addressRequest)).toThrow(
      `A real-time page takes "relay-address", "relay-refused", "safe_area", "realtime_theme" and "host_chrome" messages, got ${json(addressRequest)}.`,
    );
    const refusedByPage = [
      { ...addressAnswers[0], url: 'https://relay.example/t-1' },
      { ...addressAnswers[0], url: 'wss://relay.example/t-1#seat' },
      { ...addressAnswers[0], url: '/relay' },
      { ...addressAnswers[0], requestId: '' },
      { source, type: 'relay-refused', requestId: 'relay-2' },
      ...[[], [''], ['  '], [1], 'Ada', null].map((names) => ({ ...addressAnswers[0], names })),
    ];
    for (const message of refusedByPage) expect(() => parseHostBridgeMessage(message), json(message)).toThrow(/^A real-time page takes \{ "source"/);
    const refusedEnds = [
      ...[[0], [1.5], ['1'], [2, 2], 2, null].map((winners) => ({ ...gameOvers[0], winners })),
      { ...gameOvers[0], draw: true },
      { ...gameOvers[0], winners: [], draw: true },
      ...[false, 'true', null].map((draw) => ({ ...gameOvers[3], draw })),
    ];
    for (const message of refusedEnds) {
      expect(() => parsePageBridgeMessage(message), json(message)).toThrow(
        `A real-time page's host takes { "source": "${source}", "type": "game-over", "version": ${REALTIME_PROTOCOL_VERSION}, ` +
          `"winners": [<seat number>, ...] with no seat twice } or { ..., "draw": true } with no winners, got ${json(message)}.`,
      );
    }
    expect(() => parsePageBridgeMessage({ ...addressRequest, requestId: 7 })).toThrow(
      `A real-time page's host takes { "source": "${source}", "type": "relay-request", "version": ${REALTIME_PROTOCOL_VERSION}, "requestId": <text> }, got `,
    );
  });

  it('reads a message that cannot be written as JSON, since postMessage carries any value a structured clone can', () => {
    const extra = { ...addressAnswers[0], sentAt: 1n };
    expect(parseHostBridgeMessage(extra)).toEqual(extra);
    const looped: Record<string, unknown> = { source, type: 'relay-address', requestId: 'relay-0' };
    looped.self = looped;
    expect(() => parseHostBridgeMessage(looped)).toThrow(/^A real-time page takes \{ "source".*, got a message that cannot be shown as JSON\.$/);
  });

  it('refuses a request from a page of another protocol version, saying what to do', () => {
    expect(() => parsePageBridgeMessage({ ...addressRequest, version: REALTIME_PROTOCOL_VERSION - 1 })).toThrow(
      `A real-time page's host takes real-time protocol version ${REALTIME_PROTOCOL_VERSION}, got a "relay-request" message for version ${REALTIME_PROTOCOL_VERSION - 1}. ` +
        'The game page and its host come from different BoardSmith versions: reload the page, and if this stays, publish the game again.',
    );
  });
});

describe('boardsmith/realtime/protocol', () => {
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
    for (const { type } of [...pageMessages, ...relayMessages, addressRequest, ...gameOvers, ...addressAnswers, ...hostBarMessages, ...hostLooks]) expect(guide).toContain(`- \`${type}\`:`);
  });
});
