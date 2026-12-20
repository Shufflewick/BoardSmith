import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { generateScaffoldFiles, tableUiFiles } from './project-scaffold.js';
import {
  generateWorldA11yTestTs,
  generateWorldBoardVue,
  generateWorldElementsTs,
  generateWorldGameTs,
  generateWorldReadme,
  generateWorldRulesIndexTs,
  generateWorldTestTs,
  generateWorldTs,
  generateWorldUisTs,
} from './world-scaffold.js';
import { WORLD_REFUSALS } from '../../world/refusals.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..');
const readSrc = (...parts: string[]) => readFileSync(join(REPO_ROOT, ...parts), 'utf-8');
// Links the files read below by path, so --changed runs this test when one alone changes (#1417).
import.meta.glob([
  './boardsmith.schema.json',
  '../../world/definition.ts',
  '../../session/capabilities.ts',
  '../commands/validate.ts',
  '../commands/build.ts',
  '../commands/init.ts',
  '../commands/dev-world.ts',
  '../../ui/composables/useBoardInteraction.ts',
]);

interface Surface {
  where: string;
  text: string;
}

function scaffoldSurfaces(): Surface[] {
  const tableConfig = {
    backend: 'table' as const,
    name: 'gate-table',
    displayName: 'Gate Table',
    description: 'A table project rendered by the vocabulary gate.',
    playerCount: { min: 2, max: 4 },
  };
  const table = [...generateScaffoldFiles(tableConfig, '/tmp/gate-table'), ...tableUiFiles(tableConfig, ['draw', 'play'])];
  const worldConfig = {
    backend: 'world' as const,
    name: 'gate-world',
    displayName: 'Gate World',
    description: 'A world project rendered by the vocabulary gate.',
  };
  const world = generateScaffoldFiles(worldConfig, '/tmp/gate-world');

  return [
    ...table.map((file) => ({ where: `init (table): ${file.path}`, text: file.content })),
    ...world.map((file) => ({ where: `init --world: ${file.path}`, text: file.content })),
    // init.ts writes the world half from these directly, so they are not in generateScaffoldFiles' list.
    { where: 'init --world: README.md', text: generateWorldReadme(worldConfig) },
    { where: 'init --world: src/rules/game.ts', text: generateWorldGameTs('GateWorld') },
    { where: 'init --world: src/rules/elements.ts', text: generateWorldElementsTs() },
    { where: 'init --world: src/rules/world.ts', text: generateWorldTs('GateWorld') },
    { where: 'init --world: src/rules/index.ts', text: generateWorldRulesIndexTs(worldConfig) },
    { where: 'init --world: tests/world.test.ts', text: generateWorldTestTs('Demo') },
    { where: 'init --world: tests/a11y.example.test.ts', text: generateWorldA11yTestTs() },
    { where: 'init --world: src/ui/uis.ts', text: generateWorldUisTs() },
    {
      where: 'init --world: src/ui/components/WorldBoard.vue',
      text: generateWorldBoardVue(),
    },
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

function refusalSurfaces(): Surface[] {
  return [
    {
      where: 'WORLD_REFUSALS',
      text: Object.entries(WORLD_REFUSALS)
        .map(([code, entry]) => `${code}: ${entry.why}`)
        .join('\n'),
    },
    stringLiteralsOf('src', 'world', 'definition.ts'),
    stringLiteralsOf('src', 'session', 'capabilities.ts'),
    stringLiteralsOf('src', 'cli', 'commands', 'validate.ts'),
    stringLiteralsOf('src', 'cli', 'commands', 'build.ts'),
    stringLiteralsOf('src', 'cli', 'commands', 'init.ts'),
    stringLiteralsOf('src', 'cli', 'commands', 'dev-world.ts'),
  ];
}

function docSurfaces(): Surface[] {
  const docs = import.meta.glob<string>('/docs/*.md', { eager: true, import: 'default' });
  return Object.entries(docs).map(([path, text]) => ({ where: path.slice(1), text }));
}

const surfaces: Surface[] = [
  ...scaffoldSurfaces(),
  ...schemaSurfaces(),
  ...refusalSurfaces(),
  ...docSurfaces(),
];

const HISTORICAL = /\b(no longer|not any ?more|any ?more|used to|gone|deleted|removed|obsolete|the old)\b/i;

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

const BOARD_INTERACTION_MEMBERS: ReadonlySet<string> = (() => {
  const source = readSrc('src', 'ui', 'composables', 'useBoardInteraction.ts');
  const block = /export interface BoardInteractionActions \{([\s\S]*?)\n\}/.exec(source);
  if (!block) throw new Error('BoardInteractionActions is not declared where the gate looks for it');
  return new Set([...block[1]!.matchAll(/^\s{2}(\w+)\s*[:(]/gm)].map((match) => match[1]!));
})();

const scaffoldOnly = scaffoldSurfaces();

describe('#184 check 2: the scaffold never names a useBoardInteraction helper that does not exist', () => {
  it('reads the composable it thinks it is reading', () => {
    expect(BOARD_INTERACTION_MEMBERS.has('triggerElementSelect')).toBe(true);
    expect(BOARD_INTERACTION_MEMBERS.has('isSelectableElement')).toBe(true);
    expect(BOARD_INTERACTION_MEMBERS.has('boardRef')).toBe(false);
  });

  it.each(scaffoldOnly.map((surface) => [surface.where, surface] as const))(
    '%s',
    (_where, surface) => {
      const offences: string[] = [];
      for (const anchor of surface.text.matchAll(/useBoardInteraction\(\)/g)) {
        const window = surface.text.slice(Math.max(0, anchor.index - 400), anchor.index + 400);
        for (const quoted of window.matchAll(/`([^`\n]{1,120})`/g)) {
          for (const call of quoted[1]!.matchAll(/\b([a-z][A-Za-z0-9]*)\(/g)) {
            const name = call[1]!;
            if (name === 'useBoardInteraction') continue;
            if (BOARD_INTERACTION_MEMBERS.has(name)) continue;
            offences.push(name);
          }
        }
      }
      expect(
        [...new Set(offences)],
        `${surface.where} tells an author to call a helper useBoardInteraction() does not return. ` +
          `Its element-facing members are: ${[...BOARD_INTERACTION_MEMBERS].join(', ')}.`,
      ).toEqual([]);
    },
  );
});

interface Retired {
  pattern: RegExp;
  why: string;
}

const RETIRED: readonly Retired[] = [
  {
    pattern: /gameDefinition\.maxPlayers/,
    why:
      "#171 made `WorldDefinition.maxPlayers` a world's one seat count, and " +
      '`capabilityContradictions` (src/session/capabilities.ts) REFUSES a world whose ' +
      'gameDefinition carries minPlayers or maxPlayers. Say `gameDefinition.world.maxPlayers` ' +
      'when the subject is a world.',
  },
  {
    pattern: /`bot`\s*(?:is|:)\s*true|`bot: true`|\bbot: true\b/,
    why:
      '#171 deleted `bot` from boardsmith.json. Whether a bundle ships a bot is derived at build ' +
      'from the compiled `gameDefinition.bot` and reaches the platform as `capabilities.bots`, so ' +
      'an author cannot write `bot: true` and no sentence may ask them to.',
  },
  {
    pattern: /`persistence`\s*(?:block|key|field|flag)|"persistence":/,
    why:
      '#171 deleted `persistence` from boardsmith.json. It is derived from the compiled ' +
      '`gameDefinition.persistence` and reaches the platform as `capabilities.crossSessionState`.',
  },
  {
    pattern: /`?clockOnly`?\s*:?\s*(?:true)?/,
    why:
      "#169 replaced the `clockOnly` boolean with a TYPE: a clock's own verb is built with " +
      '`worldClockAction()`, which declares no selections and has no player. Name the builder.',
  },
  {
    pattern: /`?world\.commands`?|`?world\.ui`?/,
    why:
      '#169 deleted the flat command table (`world.commands`) in favour of `world.actions`, and ' +
      '#170 deleted the `world.ui` manifest flag -- `boardsmith build` always emits a world entry.',
  },
  {
    pattern: /WorldCommand(Handler|Context|Argument|Offer|Table|Choice)/,
    why:
      "#169 deleted these types. A world's verbs are `ActionDefinition`s built with " +
      '`worldAction()` / `worldClockAction()`, imported from `boardsmith/world`.',
  },
];

describe('#184 check 3: no engine string still uses vocabulary #169/#171 retired', () => {
  const cases = surfaces.flatMap((surface) =>
    RETIRED.map((retired) => [`${surface.where} :: ${retired.pattern}`, surface, retired] as const),
  );

  it.each(cases)('%s', (_name, surface, retired) => {
    const global = new RegExp(retired.pattern.source, `${retired.pattern.flags}g`);
    const offences = [...surface.text.matchAll(global)]
      .map((match) => sentenceAround(surface.text, match.index).trim())
      .filter((sentence) => !HISTORICAL.test(sentence));
    expect(offences, `${surface.where}: ${retired.why}`).toEqual([]);
  });
});

const REQUIRED_KEYS: readonly string[] = (
  JSON.parse(readSrc('src', 'cli', 'lib', 'boardsmith.schema.json')) as { required: string[] }
).required;

describe('#184 check 4: every boardsmith.json a doc prints is one `boardsmith validate` accepts', () => {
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

  // A boardsmith/next game takes its display name from its rules, so its sample names no displayName.
  it.each(samples)('%s declares every required key and no unknown one', (_where, sample) => {
    const required = 'displayName' in sample ? REQUIRED_KEYS : REQUIRED_KEYS.filter((key) => key !== 'displayName');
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
