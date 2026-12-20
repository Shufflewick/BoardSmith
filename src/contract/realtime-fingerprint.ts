import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { describeProtocol } from './protocol-fingerprint.js';
import * as protocol from '../realtime/protocol.js';

export type RealtimeWire = typeof protocol;

// What a real-time page, its relay and its host exchange. The fingerprint is this interface expanded, the module's constants, and the cases below.
interface RealtimeProtocol {
  pageMessage: protocol.PageMessage<protocol.InputValue>;
  relayMessage: protocol.RelayMessage<protocol.InputValue>;
  pageBridgeMessage: protocol.PageBridgeMessage;
  hostBridgeMessage: protocol.HostBridgeMessage;
  parsePageMessage: typeof protocol.parsePageMessage;
  parseRelayMessage: typeof protocol.parseRelayMessage;
  parsePageBridgeMessage: typeof protocol.parsePageBridgeMessage;
  parseHostBridgeMessage: typeof protocol.parseHostBridgeMessage;
  stateChecksum: typeof protocol.stateChecksum;
}

const VERSION = protocol.REALTIME_PROTOCOL_VERSION;
const CHECKSUM_LIMIT = protocol.CHECKSUM_LIMIT;
const REVEAL_LIMIT = 2 ** 32;
const SPEED_LIMIT = protocol.MAX_STEPS_PER_SECOND;
const SOURCE_FIELD = protocol.REALTIME_BRIDGE_SOURCE;

const MATCH = { id: 'm', seed: 's', seats: 2 };
const HELD = { step: 4, checksum: 7 };
const STEP = { inputs: { 1: 'up' }, reveal: 0 };
const STATUS = { paused: false, stepsPerSecond: protocol.STEPS_PER_SECOND };
const HELLO = { type: 'hello', version: VERSION, match: MATCH, seat: 1, held: HELD };
const SNAPSHOT = { type: 'snapshot', version: VERSION, match: MATCH, seat: 1, base: { from: 'setup' }, steps: [STEP], status: STATUS };
const REQUEST = { source: SOURCE_FIELD, type: 'relay-request', version: VERSION, requestId: 'r' };
const GAME_OVER = { source: SOURCE_FIELD, type: 'game-over', version: VERSION, winners: [2] };
const ADDRESS = { source: SOURCE_FIELD, type: 'relay-address', requestId: 'r', url: 'wss://relay.example/play?match=m' };
const READY = { source: SOURCE_FIELD, type: 'realtime_ready', version: VERSION };
const ACTION = { source: SOURCE_FIELD, type: 'host_action', version: VERSION, action: 'leave' };
const SAFE_AREA = { source: SOURCE_FIELD, type: 'safe_area', top: 47, right: 0, bottom: 34, left: 0 };
const THEME = { source: SOURCE_FIELD, type: 'realtime_theme', theme: { '--bsg-accent': '#00d9ff' }, scheme: 'dark' };
const CHROME = { source: SOURCE_FIELD, type: 'host_chrome', items: ['home', 'help', 'leave'] };

// A type fingerprint cannot see what a parser accepts, so these pin each parser at the edges of what it takes.
const PAGE_CASES: readonly unknown[] = [
  HELLO,
  { ...HELLO, extra: true },
  { ...HELLO, version: VERSION + 1 },
  { ...HELLO, version: undefined },
  { ...HELLO, seat: 2 },
  { ...HELLO, seat: 3 },
  { ...HELLO, seat: 0 },
  { ...HELLO, seat: 1.5 },
  { ...HELLO, seat: null },
  { ...HELLO, held: null },
  { ...HELLO, held: { step: -1, checksum: 0 } },
  { ...HELLO, held: { step: 0, checksum: CHECKSUM_LIMIT - 1 } },
  { ...HELLO, held: { step: 0, checksum: CHECKSUM_LIMIT } },
  { ...HELLO, match: { ...MATCH, id: '' } },
  { ...HELLO, match: { ...MATCH, seats: 0 } },
  { ...HELLO, match: { ...MATCH, seats: 1.5 } },
  { ...HELLO, match: { ...MATCH, id: 5 } },
  { ...HELLO, match: { ...MATCH, seed: 5 } },
  { ...HELLO, match: { id: 'm', seats: 2 } },
  { ...HELLO, match: { ...MATCH, scenario: 'Lava' } },
  { ...HELLO, match: { ...MATCH, scenario: '' } },
  { ...HELLO, match: { ...MATCH, scenario: 5 } },
  { ...HELLO, match: { ...MATCH, scenario: null } },
  { ...HELLO, match: null, seat: null, held: null },
  { ...HELLO, match: null, seat: 1, held: null },
  { ...HELLO, match: null, seat: null },
  { type: 'input', step: 0, input: 'left' },
  { type: 'input', step: 0, input: null },
  { type: 'input', step: -1, input: 'left' },
  { type: 'input', step: 0.5, input: 'left' },
  { type: 'input', step: 0 },
  { type: 'checksums', snapshot: 1, from: 0, checksums: [0, CHECKSUM_LIMIT - 1] },
  { type: 'checksums', snapshot: 1, from: 0, checksums: [] },
  { type: 'checksums', snapshot: 0, from: 0, checksums: [0] },
  { type: 'checksums', snapshot: 1, from: 0, checksums: [CHECKSUM_LIMIT] },
  { type: 'checksums', snapshot: 1, from: 0, checksums: 0 },
  { type: 'checksums', snapshot: 1, from: -1, checksums: [0] },
  { type: 'checksums', snapshot: 1, from: 0.5, checksums: [0] },
  { type: 'checksums', snapshot: 1.5, from: 0, checksums: [0] },
  { type: 'checksums', snapshot: 1, from: 0, checksums: [-1] },
  { type: 'state', step: 0, state: {} },
  { type: 'state', step: 0, state: null },
  { type: 'state', step: 0 },
  { type: 'control', command: 'pause' },
  { type: 'control', command: 'resume' },
  { type: 'control', command: 'stop' },
  { type: 'control', command: 'speed', stepsPerSecond: 1 },
  { type: 'control', command: 'speed', stepsPerSecond: SPEED_LIMIT },
  { type: 'control', command: 'speed', stepsPerSecond: SPEED_LIMIT + 1 },
  { type: 'control', command: 'speed', stepsPerSecond: 0 },
  { type: 'control', command: 'speed', stepsPerSecond: String(SPEED_LIMIT) },
  { type: 'snapshot' },
  null,
  [],
  'not json',
];

const RELAY_CASES: readonly unknown[] = [
  SNAPSHOT,
  { ...SNAPSHOT, extra: true },
  { ...SNAPSHOT, version: VERSION - 1 },
  { ...SNAPSHOT, seat: null },
  { ...SNAPSHOT, seat: 3 },
  { ...SNAPSHOT, seat: 0 },
  { ...SNAPSHOT, match: null },
  { ...SNAPSHOT, match: { ...MATCH, seed: 5 } },
  { ...SNAPSHOT, match: { ...MATCH, scenario: 'Lava' } },
  { ...SNAPSHOT, match: { ...MATCH, scenario: '' } },
  { ...SNAPSHOT, steps: STEP },
  { ...SNAPSHOT, steps: [] },
  { ...SNAPSHOT, base: { from: 'held', ...HELD } },
  { ...SNAPSHOT, base: { from: 'held', step: 4 } },
  { ...SNAPSHOT, base: { from: 'state', ...HELD, state: { score: 1 } } },
  { ...SNAPSHOT, base: { from: 'state', ...HELD, state: null } },
  { ...SNAPSHOT, base: { from: 'state', ...HELD } },
  { ...SNAPSHOT, base: { from: 'start' } },
  { ...SNAPSHOT, steps: [{ inputs: {}, reveal: REVEAL_LIMIT - 1 }] },
  { ...SNAPSHOT, steps: [{ inputs: {}, reveal: REVEAL_LIMIT }] },
  { ...SNAPSHOT, steps: [{ inputs: { 0: 'up' }, reveal: 0 }] },
  { ...SNAPSHOT, steps: [{ inputs: { '01': 'up' }, reveal: 0 }] },
  { ...SNAPSHOT, steps: [{ inputs: { 3: 'up' }, reveal: 0 }] },
  { ...SNAPSHOT, steps: [{ inputs: ['up'], reveal: 0 }] },
  { ...SNAPSHOT, steps: [{ inputs: { 1: 'up' }, bots: [2], reveal: 0 }] },
  { ...SNAPSHOT, steps: [{ inputs: {}, bots: [1, 2], reveal: 0 }] },
  { ...SNAPSHOT, steps: [{ inputs: {}, bots: [3], reveal: 0 }] },
  { ...SNAPSHOT, steps: [{ inputs: {}, bots: [], reveal: 0 }] },
  { ...SNAPSHOT, steps: [{ inputs: {}, bots: [2, 1], reveal: 0 }] },
  { ...SNAPSHOT, steps: [{ inputs: {}, bots: [1, 1], reveal: 0 }] },
  { ...SNAPSHOT, steps: [{ inputs: {}, bots: [0], reveal: 0 }] },
  { ...SNAPSHOT, steps: [{ inputs: {}, bots: [1.5], reveal: 0 }] },
  { ...SNAPSHOT, steps: [{ inputs: {}, bots: 1, reveal: 0 }] },
  { ...SNAPSHOT, steps: [{ inputs: { 1: 'up' }, bots: [1], reveal: 0 }] },
  { type: 'step', index: 0, step: { inputs: {}, bots: [5], reveal: 0 } },
  { ...SNAPSHOT, status: { paused: true, stepsPerSecond: SPEED_LIMIT } },
  { ...SNAPSHOT, status: { paused: 'no', stepsPerSecond: 1 } },
  { ...SNAPSHOT, status: { paused: false, stepsPerSecond: SPEED_LIMIT + 1 } },
  { type: 'step', index: 0, step: STEP },
  { type: 'step', index: -1, step: STEP },
  { type: 'step', index: 0, step: { inputs: {} } },
  { type: 'capture', step: 0, base: { from: 'setup' }, steps: [STEP] },
  { type: 'capture', step: 1, base: { from: 'setup' }, steps: [STEP] },
  { type: 'capture', step: HELD.step + 2, base: { from: 'held', ...HELD }, steps: [STEP, STEP] },
  { type: 'capture', step: HELD.step + 1, base: { from: 'held', ...HELD }, steps: [STEP, STEP] },
  { type: 'capture', step: HELD.step + 1, base: { from: 'state', ...HELD, state: [] }, steps: [STEP] },
  { type: 'capture', step: HELD.step + 1, base: { from: 'state', ...HELD }, steps: [STEP] },
  { type: 'capture', step: HELD.step, base: { from: 'held', ...HELD }, steps: [] },
  { type: 'status', status: STATUS },
  { type: 'status' },
  { type: 'status', status: { paused: false, stepsPerSecond: 0 } },
  { type: 'status', status: { paused: false } },
  { type: 'refused', reason: 'full' },
  { type: 'refused', reason: 7 },
  { type: 'refused', reason: '' },
  { type: 'refused' },
  { type: 'hello' },
  'not json',
];

const REQUEST_CASES: readonly unknown[] = [
  REQUEST,
  { ...REQUEST, extra: true },
  { ...REQUEST, version: VERSION + 1 },
  { ...REQUEST, requestId: '' },
  { ...REQUEST, source: 'another-sender' },
  GAME_OVER,
  { ...GAME_OVER, winners: [] },
  { ...GAME_OVER, winners: [1, 3] },
  { ...GAME_OVER, winners: [2, 2] },
  { ...GAME_OVER, winners: [0] },
  { ...GAME_OVER, winners: [1.5] },
  { ...GAME_OVER, winners: ['1'] },
  { ...GAME_OVER, winners: 1 },
  { ...GAME_OVER, winners: undefined },
  { ...GAME_OVER, winners: undefined, draw: true },
  { ...GAME_OVER, draw: true },
  { ...GAME_OVER, winners: [], draw: true },
  { ...GAME_OVER, winners: undefined, draw: false },
  { ...GAME_OVER, version: VERSION - 1 },
  { ...ADDRESS },
  READY,
  { ...READY, hostBar: true },
  { ...READY, hostBar: false },
  { ...READY, version: VERSION - 1 },
  ACTION,
  ...['home', 'help', 'chat', 'messages', 'report_bug', 'copy_lesson_link', 'reload_update'].map((action) => ({ ...ACTION, action })),
  { ...ACTION, action: 'https://evil.example' },
  { ...ACTION, action: undefined },
  { ...ACTION, version: VERSION - 1 },
  CHROME,
  { type: 'relay-request', version: VERSION, requestId: 'r' },
  'relay-request',
  null,
];

const ANSWER_CASES: readonly unknown[] = [
  ADDRESS,
  { ...ADDRESS, extra: true },
  { ...ADDRESS, url: 'ws://localhost:8787/__boardsmith/realtime' },
  { ...ADDRESS, url: 'wss://relay.example/play#match' },
  { ...ADDRESS, url: 'https://relay.example/play' },
  { ...ADDRESS, url: 'wss://' },
  { ...ADDRESS, url: 'wss://relay example/play' },
  { ...ADDRESS, requestId: '' },
  { ...ADDRESS, names: ['Ada', null] },
  { ...ADDRESS, names: [null] },
  { ...ADDRESS, names: [] },
  { ...ADDRESS, names: [''] },
  { ...ADDRESS, names: [' '] },
  { ...ADDRESS, names: [2] },
  { ...ADDRESS, names: 'Ada' },
  { ...ADDRESS, names: null },
  { source: SOURCE_FIELD, type: 'relay-refused', requestId: 'r', reason: 'signed out' },
  { source: SOURCE_FIELD, type: 'relay-refused', requestId: 'r' },
  { ...ADDRESS, source: 'another-sender' },
  SAFE_AREA,
  { ...SAFE_AREA, top: 12.5 },
  { ...SAFE_AREA, top: -1 },
  { ...SAFE_AREA, left: undefined },
  { ...SAFE_AREA, top: '47' },
  THEME,
  { source: SOURCE_FIELD, type: 'realtime_theme' },
  { ...THEME, scheme: 'auto' },
  { ...THEME, scheme: 'sepia' },
  { ...THEME, theme: { accent: 'red' } },
  { ...THEME, theme: { '--bsg-accent': 1 } },
  CHROME,
  { ...CHROME, items: [] },
  { ...CHROME, items: ['home', 'home'] },
  { ...CHROME, items: ['navigate'] },
  { ...CHROME, items: undefined },
  { ...CHROME, unread: { chat: 2, messages: 0 } },
  { ...CHROME, unread: { chat: -1 } },
  { ...CHROME, unread: { squawks: 1 } },
  ...['good', 'slow', 'lost', 'offline'].map((connection) => ({ ...CHROME, connection })),
  { ...CHROME, helpUrl: 'https://example.com/help' },
  { ...CHROME, helpUrl: 'javascript:alert(1)' },
  { ...CHROME, items: ['home'], helpUrl: 'https://example.com/help' },
  { ...CHROME, notice: 'Bots are taking their turns' },
  { ...CHROME, notice: ' ' },
  { ...CHROME, theme: { '--bsg-accent': '#00d9ff' } },
  { ...CHROME, theme: { accent: 'red' } },
  ACTION,
  REQUEST,
  null,
];

const STATES: readonly unknown[] = [null, true, 0, -1, 'a', [], {}, [1, [2]], { b: [1, 2], a: 'x' }, { nested: { deep: [{ k: 1 }] } }];

const asText = (message: unknown) => (typeof message === 'string' ? message : JSON.stringify(message));

// The refusal's wording is for a person to read, so only whether a parser takes, refuses or passes over a message counts.
function outcome(read: () => unknown): string {
  try {
    return read() === null ? 'passed over' : 'taken';
  } catch {
    return 'refused';
  }
}

function cases(messages: readonly unknown[], read: (message: unknown) => unknown): [string, string][] {
  return messages.map((message) => [asText(message), outcome(() => read(message))]);
}

export function realtimeFingerprint(wire: RealtimeWire, types: string): string {
  // Sorted by code unit rather than locale, and not left to the loader, so every machine and test runner lists them alike.
  const constants = Object.entries(wire)
    .filter(([, value]) => typeof value !== 'function')
    .sort(([a], [b]) => (a < b ? -1 : 1));
  const described = {
    types,
    constants,
    page: cases(PAGE_CASES, (message) => wire.parsePageMessage(asText(message))),
    relay: cases(RELAY_CASES, (message) => wire.parseRelayMessage(asText(message))),
    request: cases(REQUEST_CASES, wire.parsePageBridgeMessage),
    answer: cases(ANSWER_CASES, wire.parseHostBridgeMessage),
    checksums: STATES.map((state) => wire.stateChecksum(state)),
  };
  return createHash('sha256').update(JSON.stringify(described)).digest('hex');
}

export function computeRealtimeHash(): string {
  return realtimeFingerprint(protocol, describeProtocol(fileURLToPath(import.meta.url), 'RealtimeProtocol'));
}
