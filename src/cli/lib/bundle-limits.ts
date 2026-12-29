// Each limit must mirror the named ShufflewickPub file exactly, or the CLI rejects bundles the platform accepts or passes ones that fail at play.

export const MAX_UPLOAD_ZIP_BYTES = 200 * 1024 * 1024;

export const MAX_ZIP_ENTRIES = 2000;

const MAX_ENTRY_BYTES = 50 * 1024 * 1024;

const MAX_TOTAL_UNCOMPRESSED_BYTES = 300 * 1024 * 1024;

// Table backend only, and measured on the JSON-encoded form, not the bytes on disk (see encodedRulesBytes).
export const MAX_TABLE_RULES_ENCODED_BYTES = 2 * 1024 * 1024;

const TABLE_RULES_WARN_FRACTION = 0.8;

// games/src/sandbox/state-budget.ts MAX_PERSISTED_STATE_BYTES: a @boardsmith/engine/stepped table's whole state goes to the sandbox on every move.
export const MAX_STATE_BYTES = 8_323_072;

// The executor gets rules.js as a JSON string, so its escaped UTF-8 size counts; on-disk size once passed publish and failed every start.
export function encodedRulesBytes(source: string): number {
  return new TextEncoder().encode(JSON.stringify(source)).length;
}

export function describeZipSizeViolation(zipLength: number): string | null {
  if (zipLength <= MAX_UPLOAD_ZIP_BYTES) return null;
  return (
    `Compressed bundle (${formatMb(zipLength)}) exceeds the ${formatMb(MAX_UPLOAD_ZIP_BYTES)} upload limit enforced by the publish server.\n` +
    'Reduce asset sizes (compress images/audio, prefer webp/ogg) or remove unused files from public/.'
  );
}

// A bundle can compress small enough to pass the zip gate and still trip these on upload, so they are checked before zipping.
export function describeUncompressedViolations(files: Map<string, Uint8Array>): string[] {
  const issues: string[] = [];

  if (files.size > MAX_ZIP_ENTRIES) {
    issues.push(
      `Bundle has ${files.size} files, over the publish server's ${MAX_ZIP_ENTRIES}-file ceiling.\n` +
      'Remove unused files from public/, or combine many small assets into a sprite sheet or atlas.',
    );
  }

  let total = 0;
  for (const [path, bytes] of files) {
    total += bytes.length;
    if (bytes.length > MAX_ENTRY_BYTES) {
      issues.push(
        `${path} (${formatMb(bytes.length)}) is over the publish server's ${formatMb(MAX_ENTRY_BYTES)} per-file ceiling.\n` +
        'Compress or split that file — the ceiling applies to the uncompressed file, not the zip.',
      );
    }
  }

  if (total > MAX_TOTAL_UNCOMPRESSED_BYTES) {
    issues.push(
      `Bundle expands to ${formatMb(total)}, over the publish server's ${formatMb(MAX_TOTAL_UNCOMPRESSED_BYTES)} uncompressed ceiling.\n` +
      'The ceiling applies to the inflated tree, so compressing the zip does not help — remove or shrink assets.',
    );
  }

  return issues;
}

export function describeTableRulesViolation(rawBytes: number, encoded: number): string | null {
  if (encoded <= MAX_TABLE_RULES_ENCODED_BYTES) return null;
  return (
    `rules.js is ${formatKb(encoded)} as the executor measures it, over the ${formatKb(MAX_TABLE_RULES_ENCODED_BYTES)} limit ` +
    `(it is ${formatKb(rawBytes)} on disk). It carries the BoardSmith engine as well as your rules.\n` +
    'A bundle travels to the executor as a JSON string, so every quote, backslash and newline in rules.js costs an extra byte ' +
    'and each control character costs six — string-heavy rules encode larger than they look on disk.\n' +
    'Move bulk data (puzzle libraries, card databases, wordlists) out of rules.js and load it as a bundled asset, or shrink it.'
  );
}

export function describeTableRulesWarning(rawBytes: number, encoded: number): string | null {
  const floor = MAX_TABLE_RULES_ENCODED_BYTES * TABLE_RULES_WARN_FRACTION;
  if (encoded <= floor || encoded > MAX_TABLE_RULES_ENCODED_BYTES) return null;
  const percent = Math.round((encoded / MAX_TABLE_RULES_ENCODED_BYTES) * 100);
  return (
    `rules.js is at ${percent}% of the executor's ${formatKb(MAX_TABLE_RULES_ENCODED_BYTES)} limit ` +
    `(${formatKb(encoded)} encoded, ${formatKb(rawBytes)} on disk). ` +
    'Quotes, backslashes and newlines each cost an extra byte on the wire, so the encoded number is the one that counts.'
  );
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatKb(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB`;
}
