import { describe, expect, it } from 'vitest';

import { pageFingerprint, type PageWire } from './page-fingerprint.js';
import * as wire from '../ui/host/format.js';

const TYPES = 'the message types';
const recorded = pageFingerprint(wire, TYPES);
const fingerprintOf = (changed: Partial<PageWire>) => pageFingerprint({ ...wire, ...changed }, TYPES);
const refusing = (read: PageWire['readFromHost']) => (data: unknown) => {
  try {
    return read(data);
  } catch {
    throw new Error('refused');
  }
};

describe('the page format fingerprint (#2229)', () => {
  it.each([
    ['the message types change', pageFingerprint(wire, 'other message types')],
    ['the version changes', fingerprintOf({ PAGE_FORMAT_VERSION: wire.PAGE_FORMAT_VERSION + 1 as typeof wire.PAGE_FORMAT_VERSION })],
    ['a constant both sides share changes', fingerprintOf({ THEME_TOKEN: /^--[a-z]+$/ })],
    ['a message is posted under another field', fingerprintOf({ posted: ((message: object) => ({ source: 'boardsmith', ...message })) as never })],
    ['the host passes over a message it read', fingerprintOf({ readFromPage: (data) => ((data as { type?: string } | null)?.type === 'solo_failed' ? null : wire.readFromPage(data)) })],
    ['the page takes a deadline it refused', fingerprintOf({ readFromHost: (data) => (JSON.stringify(data)?.includes('"deadlineAt":null') ? (data as never) : wire.readFromHost(data)) })],
    ['a reader keeps a field it dropped', fingerprintOf({ readFromPage: (data) => { const read = wire.readFromPage(data); return read === null ? null : { ...(data as object), ...read }; } })],
  ])('moves when %s', (_change, changed) => {
    expect(changed).not.toBe(recorded);
  });

  it('stays when a reader words its refusal differently, since the wording is not the format', () => {
    expect(fingerprintOf({ readFromHost: refusing(wire.readFromHost) })).toBe(recorded);
  });
});
