import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes; nothing loads (#1504).
import.meta.glob(['/src/**/*.{ts,vue}', '!**/*.test.ts']);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, '..');
const OWNER = path.join(SRC, 'types', 'protocol.ts');

const PICK_SHAPE = [
  'PickMetadata',
  'ActionMetadata',
  'PickChoicesResponse',
  'ChoiceWithRefs',
  'ValidElement',
  'PickCandidate',
  'PickFilter',
  'ElementRef',
  'RefWithRole',
] as const;

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(full);
    return /\.(ts|vue)$/.test(entry.name) ? [full] : [];
  });
}

// `interface X extends Wire {}` extends the one declaration rather than copying it, so it is not matched.
function declaresOwnBody(source: string, name: string): boolean {
  return new RegExp(`(?:^|\\n)\\s*(?:export\\s+)?interface\\s+${name}(?:<[^>]*>)?\\s*\\{`).test(source);
}

function declares(source: string, name: string): boolean {
  return new RegExp(`(?:^|\\n)\\s*(?:export\\s+)?interface\\s+${name}(?:<[^>]*>)?\\s*(?:extends\\s[^{]*)?\\{`).test(source);
}

describe('the protocol shapes have one declaration each', () => {
  const others = sourceFiles(SRC)
    .filter((file) => file !== OWNER && !file.endsWith('.test.ts'))
    .map((file) => ({ file, source: fs.readFileSync(file, 'utf-8') }));
  const owner = fs.readFileSync(OWNER, 'utf-8');

  it.each(PICK_SHAPE)('%s is declared only in types/protocol.ts', (name) => {
    const offenders = others.filter(({ source }) => declaresOwnBody(source, name));
    expect(offenders.map(({ file }) => path.relative(SRC, file))).toEqual([]);
  });

  it.each(PICK_SHAPE)('%s really is declared in types/protocol.ts', (name) => {
    expect(declares(owner, name)).toBe(true);
  });
});
