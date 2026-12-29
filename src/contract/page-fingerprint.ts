import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { describeProtocol } from './describe-protocol.js';
import { HOST_EXAMPLES, PAGE_EXAMPLES } from './page-examples.js';
import { constantsOf, outcome } from './wire-cases.js';
import * as format from '../ui/host/format.js';

export type PageWire = typeof format;

// What a game page and its host exchange. The fingerprint is this interface expanded, the module's constants, and what each reader makes of the examples.
interface PageFormat {
  fromPage: format.FromPage;
  fromHost: format.FromHost;
  readFromPage: typeof format.readFromPage;
  readFromHost: typeof format.readFromHost;
}

// What each value in an example is changed to, one at a time, so a reader that takes or refuses something new changes the fingerprint.
const SUBSTITUTES: readonly unknown[] = [
  undefined, null, true, false, -1, 0, 1, 1.5, Infinity, '', ' ', 'x', '1', 'https://e.example', 'javascript:alert(1)', 'ws://e.example', 'wss://e.example/#a', 'wss://e e.example', [], {}, { color: 'red' }, { 0: 1 },
];

// Every version of `value` that differs in one place: a value swapped, a field added, or a list's first item repeated.
function* changed(value: unknown): Generator<unknown> {
  yield* SUBSTITUTES;
  if (Array.isArray(value)) {
    if (value.length > 0) yield [...value, value[0]];
    for (const [at, item] of value.entries()) for (const other of changed(item)) yield value.map((kept: unknown, index) => (index === at ? other : kept));
  } else if (typeof value === 'object' && value !== null) {
    yield { ...value, extra: true };
    for (const [name, item] of Object.entries(value)) for (const other of changed(item)) yield { ...value, [name]: other };
  }
}

export function pageFingerprint(wire: PageWire, types: string): string {
  const { PAGE_FORMAT_VERSION: version, FIRST_PAGE_FORMAT: first } = wire;
  const cases = (examples: readonly (format.FromPage | format.FromHost)[], read: (data: unknown) => unknown) =>
    [
      ...examples.flatMap((example) => [example, ...changed(example)].map((message) => (typeof message === 'object' && message !== null ? wire.posted(message as format.FromPage) : message))),
      ...[first, version, version + 1].flatMap((sent) => [{ boardsmith: sent, type: 'ready' }, { boardsmith: sent, type: 'init' }, { boardsmith: sent, type: 'no-such-message' }]),
      { boardsmith: first - 1, type: 'ready' },
      { boardsmith: String(version), type: 'ready' },
      { type: 'ready' },
    ].map((data) => outcome(() => read(data), (message) => `taken as ${JSON.stringify(message)}`));
  const described = {
    types,
    constants: constantsOf(wire),
    posted: wire.posted({ type: 'ready' }),
    page: cases(PAGE_EXAMPLES, wire.readFromPage),
    host: cases(HOST_EXAMPLES, wire.readFromHost),
  };
  return createHash('sha256').update(JSON.stringify(described)).digest('hex');
}

export function computePageHash(): string {
  return pageFingerprint(format, describeProtocol(fileURLToPath(import.meta.url), 'PageFormat'));
}
