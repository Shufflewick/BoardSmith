import { describe, it, expect } from 'vitest';

import { realtimeFingerprint, type RealtimeWire } from './realtime-fingerprint.js';
import * as wire from '../realtime/protocol.js';

const TYPES = 'the message types';
const recorded = realtimeFingerprint(wire, TYPES);
const fingerprintOf = (changed: Partial<RealtimeWire>) => realtimeFingerprint({ ...wire, ...changed }, TYPES);

const reworded = (parse: (data: string) => unknown) => (data: string) => {
  try {
    return parse(data);
  } catch {
    throw new Error('refused');
  }
};

describe('the real-time wire fingerprint (#1971)', () => {
  it.each([
    ['the message types change', realtimeFingerprint(wire, 'other message types')],
    [
      'the page parser takes a speed above the limit',
      fingerprintOf({
        parsePageMessage: (data) => {
          const message = JSON.parse(data) as { type: string; command?: string };
          return message.type === 'control' && message.command === 'speed' ? (message as never) : wire.parsePageMessage(data);
        },
      }),
    ],
    ['the relay parser refuses a snapshot', fingerprintOf({ parseRelayMessage: (data) => (JSON.parse(data).type === 'snapshot' ? wire.parseRelayMessage('{}') : wire.parseRelayMessage(data)) })],
    ['the host passes over every request', fingerprintOf({ parseRelayAddressRequest: () => null })],
    ['the page takes an answer it refused', fingerprintOf({ parseRelayAddressAnswer: (message) => (message as never) })],
    ['a shared limit changes', fingerprintOf({ INPUT_DELAY_STEPS: 3 } as Partial<RealtimeWire>)],
    ['the checksum changes', fingerprintOf({ stateChecksum: (state) => wire.stateChecksum(state) ^ 1 })],
  ])('moves when %s', (_change, changed) => {
    expect(changed).not.toBe(recorded);
  });

  it('stays when a parser words its refusal differently, since the wording is not the wire', () => {
    expect(fingerprintOf({
      parsePageMessage: reworded(wire.parsePageMessage) as RealtimeWire['parsePageMessage'],
      parseRelayMessage: reworded(wire.parseRelayMessage) as RealtimeWire['parseRelayMessage'],
    })).toBe(recorded);
  });
});
