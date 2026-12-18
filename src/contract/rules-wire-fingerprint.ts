import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { describeMembers } from './protocol-fingerprint.js';

const WIRE_SOURCE = fileURLToPath(new URL('../next/wire.ts', import.meta.url));

/** Each member of RulesWire (src/next/wire.ts), fingerprinted on its own so a version can be checked member by member. */
export function computeRulesWireMembers(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(describeMembers(WIRE_SOURCE, 'RulesWire'))
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([member, described]) => [member, createHash('sha256').update(described).digest('hex')]),
  );
}
