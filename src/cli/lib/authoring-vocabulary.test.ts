import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { generateScaffoldFiles } from './project-scaffold.js';
import { nextScaffoldFiles } from './next-scaffold.js';
import { realtimeScaffoldFiles } from './realtime-scaffold.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..');
const readSrc = (...parts: string[]) => readFileSync(join(REPO_ROOT, ...parts), 'utf-8');
// Links the files read below by path, so --changed runs this test when one alone changes (#1417).
import.meta.glob([
  './boardsmith.schema.json',
  '../commands/validate.ts',
  '../commands/build.ts',
  '../commands/init.ts',
]);

interface Surface {
  where: string;
  text: string;
}

function scaffoldSurfaces(): Surface[] {
  const files = (backend: 'table' | 'realtime') =>
    generateScaffoldFiles(
      {
        backend,
        name: `gate-${backend}`,
        displayName: 'Gate',
        description: 'A project rendered by the vocabulary gate.',
      },
      `/tmp/gate-${backend}`,
    );
  return [
    ...[...files('table'), ...nextScaffoldFiles('Gate')].map((file) => ({ where: `init: ${file.path}`, text: file.content })),
    ...[...files('realtime'), ...realtimeScaffoldFiles('Gate')].map((file) => ({
      where: `init --realtime: ${file.path}`,
      text: file.content,
    })),
  ];
}

function schemaSurfaces(): Surface[] {
  const schema: unknown = JSON.parse(readSrc('src', 'cli', 'lib', 'boardsmith.schema.json'));
  const found: Surface[] = [];
  const walk = (node: unknown, path: string): void => {
    if (Array.isArray(node)) {
      node.forEach((child, index) => walk(child, `${path}[${index}]`));
      return;
    }
    if (node === null || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key === 'description' && typeof value === 'string') {
        found.push({ where: `boardsmith.schema.json ${path}.description`, text: value });
      } else {
        walk(value, `${path}.${key}`);
      }
    }
  };
  walk(schema, '');
  return found;
}

function stringLiteralsOf(...parts: string[]): Surface {
  const source = readSrc(...parts);
  const literals = [...source.matchAll(/"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'/g)].map(
    (match) => match[1] ?? match[2] ?? '',
  );
  return { where: parts.join('/'), text: literals.join('\n') };
}

function commandSurfaces(): Surface[] {
  return [
    stringLiteralsOf('src', 'cli', 'commands', 'validate.ts'),
    stringLiteralsOf('src', 'cli', 'commands', 'build.ts'),
    stringLiteralsOf('src', 'cli', 'commands', 'init.ts'),
  ];
}

function docSurfaces(): Surface[] {
  const docs = import.meta.glob<string>('/docs/*.md', { eager: true, import: 'default' });
  return Object.entries(docs).map(([path, text]) => ({ where: path.slice(1), text }));
}

const surfaces: Surface[] = [
  ...scaffoldSurfaces(),
  ...schemaSurfaces(),
  ...commandSurfaces(),
  ...docSurfaces(),
];

const NEGATED_JUST_BEFORE = /\b(no|not|never|no longer|used to|gone|deleted|removed|neither)\s*$/i;

// A boundary is a full stop then whitespace: boardsmith.json and ctx. are not sentence ends.
function sentenceAround(text: string, index: number): string {
  const boundary = /[.!?](\s|$)/g;
  let start = 0;
  let end = text.length;
  for (const match of text.matchAll(boundary)) {
    if (match.index < index) start = match.index + match[0].length;
    else {
      end = match.index + 1;
      break;
    }
  }
  return text.slice(start, end);
}

const AUTHORABLE_KEYS: ReadonlySet<string> = new Set(
  Object.keys(
    (JSON.parse(readSrc('src', 'cli', 'lib', 'boardsmith.schema.json')) as {
      properties: Record<string, unknown>;
    }).properties,
  ),
);

const KEY_CLAIM_PATTERNS: readonly { pattern: RegExp; key: number; gap: number }[] = [
  {
    pattern: /`(\w+)`\s*\*{0,2}(?:block|key|field|flag)\b([^.]{0,140}?)(?:`?boardsmith\.json`?|manifest)/gi,
    key: 1,
    gap: 2,
  },
  {
    pattern: /(?:`?boardsmith\.json`?|manifest(?:'s)?)([^.]{0,140}?)`(\w+)`\s*\*{0,2}(?:block|key|field|flag)\b/gi,
    key: 2,
    gap: 1,
  },
];

describe('#184 check 1: no engine string tells an author to write a manifest key the schema does not have', () => {
  it('derives the authorable key set from the schema it thinks it is reading', () => {
    expect(AUTHORABLE_KEYS.has('backend')).toBe(true);
    expect(AUTHORABLE_KEYS.has('world')).toBe(false);
    expect(AUTHORABLE_KEYS.has('bot')).toBe(false);
    expect(AUTHORABLE_KEYS.has('persistence')).toBe(false);
  });

  it.each(surfaces.map((surface) => [surface.where, surface] as const))(
    '%s',
    (_where, surface) => {
      const offences: string[] = [];
      for (const { pattern, key: keyGroup, gap: gapGroup } of KEY_CLAIM_PATTERNS) {
        for (const match of surface.text.matchAll(pattern)) {
          const key = match[keyGroup]!;
          if (AUTHORABLE_KEYS.has(key)) continue;
          if (/gameDefinition/.test(match[gapGroup] ?? '')) continue;
          const keyAt = surface.text.indexOf(`\`${key}\``, match.index);
          const before = surface.text.slice(Math.max(0, keyAt - 40), keyAt).replace(/\s+/g, ' ');
          if (NEGATED_JUST_BEFORE.test(before)) continue;
          const sentence = sentenceAround(surface.text, match.index);
          offences.push(`\`${key}\` is not a boardsmith.json key: "${sentence.trim()}"`);
        }
      }
      expect(
        offences,
        `${surface.where} tells an author to edit a key boardsmith.schema.json does not declare. ` +
          'A boardsmith.json carrying it is refused by `boardsmith validate` with a did-you-mean, ' +
          'so following this sentence produces a project that will not build.',
      ).toEqual([]);
    },
  );
});

const MANIFEST_SCHEMA = JSON.parse(readSrc('src', 'cli', 'lib', 'boardsmith.schema.json')) as {
  required: string[];
  allOf: { then: { required: string[] } }[];
};
const REQUIRED_KEYS: readonly string[] = MANIFEST_SCHEMA.required;
const REALTIME_REQUIRED_KEYS: readonly string[] = [...REQUIRED_KEYS, ...MANIFEST_SCHEMA.allOf.flatMap((rule) => rule.then.required)];

describe('#184 check 2: every boardsmith.json a doc prints is one `boardsmith validate` accepts', () => {
  const samples = docSurfaces().flatMap((doc) =>
    [...doc.text.matchAll(/```json\n([\s\S]*?)```/g)].flatMap((block, index) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(block[1]!);
      } catch {
        return [];
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
      if (!('backend' in parsed)) return [];
      return [[`${doc.where} sample ${index}`, parsed as Record<string, unknown>] as const];
    }),
  );

  it('found the samples it thinks it is checking', () => {
    expect(samples.length).toBeGreaterThan(0);
    expect(REQUIRED_KEYS).toContain('backend');
  });

  it.each(samples)('%s declares every required key and no unknown one', (_where, sample) => {
    const required = sample.backend === 'realtime' ? REALTIME_REQUIRED_KEYS : REQUIRED_KEYS;
    const missing = required.filter((key) => !(key in sample));
    const unknown = Object.keys(sample).filter((key) => !AUTHORABLE_KEYS.has(key));
    expect(
      { missing, unknown },
      'A doc\'s manifest sample is copied verbatim into a new project. A missing required key ' +
        'or a key the schema does not declare is refused by `boardsmith validate`, so the page ' +
        'hands an author a project that will not build.',
    ).toEqual({ missing: [], unknown: [] });
  });
});
