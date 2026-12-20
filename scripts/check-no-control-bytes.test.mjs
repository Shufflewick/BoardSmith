// One NUL makes git treat a file as binary, with no diff anywhere; write control characters as escapes (#243).

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { trackedFiles } from './tracked-files.test-helper.mjs';

const PROJECT_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const ALLOWED = new Set([0x09, 0x0a, 0x0d]);

const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.ico',
  '.webp',
  '.pdf',
  '.mp3',
  '.wav',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.zip',
  '.gz',
  '.br',
]);

function trackedTextFiles() {
  return trackedFiles([]).filter((path) => !BINARY_EXTENSIONS.has(extname(path).toLowerCase()));
}

function controlByteOffsets(bytes) {
  const offsets = [];
  for (let offset = 0; offset < bytes.length; offset += 1) {
    const byte = bytes[offset];
    if ((byte < 0x20 && !ALLOWED.has(byte)) || byte === 0x7f) offsets.push(offset);
  }
  return offsets;
}

function offendersIn(relative) {
  const bytes = readFileSync(join(PROJECT_ROOT, relative));
  return controlByteOffsets(bytes).map(
    (offset) =>
      `${relative}: byte 0x${bytes[offset].toString(16).padStart(2, '0')} at offset ${offset}`,
  );
}

describe('no literal control bytes in tracked text files (#243)', () => {
  // Reads every tracked file, which under full-suite load on Windows passes Vitest's default. A hang guard, not a budget.
  it('finds none, so every tracked text file still diffs as text', { timeout: 30_000 }, () => {
    const offenders = trackedTextFiles().flatMap(offendersIn);

    expect(
      offenders,
      "Write the character as an escape (for example '\\u0000') instead of putting the byte in the file. One control byte makes git treat the file as binary, which removes its diff from every review surface.",
    ).toEqual([]);
  });

  it('bites on the byte this gate exists for, so the scan is not vacuous', () => {
    const withNul = Buffer.from('const separator = "\u0000";\n', 'utf-8');
    const withEscape = Buffer.from(String.raw`const separator = "\u0000";` + '\n', 'utf-8');

    expect(controlByteOffsets(withNul)).toEqual([19]);
    expect(controlByteOffsets(withEscape)).toEqual([]);
  });
});
