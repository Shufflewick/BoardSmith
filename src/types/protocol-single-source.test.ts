/**
 * THE PROTOCOL SHAPES ARE DECLARED EXACTLY ONCE, AND THE BARRELS EXPORT THOSE.
 *
 * `PickMetadata` and the shapes around it used to be declared three times — here
 * in `protocol.ts`, again in `session/types.ts`, and again in
 * `ui/composables/useActionControllerTypes.ts`. Nothing tied the copies
 * together, so a new pick field was three edits with nothing forcing the third:
 * #249's `orderedList` had to be added to all three, and the leftover
 * divergence was reported by `boardsmith audit` as a 79-line clone group
 * against whoever touched a pick field next.
 *
 * A copy is easy to write and invisible once written, so the gate is here rather
 * than in review. A layer that genuinely needs more than the wire shape says so
 * by EXTENDING it (`interface ValidElement extends WireValidElement`, which is
 * how the UI adds its enriched `element`) or by binding its type parameter
 * (`type PickMetadata = WirePickMetadata<ValidElement>`). Both keep one
 * declaration of every field; a bare `interface PickMetadata { ... }` somewhere
 * else does not, and that is what this refuses.
 *
 * That every entry point exporting `ElementRef` reaches this one declaration
 * (#263) is checked by src/contract/public-type-names.test.ts.
 *
 * `RefWithRole` was the last copy (#376): the engine declared its own over a
 * `BoardElementRef` that was `ElementRef` under another name. The engine now
 * imports both from here, so it is in the list below like the rest.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes; nothing loads (#1504).
import.meta.glob(['/src/**/*.{ts,vue}', '!**/*.test.ts']);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, '..');
const OWNER = path.join(SRC, 'types', 'protocol.ts');

/** The shapes that make up a pick, all owned by `types/protocol.ts`. */
const PICK_SHAPE = [
  'PickMetadata',
  'ActionMetadata',
  'PickChoicesResponse',
  'ChoiceWithRefs',
  'ValidElement',
  'PickCandidate',
  'PickFilter',
  // The element a choice points at. It was declared three more times (#263) —
  // in the UI's useBoardInteraction and in the engine's tutorial types, both of
  // which re-export the protocol's now.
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

/**
 * A fresh declaration of `name`'s own body — `interface name {` with no
 * `extends`. An `interface X extends Wire {}` is an extension of the one
 * declaration, not a second one, so it is deliberately not matched.
 */
function declaresOwnBody(source: string, name: string): boolean {
  return new RegExp(`(?:^|\\n)\\s*(?:export\\s+)?interface\\s+${name}(?:<[^>]*>)?\\s*\\{`).test(source);
}

/** The owner may build a shape from another of its own, so `extends` counts there. */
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
