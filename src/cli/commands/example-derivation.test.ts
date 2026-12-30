import { describe, it, expect, beforeEach } from 'vitest';
import { join } from 'node:path';
import {
  workedExampleId,
  createWorkedExampleSpec,
  collectWorkedExampleSpecs,
  buildExampleExtractionPayload,
  collectGameApiSurface,
  buildExampleTranslationPayload,
  resolveCitedSliceScope,
  EXAMPLE_EXTRACTION_TOKEN,
  EXAMPLE_TRANSLATION_TOKEN,
  TRANSLATION_DECLARATION_BUDGET,
  portableMessage,
  type WorkedExampleSpec,
  type GameApiSurface,
} from './example-derivation.js';
import { DERIVE_CHECK_LEDGER_BEGIN } from './verify-derive-check.js';
import { readFile } from 'node:fs/promises';
import { existsSync, promises as fs, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { gameTsConfig } from '../lib/game-tsconfig.test-helper.js';
import { skillMarkdown } from '../slash-command/skill-markdown.test-helper.js';

// Links the files this check reads, so vitest run --changed runs it; nothing loads (#1504).
import.meta.glob('/src/**/*.ts');

const SETS_AND_RUNS_FIXTURE = [
  '# Words and the Deck',
  '',
  'p.1, Words you will need:',
  '"Hand: what you are holding. It is 4 cards at the start and 12 at the end."',
  '"Set: three or more cards of one number."',
  '"example: 4, 4, 4"',
  '',
  'Visual (p.1): Three small cards stand beside the Set example: a white 4, an orange 4, and a black 4.',
  '',
  'p.1, Words you will need:',
  '"Run: three or more cards whose numbers follow on."',
  '"example: 4, 5, 6"',
  '',
  'Visual (p.1): Three small cards stand beside the Run example: a white 7, an orange 8, and a white 9 (the words beside them say 4, 5, 6 but the pictures show 7, 8, 9).',
].join('\n');

const ATTACK_EXAMPLES_FIXTURE = [
  '## Attack Examples',
  '',
  'p.2, Attack Examples (slanted):',
  '"Example: your Towers are UP, DOWN, DOWN and you are attacked. Afterwards all three are DOWN."',
  '',
  'Visual (p.2): Diagram: a row of three Tower cards above the words "UP", "DOWN", "DOWN". Below it, after a curved arrow, the same three cards all lie on their sides above the word "DOWN".',
  '',
  'p.2, Attack Examples (slanted):',
  '"Example: your Towers are UP, UP, UP and you are attacked. Afterwards two are UP and one is DOWN."',
  '',
  'Visual (p.2): Diagram: a row of three upright Tower cards, each above the word "UP". Below it, after a curved arrow, the last of the three lies on its side above the word "DOWN".',
].join('\n');

const RIBBON_FIXTURE = [
  '# Filling an Order',
  '',
  'p.1 (panel -4-), FILLING AN ORDER:',
  '"Once the baking dice on an order add up to its price, hand the order over the counter and put those dice back in the flour bin. They are too hot to use again until tomorrow."',
  '"Note: the flour bin has room for 8 dice (4 brown and 4 white). A ninth one rolls under the oven and is gone."',
  '"Then, let everyone behind that customer step forward."',
  '',
  'p.1 (panel -4-), ORDERS WITH A RIBBON:',
  '"A red ribbon on an order is a thank-you. Read it out and do what it says as the order goes over the counter."',
  '',
  'Diagram description (p.1, panel -4-): a red ribbon with a small loaf at one end reading "WARM UP EVERY COLD LOAF", with a dotted line to a cream-colored order card that has the same ribbon tied round its middle. The card also has a price in a circle, a candle down one edge, and a drawing of the customer.',
  '',
  'Worked example content (p.1, panel -4-, verbatim from card art):',
  '"WARM UP EVERY COLD LOAF"',
].join('\n');

const QUEUE_FIXTURE = [
  'p.2 (panel -5-), PART TWO: THE QUEUE:',
  '"When the oven is shut, serve the queue from the door to the counter. For each customer in it, do this:"',
  '"1) Slide the white die on their order one notch along the candle. If there is a picture beside the new notch, do what the picture says at once."',
  '',
  'p.2 (panel -5-), EXAMPLE:',
  '"The white die on Grandmother Thistle slides one notch along the candle and stops at the [broken cup picture], so 3 cups fall off the shelf. Unless you have a tray to catch some or all of them. A cup that is not caught is swept up and leaves your shelf for good."',
  '',
  'p.2 (panel -5-), Note:',
  '"Note: If the candle has burned down (a blackened notch), put the die back on the first notch and light a new one."',
  '',
  'Diagram description (p.2, panel -5-, the EXAMPLE image): an order card titled "GRANDMOTHER THISTLE" with a drawing of a customer in a shawl. A tall candle with notches runs down one edge; a white die sits at one notch and a curved arrow shows it sliding to the next, where there is a picture of a broken cup. Under the drawing are two paper labels, "3 CUPS FALL" and "WARM 1 LOAF". The price of the order is in a circle in the corner.',
].join('\n');

describe('workedExampleId', () => {
  it('composes deterministically from slicePath + lineNumber only', () => {
    const id = workedExampleId({ slicePath: 'rulebook/02-order-cards.md', lineNumber: 86 });
    expect(id).toBe(workedExampleId({ slicePath: 'rulebook/02-order-cards.md', lineNumber: 86 }));
    expect(id).not.toBe(workedExampleId({ slicePath: 'rulebook/02-order-cards.md', lineNumber: 91 }));
  });
});

describe('createWorkedExampleSpec (Task 1 — the choke point)', () => {
  const attackSliceText = ATTACK_EXAMPLES_FIXTURE;

  function baseTransitionReturned() {
    return {
      slicePath: 'rulebook/02-order-cards-and-nightfall.md',
      lineNumber: 4,
      pageCitation: 'p.2',
      kind: 'transition',
      sourceText:
        'Example: your Towers are UP, DOWN, DOWN and you are attacked. Afterwards all three are DOWN.',
      setup: 'The attacked captain has one UP Tower and two DOWN Towers.',
      action: 'The captain is attacked.',
      expected: 'The last UP Tower turns DOWN, so all three are DOWN.',
      supportingQuoteLines: [attackSliceText.split('\n')[3]],
    };
  }

  it('constructs a valid transition spec', () => {
    const spec = createWorkedExampleSpec({
      id: workedExampleId({ slicePath: 'rulebook/02-order-cards-and-nightfall.md', lineNumber: 4 }),
      sliceText: attackSliceText,
      returned: baseTransitionReturned(),
    });
    expect(spec.kind).toBe('transition');
    expect(spec.action).toBe('The captain is attacked.');
    expect(Object.isFrozen(spec)).toBe(true);
  });

  it('constructs a valid predicate spec with no action', () => {
    const spec = createWorkedExampleSpec({
      id: workedExampleId({ slicePath: 'rulebook/01-terms-and-deck.md', lineNumber: 12 }),
      sliceText: SETS_AND_RUNS_FIXTURE,
      returned: {
        slicePath: 'rulebook/01-terms-and-deck.md',
        lineNumber: 12,
        pageCitation: 'p.1',
        kind: 'predicate',
        sourceText: '"example: 4, 5, 6"',
        setup: 'The three cards 4, 5, 6.',
        expected: 'isRun([4, 5, 6]) is true.',
      },
    });
    expect(spec.kind).toBe('predicate');
    expect(spec.action).toBeUndefined();
  });

  it('rejects a kind outside WORKED_EXAMPLE_KINDS', () => {
    expect(() =>
      createWorkedExampleSpec({
        id: 'x',
        sliceText: attackSliceText,
        returned: { ...baseTransitionReturned(), kind: 'observation' },
      }),
    ).toThrow(/Invalid kind "observation"/);
  });

  it('rejects an empty free-prose field', () => {
    expect(() =>
      createWorkedExampleSpec({
        id: 'x',
        sliceText: attackSliceText,
        returned: { ...baseTransitionReturned(), setup: '   ' },
      }),
    ).toThrow(/empty "setup" field/);
  });

  it('rejects a field carrying the ledger fence marker', () => {
    expect(() =>
      createWorkedExampleSpec({
        id: 'x',
        sliceText: attackSliceText,
        returned: { ...baseTransitionReturned(), expected: `hi ${DERIVE_CHECK_LEDGER_BEGIN} bye` },
      }),
    ).toThrow(/ledger fence marker/);
  });

  it('rejects a sourceText that is not a verbatim substring of the supplied sliceText, quoting the offending text', () => {
    expect(() =>
      createWorkedExampleSpec({
        id: 'x',
        sliceText: attackSliceText,
        returned: { ...baseTransitionReturned(), sourceText: 'this sentence does not appear anywhere' },
      }),
    ).toThrow(/this sentence does not appear anywhere/);
  });

  it('rejects kind:"transition" with no action', () => {
    const { action: _action, ...withoutAction } = baseTransitionReturned();
    expect(() =>
      createWorkedExampleSpec({
        id: 'x',
        sliceText: attackSliceText,
        returned: withoutAction,
      }),
    ).toThrow(/kind "transition" but no "action"/);
  });

  it('rejects kind:"predicate" that supplies an action', () => {
    expect(() =>
      createWorkedExampleSpec({
        id: 'x',
        sliceText: attackSliceText,
        returned: { ...baseTransitionReturned(), kind: 'predicate' },
      }),
    ).toThrow(/kind "predicate" but supplies an "action"/);
  });
});

describe('collectWorkedExampleSpecs — fail-closed collision (Task 1)', () => {
  function specWith(overrides: Partial<{ slicePath: string; lineNumber: number; sourceText: string }>) {
    const slicePath = overrides.slicePath ?? 'rulebook/02-order-cards-and-nightfall.md';
    const lineNumber = overrides.lineNumber ?? 4;
    const sourceText =
      overrides.sourceText ??
      'Example: your Towers are UP, DOWN, DOWN and you are attacked. Afterwards all three are DOWN.';
    const sliceText = `p.2, Attack Examples (slanted):\n"${sourceText}"\n`;
    return createWorkedExampleSpec({
      id: workedExampleId({ slicePath, lineNumber }),
      sliceText,
      returned: {
        slicePath,
        lineNumber,
        pageCitation: 'p.2',
        kind: 'predicate',
        sourceText: `"${sourceText}"`,
        setup: 'setup',
        expected: 'expected',
      },
    });
  }

  it('a collision — two specs resolving to the SAME id (identical slicePath+lineNumber) — throws rather than silently overwriting', () => {
    const a = specWith({});
    const b = specWith({});
    expect(() => collectWorkedExampleSpecs([a, b])).toThrow(/collided on id/);
  });

  it('two specs with byte-identical sourceText but DIFFERENT lineNumber both survive as distinct map entries', () => {
    const a = specWith({ lineNumber: 4 });
    const b = specWith({ lineNumber: 91 });
    const map = collectWorkedExampleSpecs([a, b]);
    expect(map.size).toBe(2);
    expect(map.get(a.id)?.sourceText).toBe(map.get(b.id)?.sourceText);
    expect(a.id).not.toBe(b.id);
  });
});

describe('buildExampleExtractionPayload — extraction (Task 2)', () => {
  it('the payload carries the Visual line recording that the printed text and the pictures disagree', () => {
    const { payload } = buildExampleExtractionPayload({
      path: 'rulebook/01-terms-and-deck.md',
      text: SETS_AND_RUNS_FIXTURE,
    });
    expect(payload).toContain('the pictures show 7, 8, 9');
    expect(payload).toContain('"example: 4, 5, 6"');
    expect(payload).toContain(EXAMPLE_EXTRACTION_TOKEN);
  });

  it('the payload carries both identical Attack Examples citation headers, both quoted sentences, and both Visual lines', () => {
    const { payload } = buildExampleExtractionPayload({
      path: 'rulebook/02-order-cards-and-nightfall.md',
      text: ATTACK_EXAMPLES_FIXTURE,
    });
    expect(payload).toContain('your Towers are UP, DOWN, DOWN');
    expect(payload).toContain('your Towers are UP, UP, UP');
    const citationHeaderCount = payload.split('p.2, Attack Examples (slanted):').length - 1;
    expect(citationHeaderCount).toBe(2);
    const visualCount = payload.split('Visual (p.2):').length - 1;
    expect(visualCount).toBe(2);
  });

  it('the payload carries the "Worked example content (" header and its quoted card-art text', () => {
    const { payload } = buildExampleExtractionPayload({
      path: 'rulebook/01-filling-an-order.md',
      text: RIBBON_FIXTURE,
    });
    expect(payload).toContain('Worked example content (p.1, panel -4-, verbatim from card art):');
    expect(payload).toContain('"WARM UP EVERY COLD LOAF"');
    expect(payload).toContain(
      'Diagram description (p.1, panel -4-): a red ribbon with a small loaf',
    );
  });

  it('the GRANDMOTHER THISTLE card title is carried ONLY via its "Diagram description (" header', () => {
    const { payload } = buildExampleExtractionPayload({
      path: 'rulebook/02-the-queue.md',
      text: QUEUE_FIXTURE,
    });
    expect(payload).toContain('Diagram description (p.2, panel -5-, the EXAMPLE image):');
    expect(payload).toContain('GRANDMOTHER THISTLE');
    expect(payload).toContain('p.2 (panel -5-), EXAMPLE:');
  });

  it('a Derived (p.N): reference embedded inside otherwise-retained content is a construction-site backstop THROW, not a filter that silently drops', () => {
    // Allow-list rules match line starts only, so the backstop must use a Derived reference mid-line.
    const text = [
      'p.1, Words you will need:',
      '"Set: three or more cards of one number. See Derived (p.1): the count is computed from this."',
    ].join('\n');
    expect(() =>
      buildExampleExtractionPayload({ path: 'rulebook/01-terms.md', text }),
    ).toThrow(/line 2/);
    expect(() =>
      buildExampleExtractionPayload({ path: 'rulebook/01-terms.md', text }),
    ).toThrow(/Derived \(p\.N\)/);
  });

  it('every returned line carries a lineNumber matching the 1-based position in the input text', () => {
    const { lines } = buildExampleExtractionPayload({
      path: 'rulebook/01-terms-and-deck.md',
      text: SETS_AND_RUNS_FIXTURE,
    });
    const bySourceLine = new Map(lines.map((l) => [l.lineNumber, l.text]));
    expect(bySourceLine.get(3)).toBe('p.1, Words you will need:');
    expect(bySourceLine.get(6)).toBe('"example: 4, 4, 4"');
    expect(bySourceLine.get(14)).toContain('the pictures show 7, 8, 9');
  });
});

async function writeGameTsConfig(
  root: string,
  compilerOptions: Record<string, unknown> = {},
): Promise<void> {
  const config = JSON.parse(gameTsConfig()) as { compilerOptions: Record<string, unknown> };
  config.compilerOptions = { ...config.compilerOptions, ...compilerOptions };
  await fs.writeFile(join(root, 'tsconfig.json'), JSON.stringify(config, null, 2));
}

async function writeFixtureProject(root: string): Promise<string> {
  const rules = join(root, 'src', 'rules');
  await fs.mkdir(rules, { recursive: true });
  await fs.mkdir(join(root, 'tests'), { recursive: true });
  await writeGameTsConfig(root);

  await fs.writeFile(
    join(rules, 'index.ts'),
    [
      "export * from './towers.js';",
      "export { numberCardsOf, RANKS } from './cards.js';",
      'export function legalScoringPatterns(): string[] {',
      '  return [];',
      '}',
      '',
    ].join('\n'),
  );

  await fs.writeFile(
    join(rules, 'towers.ts'),
    [
      'export function upTowers(): boolean {',
      '  return true;',
      '}',
      'export function computeResolutionOrder(): number[] {',
      '  return [];',
      '}',
      '',
    ].join('\n'),
  );

  await fs.writeFile(
    join(rules, 'cards.ts'),
    [
      'export function numberCardsOf(): number[] {',
      '  return [];',
      '}',
      "export const RANKS = ['a', 'b'];",
      'export function neverReExported(): void {}',
      '',
    ].join('\n'),
  );

  await fs.writeFile(
    join(rules, 'assault.ts'),
    [
      'export function resolveAssault(): void {}',
      'export function lowerLastTower(): void {}',
      '',
    ].join('\n'),
  );

  await fs.writeFile(
    join(root, 'tests', 'game.test.ts'),
    'export function aSymbolDefinedOnlyInTests(): void {}\n',
  );

  return root;
}

describe('collectGameApiSurface — translation (Task 3)', () => {
  let projectDir: string;

  beforeEach(async () => {
    projectDir = tempTree('bs-example-derivation-api-');
    await writeFixtureProject(projectDir);
  });

  it('returns a surface naming both directly-declared and re-exported symbols, with their kinds', async () => {
    const surface = await collectGameApiSurface(projectDir);
    const names = surface.exportedSymbols.map((s) => s.name);

    expect(names).toContain('legalScoringPatterns');
    expect(names).toContain('numberCardsOf');
    expect(names).toContain('upTowers');

    expect(surface.exportedSymbols.find((s) => s.name === 'legalScoringPatterns')?.kind).toBe(
      'function',
    );
    expect(surface.exportedSymbols.find((s) => s.name === 'RANKS')?.kind).toBe('const');
  });

  it('never reads a path under testDir — every returned symbol module resolves under src/', async () => {
    const surface = await collectGameApiSurface(projectDir);

    expect(surface.testDir).toBe(join(projectDir, 'tests'));
    expect(surface.exportedSymbols.length).toBeGreaterThan(0);
    for (const symbol of surface.exportedSymbols) {
      expect(symbol.module.startsWith('src/')).toBe(true);
    }
    expect(surface.exportedSymbols.map((s) => s.name)).not.toContain(
      'aSymbolDefinedOnlyInTests',
    );
  });

  it('a module no re-export chain reaches contributes no symbols', async () => {
    const surface = await collectGameApiSurface(projectDir);
    const names = surface.exportedSymbols.map((s) => s.name);

    expect(names).not.toContain('resolveAssault');
    expect(names).not.toContain('lowerLastTower');
    expect(names).not.toContain('neverReExported');
  });

  it('throws a descriptive error when the project has no src/rules/index.ts', async () => {
    await expect(collectGameApiSurface('/nonexistent-project-dir-xyz')).rejects.toThrow(
      /No src\/rules\/index\.ts/,
    );
  });
});

async function writeRulesFiles(rules: string, files: Record<string, string[]>): Promise<void> {
  for (const [file, lines] of Object.entries(files)) {
    await fs.writeFile(join(rules, file), [...lines, ''].join('\n'));
  }
}

function symbolsByName(surface: GameApiSurface): Omit<GameApiSurface['exportedSymbols'][number], 'declaration'>[] {
  return [...surface.exportedSymbols]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(({ name, kind, module }) => ({ name, kind, module }));
}

async function writeNestedFixtureProject(root: string): Promise<string> {
  const rules = join(root, 'src', 'rules');
  for (const dir of ['sim/dice', 'shared', 'world']) {
    await fs.mkdir(join(rules, dir), { recursive: true });
  }
  await writeGameTsConfig(root);
  const files: Record<string, string[]> = {
    'index.ts': [
      "export * from './sim/spawn.js';",
      "export { roll as rollDie } from './sim/random.js';",
      "export * from './world';",
    ],
    'sim/spawn.ts': [
      'export function spawnUnits(): void {}',
      "export * from '../shared/grid.js';",
    ],
    'sim/random.ts': ["export { roll } from './dice/roll.js';"],
    'sim/dice/roll.ts': ['export function roll(): number {', '  return 4;', '}'],
    'shared/grid.ts': [
      'export const GRID_SIZE = 8;',
      'export class Grid {}',
      "export * from '../sim/spawn.js';",
    ],
    'world/index.ts': ['export function worldMap(): string {', "  return '';", '}'],
    'sim/unlisted.ts': ['export function neverReached(): void {}'],
  };
  await writeRulesFiles(rules, files);
  return root;
}

describe('collectGameApiSurface — re-exports through subfolders, at any depth (#359)', () => {
  let projectDir: string;

  beforeEach(async () => {
    projectDir = tempTree('bs-example-derivation-nested-');
    await writeNestedFixtureProject(projectDir);
  });

  it('lists every symbol a chain of re-exports reaches, each at the module that declares it', async () => {
    const surface = await collectGameApiSurface(projectDir);

    expect(symbolsByName(surface)).toEqual([
      { name: 'Grid', kind: 'class', module: 'src/rules/shared/grid.ts' },
      { name: 'GRID_SIZE', kind: 'const', module: 'src/rules/shared/grid.ts' },
      { name: 'roll', kind: 'function', module: 'src/rules/sim/dice/roll.ts' },
      { name: 'spawnUnits', kind: 'function', module: 'src/rules/sim/spawn.ts' },
      { name: 'worldMap', kind: 'function', module: 'src/rules/world/index.ts' },
    ]);
  });

  it('refuses a re-export that resolves to no file, naming the module and the path it tried', async () => {
    await fs.writeFile(
      join(projectDir, 'src', 'rules', 'sim', 'random.ts'),
      "export { roll } from './dice/missing.js';\n",
    );

    await expect(collectGameApiSurface(projectDir)).rejects.toThrow(
      /src\/rules\/sim\/random\.ts re-exports '\.\/dice\/missing\.js'.*src\/rules\/sim\/dice\/missing\.ts/s,
    );
  });

  it('refuses a re-export that leaves src/, so the surface can never read the test directory', async () => {
    await fs.mkdir(join(projectDir, 'tests'), { recursive: true });
    await fs.writeFile(join(projectDir, 'tests', 'helpers.ts'), 'export function helper(): void {}\n');
    await fs.writeFile(
      join(projectDir, 'src', 'rules', 'world', 'index.ts'),
      "export * from '../../../tests/helpers.js';\n",
    );

    await expect(collectGameApiSurface(projectDir)).rejects.toThrow(
      /src\/rules\/world\/index\.ts re-exports '\.\.\/\.\.\/\.\.\/tests\/helpers\.js', which is outside src\//,
    );
  });

  it.skipIf(!existsSync(process.cwd().toUpperCase()))('refuses a re-export that names src/ in other letter case, since the surface reads only src/ as spelled (#1053)', async () => {
    await fs.writeFile(join(projectDir, 'src', 'rules', 'world', 'index.ts'), "export * from '../../../SRC/rules/sim/dice/roll.js';\n");

    await expect(collectGameApiSurface(projectDir)).rejects.toThrow(/re-exports '\.\.\/\.\.\/\.\.\/SRC\/rules\/sim\/dice\/roll\.js', which is outside src\//);
  });
});

async function writeLocalExportListFixtureProject(root: string): Promise<string> {
  const rules = join(root, 'src', 'rules');
  await fs.mkdir(join(rules, 'pieces'), { recursive: true });
  await writeGameTsConfig(root);
  const files: Record<string, string[]> = {
    'index.ts': ["export * from './game.js';"],
    'game.ts': [
      "import { Game } from '@boardsmith/engine';",
      "import { Piece, type PieceKind } from './pieces/piece.js';",
      'import {',
      '  roll,',
      '  DIE_FACES,',
      "} from './dice.js';",
      "import { Board } from './board.js';",
      'export { Piece };',
      'export { roll as rollDie, DIE_FACES };',
      'export { Board as GameBoard };',
      'export { Game };',
      'export type { PieceKind };',
      'function setupHelper(): void {}',
      'export { setupHelper };',
      'export class MyGame {}',
    ],
    'pieces/piece.ts': ['export class Piece {}', "export type PieceKind = 'man' | 'king';"],
    'dice.ts': ['export function roll(): number {', '  return 4;', '}', 'export const DIE_FACES = 6;'],
    'board.ts': ["export { Board } from './pieces/board.js';"],
    'pieces/board.ts': ['export class Board {}'],
  };
  await writeRulesFiles(rules, files);
  return root;
}

describe('collectGameApiSurface — names imported and then exported by a local export list (#368)', () => {
  let projectDir: string;

  beforeEach(async () => {
    projectDir = tempTree('bs-example-derivation-local-export-');
    await writeLocalExportListFixtureProject(projectDir);
  });

  it('lists `import { a } ...; export { a }` and `export { a as b }` at the module that declares each name', async () => {
    const surface = await collectGameApiSurface(projectDir);

    expect(symbolsByName(surface)).toEqual([
      { name: 'Board', kind: 'class', module: 'src/rules/pieces/board.ts' },
      { name: 'DIE_FACES', kind: 'const', module: 'src/rules/dice.ts' },
      { name: 'MyGame', kind: 'class', module: 'src/rules/game.ts' },
      { name: 'Piece', kind: 'class', module: 'src/rules/pieces/piece.ts' },
      { name: 'roll', kind: 'function', module: 'src/rules/dice.ts' },
      { name: 'setupHelper', kind: 'function', module: 'src/rules/game.ts' },
    ]);
  });

  it('refuses an exported import that resolves to no file, naming the module and the path it tried', async () => {
    await fs.writeFile(
      join(projectDir, 'src', 'rules', 'game.ts'),
      "import { Piece } from './pieces/missing.js';\nexport { Piece };\n",
    );

    await expect(collectGameApiSurface(projectDir)).rejects.toThrow(
      /src\/rules\/game\.ts re-exports '\.\/pieces\/missing\.js'.*src\/rules\/pieces\/missing\.ts/s,
    );
  });

  it('lists a default or namespace import exported by a local list at the module that binds it', async () => {
    await fs.writeFile(
      join(projectDir, 'src', 'rules', 'game.ts'),
      [
        "import rollDefault from './dice.js';",
        "import * as pieces from './pieces/piece.js';",
        'export { rollDefault, pieces as allPieces };',
        '',
      ].join('\n'),
    );

    const surface = await collectGameApiSurface(projectDir);

    expect(symbolsByName(surface)).toEqual([
      { name: 'allPieces', kind: 'const', module: 'src/rules/game.ts' },
      { name: 'rollDefault', kind: 'const', module: 'src/rules/game.ts' },
    ]);
  });

  it('does not resolve an import the module never exports', async () => {
    await fs.writeFile(
      join(projectDir, 'src', 'rules', 'game.ts'),
      "import { Piece } from './pieces/missing.js';\nexport class MyGame extends Piece {}\n",
    );

    const surface = await collectGameApiSurface(projectDir);

    expect(symbolsByName(surface)).toEqual([
      { name: 'MyGame', kind: 'class', module: 'src/rules/game.ts' },
    ]);
  });
});

async function writeParsedFixtureProject(root: string, files: Record<string, string[]>): Promise<string> {
  const rules = join(root, 'src', 'rules');
  await fs.mkdir(rules, { recursive: true });
  await writeGameTsConfig(root);
  await writeRulesFiles(rules, files);
  return root;
}

describe('collectGameApiSurface — reads the source as TypeScript does (#372)', () => {
  let projectDir: string;

  beforeEach(() => {
    projectDir = tempTree('bs-example-derivation-parsed-');
  });

  it('does not list an export that is commented out', async () => {
    await writeParsedFixtureProject(projectDir, {
      'index.ts': [
        '// export function lineCommented(): void {}',
        '/*',
        'export function blockCommented(): void {}',
        "export * from './gone.js';",
        "export { ghost } from './gone.js';",
        'export { kept as alsoGhost };',
        '*/',
        '/** export { kept as docGhost }; */',
        'export function kept(): void {}',
      ],
    });

    const surface = await collectGameApiSurface(projectDir);

    expect(symbolsByName(surface)).toEqual([
      { name: 'kept', kind: 'function', module: 'src/rules/index.ts' },
    ]);
  });

  it('ignores `export` text inside a string literal', async () => {
    await writeParsedFixtureProject(projectDir, {
      'index.ts': [
        'export const SNIPPET = `',
        "export { ghost } from './gone.js';",
        'export function phantom(): void {}',
        'export { SNIPPET as SHADOW };',
        '`;',
        "export const QUOTED = 'export { a }';",
      ],
    });

    const surface = await collectGameApiSurface(projectDir);

    expect(symbolsByName(surface)).toEqual([
      { name: 'QUOTED', kind: 'const', module: 'src/rules/index.ts' },
      { name: 'SNIPPET', kind: 'const', module: 'src/rules/index.ts' },
    ]);
  });

  it('parses specifier lists that span lines and carry comments', async () => {
    await writeParsedFixtureProject(projectDir, {
      'index.ts': [
        'export {',
        '  // the die',
        '  roll as rollDie, /* faces */ DIE_FACES,',
        '  type DieFace, // types are not runtime symbols',
        "} from './dice.js';",
        'import {',
        '  Board, // a comment',
        '  /* another, with a comma */ Piece,',
        "} from './pieces.js';",
        'export {',
        '  Board as GameBoard, // trailing',
        '  /* leading */ Piece,',
        '};',
      ],
      'dice.ts': [
        'export function roll(): number {',
        '  return 4;',
        '}',
        'export const DIE_FACES = 6;',
        'export type DieFace = 1 | 2 | 3 | 4 | 5 | 6;',
      ],
      'pieces.ts': ['export class Board {}', 'export class Piece {}'],
    });

    const surface = await collectGameApiSurface(projectDir);

    expect(symbolsByName(surface)).toEqual([
      { name: 'Board', kind: 'class', module: 'src/rules/pieces.ts' },
      { name: 'DIE_FACES', kind: 'const', module: 'src/rules/dice.ts' },
      { name: 'Piece', kind: 'class', module: 'src/rules/pieces.ts' },
      { name: 'roll', kind: 'function', module: 'src/rules/dice.ts' },
    ]);
  });

  it('lists every runtime declaration form, and no type-only export', async () => {
    await writeParsedFixtureProject(projectDir, {
      'index.ts': [
        'export async function settle(): Promise<void> {}',
        'export abstract class Unit {}',
        'export let turnCount = 0;',
        'export const WIDTH = 8, HEIGHT = 6;',
        'export enum Phase { Setup, Play }',
        "export * as dice from './dice.js';",
        "import type { Piece } from './pieces.js';",
        'export { Piece };',
        'export interface Options { fast: boolean }',
        'export type Seat = number;',
      ],
      'dice.ts': ['export function roll(): number {', '  return 4;', '}'],
      'pieces.ts': ['export class Piece {}'],
    });

    const surface = await collectGameApiSurface(projectDir);

    expect(symbolsByName(surface)).toEqual([
      { name: 'dice', kind: 'const', module: 'src/rules/index.ts' },
      { name: 'HEIGHT', kind: 'const', module: 'src/rules/index.ts' },
      { name: 'Phase', kind: 'const', module: 'src/rules/index.ts' },
      { name: 'settle', kind: 'function', module: 'src/rules/index.ts' },
      { name: 'turnCount', kind: 'const', module: 'src/rules/index.ts' },
      { name: 'Unit', kind: 'class', module: 'src/rules/index.ts' },
      { name: 'WIDTH', kind: 'const', module: 'src/rules/index.ts' },
    ]);
  });

  it("resolves specifiers with the game's own tsconfig", async () => {
    await writeParsedFixtureProject(projectDir, {
      'index.ts': ["export * from '@rules/deep/thing.js';"],
    });
    await fs.mkdir(join(projectDir, 'src', 'rules', 'deep'), { recursive: true });
    await fs.writeFile(
      join(projectDir, 'src', 'rules', 'deep', 'thing.ts'),
      'export function deepThing(): void {}\n',
    );
    await writeGameTsConfig(projectDir, { paths: { '@rules/*': ['./src/rules/*'] } });

    const surface = await collectGameApiSurface(projectDir);

    expect(symbolsByName(surface)).toEqual([
      { name: 'deepThing', kind: 'function', module: 'src/rules/deep/thing.ts' },
    ]);
  });

  it('refuses a named re-export of a name the target module does not export', async () => {
    await writeParsedFixtureProject(projectDir, {
      'index.ts': ["export { missing as found } from './dice.js';"],
      'dice.ts': ['export function roll(): number {', '  return 4;', '}'],
    });

    await expect(collectGameApiSurface(projectDir)).rejects.toThrow(
      "src/rules/index.ts exports 'found' from './dice.js', but src/rules/dice.ts exports no 'missing'.",
    );
  });

  it('refuses a local export list naming something the module does not declare', async () => {
    await writeParsedFixtureProject(projectDir, { 'index.ts': ['export { undeclared as shown };'] });

    await expect(collectGameApiSurface(projectDir)).rejects.toThrow(
      "src/rules/index.ts exports 'shown', but declares no 'undeclared'.",
    );
  });

  it('refuses a project with no tsconfig.json, since its modules cannot be resolved as the game resolves them', async () => {
    await writeParsedFixtureProject(projectDir, { 'index.ts': ['export function kept(): void {}'] });
    await fs.rm(join(projectDir, 'tsconfig.json'));

    await expect(collectGameApiSurface(projectDir)).rejects.toThrow(/No tsconfig\.json in /);
  });

  it('names a tsconfig.json it cannot look at rather than calling it missing (#1174)', async () => {
    await writeParsedFixtureProject(projectDir, { 'index.ts': ['export function kept(): void {}'] });
    const config = join(projectDir, 'tsconfig.json');
    await fs.rm(config);
    await fs.symlink(config, config);

    await expect(collectGameApiSurface(projectDir)).rejects.toThrow(`Could not read ${config} (ELOOP)`);
  });
});

async function writeDeclarationsFixtureProject(root: string): Promise<string> {
  const rules = join(root, 'src', 'rules');
  await fs.mkdir(join(rules, 'sim'), { recursive: true });
  await writeGameTsConfig(root);
  await writeRulesFiles(rules, {
    'index.ts': [
      "export * from './elements.js';",
      "export * from './damage.js';",
      "export * from './sim/movement.js';",
      "export * from './broken.js';",
      "export * from './leaky.js';",
      "export * as movement from './sim/movement.js';",
    ],
    'elements.ts': [
      "export type UnitType = 'Heron' | 'Otter';",
      // A one-member alias: the checker keeps no alias on its type.
      "export type Terrain = 'Mud';",
      'export enum Facing { North, East = 5 }',
      'export interface UnitStats { hp: number; facing: Facing; armor: Armor; late: Late }',
      'interface Armor { plates: number }',
      'interface Late { at: number }',
      'export { Late };',
      'export class Unit {',
      '  private secret = 1;',
      '  protected guarded = 2;',
      '  #hidden = 3;',
      '  constructor(readonly unitType: UnitType) {}',
      '  damage(amount: number): number {',
      '    return amount * this.secret * this.#hidden + this.guarded; // UNIT_BODY_SENTINEL',
      '  }',
      '}',
    ],
    'damage.ts': [
      "import type { UnitType, UnitStats, Facing, Terrain } from './elements.js';",
      "import { makeSpare } from './spares.js';",
      '/** Points a surviving unit is worth. */',
      'export function survivorValue(unitType: UnitType): number {',
      "  return unitType === 'Heron' ? 4 : 1; // SURVIVOR_BODY_SENTINEL",
      '}',
      'export function facingOf(stats: UnitStats): Facing {',
      '  return stats.facing;',
      '}',
      'export function slowdown(terrain: Terrain): number {',
      "  return terrain === 'Mud' ? 2 : 1;",
      '}',
      'export const SPARE = makeSpare();',
    ],
    'spares.ts': ['export interface Spare { bolts: number }', 'export function makeSpare(): Spare {', '  return { bolts: 1 };', '}'],
    'sim/movement.ts': ['export const TICK_SECONDS = 0.05;'],
    'hidden.ts': ['class Hidden {', '  private x = 1;', '}', 'export function make() {', '  return new Hidden();', '}'],
    'broken.ts': ["import { make } from './hidden.js';", 'export const thing = make();', 'export const thing2 = make();'],
    'stash.ts': ['interface Stashed { n: number }', 'export function makeStash(): Stashed {', '  return { n: 1 };', '}'],
    'leaky.ts': ["import { makeStash } from './stash.js';", 'export const leaked = makeStash();'],
  });
  return root;
}

function symbolNamed(surface: GameApiSurface, name: string): GameApiSurface['exportedSymbols'][number] {
  const symbol = surface.exportedSymbols.find((s) => s.name === name);
  if (!symbol) throw new Error(`the surface lists no ${name}`);
  return symbol;
}

const DECLARATIONS_SPEC: WorkedExampleSpec = createWorkedExampleSpec({
  id: workedExampleId({ slicePath: 'rulebook/02-damage.md', lineNumber: 1 }),
  sliceText: '"A Heron still standing is worth 4 points."',
  returned: {
    slicePath: 'rulebook/02-damage.md',
    lineNumber: 1,
    pageCitation: 'p.2',
    kind: 'predicate',
    sourceText: '"A Heron still standing is worth 4 points."',
    setup: 'One Heron still standing.',
    expected: 'It is worth 4 points.',
  },
});

describe('collectGameApiSurface — carries the declarations a translator needs (#1087)', () => {
  let projectDir: string;
  let surface: GameApiSurface;

  beforeEach(async () => {
    projectDir = tempTree('bs-example-derivation-declarations-');
    await writeDeclarationsFixtureProject(projectDir);
    surface = await collectGameApiSurface(projectDir);
  });

  it("gives a function's signature and the declaration of the exported union type it takes", () => {
    expect(symbolNamed(surface, 'survivorValue').declaration).toEqual({
      text: 'export declare function survivorValue(unitType: UnitType): number;',
    });
    expect(surface.referencedTypes).toContainEqual({
      name: 'UnitType',
      kind: 'type',
      module: 'src/rules/elements.ts',
      exported: true,
      declaration: { text: "export type UnitType = 'Heron' | 'Otter';" },
    });

    const payload = buildExampleTranslationPayload(DECLARATIONS_SPEC, surface);
    expect(payload).toContain(
      '- survivorValue (function, src/rules/damage.ts)\n' +
        '    export declare function survivorValue(unitType: UnitType): number;',
    );
    expect(payload).toContain(
      "- UnitType (type, src/rules/elements.ts)\n    export type UnitType = 'Heron' | 'Otter';",
    );
  });

  it("gives a const's literal value, and an enum's member values", () => {
    expect(symbolNamed(surface, 'TICK_SECONDS').declaration).toEqual({
      text: 'export declare const TICK_SECONDS = 0.05;',
    });
    expect(symbolNamed(surface, 'Facing').declaration).toEqual({
      text: 'export declare enum Facing {\n    North = 0,\n    East = 5\n}',
    });
  });

  it("gives a class's public member signatures and nothing private or protected", () => {
    expect(symbolNamed(surface, 'Unit').declaration).toEqual({
      text: [
        'export declare class Unit {',
        '    readonly unitType: UnitType;',
        '    constructor(unitType: UnitType);',
        '    damage(amount: number): number;',
        '}',
      ].join('\n'),
    });
  });

  it('follows referenced types transitively, nearest first, each once, and none already listed', () => {
    expect(surface.referencedTypes.map((t) => `${t.name} (${t.kind}${t.exported ? '' : ', not exported'})`)).toEqual([
      'Terrain (type)',
      'UnitStats (interface)',
      'UnitType (type)',
      'Spare (interface)',
      'Armor (interface, not exported)',
      'Late (interface)',
    ]);
    const payload = buildExampleTranslationPayload(DECLARATIONS_SPEC, surface);
    expect(payload).toContain('- Armor (interface, src/rules/elements.ts, not exported)\n    interface Armor {');
    expect(payload).toContain('- Late (interface, src/rules/elements.ts)\n    interface Late {');
  });

  it('never carries an implementation body or a comment', () => {
    const payload = buildExampleTranslationPayload(DECLARATIONS_SPEC, surface);
    expect(payload).not.toContain('SENTINEL');
    expect(payload).not.toContain('return stats.facing');
    expect(payload).not.toContain('Points a surviving unit');
    expect(payload).not.toContain('secret');
    expect(payload).not.toContain('guarded');
    expect(payload).not.toContain('#private');
  });

  it('says explicitly when a declaration cannot be produced, and why', () => {
    expect(symbolNamed(surface, 'thing').declaration).toEqual({
      unavailable: expect.stringMatching(
        /cannot write declarations for src\/rules\/broken\.ts.*thing: Property 'x' of exported anonymous class type may not be private or protected/s,
      ),
    });
    expect(symbolNamed(surface, 'movement').declaration).toEqual({
      unavailable: expect.stringMatching(/binds a whole module or a default export/),
    });

    const payload = buildExampleTranslationPayload(DECLARATIONS_SPEC, surface);
    expect(payload).toMatch(
      /- thing \(const, src\/rules\/broken\.ts\)\n {4}declaration unavailable: the TypeScript compiler cannot write declarations/,
    );
    expect(payload).toContain(
      '- thing2 (const, src/rules/broken.ts)\n    declaration unavailable: the same reason as thing above.',
    );
  });

  it("names modules in the compiler's reasons relative to the project, never by an absolute path", async () => {
    const { unavailable } = symbolNamed(surface, 'leaked').declaration as { unavailable: string };
    expect(unavailable).toContain("leaked: Exported variable 'leaked' has or is using name 'Stashed' from external module \"src/rules/stash\"");
    const payload = buildExampleTranslationPayload(DECLARATIONS_SPEC, surface);
    for (const root of [projectDir, realpathSync(projectDir)]) expect(payload).not.toContain(root);
  });

  it('lists names in a fixed character order, whatever the locale', async () => {
    await writeRulesFiles(join(projectDir, 'src', 'rules'), {
      'index.ts': ['export const beta = 1;', 'export const alpha = 2;', 'export const Alpha = 3;'],
    });

    const ordered = await collectGameApiSurface(projectDir);

    expect(ordered.exportedSymbols.map((s) => s.name)).toEqual(['Alpha', 'alpha', 'beta']);
  });

  it('prints a hand-written declaration file under src/ as it is written, without its comments', async () => {
    await writeRulesFiles(join(projectDir, 'src', 'rules'), {
      'index.ts': ["export * from './ambient.js';"],
      'ambient.d.ts': ['/** A doc comment. */', 'export declare const AMBIENT: 3;'],
    });

    const ambient = await collectGameApiSurface(projectDir);

    expect(symbolNamed(ambient, 'AMBIENT')).toEqual({
      name: 'AMBIENT',
      kind: 'const',
      module: 'src/rules/ambient.d.ts',
      declaration: { text: 'export declare const AMBIENT: 3;' },
    });
  });

  it('is byte-identical across two runs', async () => {
    const again = await collectGameApiSurface(projectDir);
    expect(again).toEqual(surface);
    expect(buildExampleTranslationPayload(DECLARATIONS_SPEC, again)).toBe(
      buildExampleTranslationPayload(DECLARATIONS_SPEC, surface),
    );
  });

  it('never carries text from the test directory, even through a type a rules module infers from it', async () => {
    await fs.mkdir(join(projectDir, 'tests'), { recursive: true });
    await fs.writeFile(
      join(projectDir, 'tests', 'fixture.ts'),
      'export function fixture() {\n  return { TEST_ONLY_FIELD: 1 };\n}\n',
    );
    await writeRulesFiles(join(projectDir, 'src', 'rules'), {
      'index.ts': ["import { fixture } from '../../tests/fixture.js';", 'export const DATA = fixture();'],
    });

    const leaky = await collectGameApiSurface(projectDir);

    expect(buildExampleTranslationPayload(DECLARATIONS_SPEC, leaky)).not.toContain('TEST_ONLY_FIELD');
  });

  it("names a package's types as the game's compiler sees them, and never lists a package's exports", async () => {
    const pkg = join(projectDir, 'node_modules', 'fakepkg');
    await fs.mkdir(pkg, { recursive: true });
    await fs.writeFile(join(pkg, 'package.json'), JSON.stringify({ name: 'fakepkg', types: 'index.d.ts' }));
    await fs.writeFile(
      join(pkg, 'index.d.ts'),
      'export interface PkgThing { size: number }\nexport declare function fromPackage(): void;\n',
    );
    await writeRulesFiles(join(projectDir, 'src', 'rules'), {
      'index.ts': [
        "export * from 'fakepkg';",
        "import type { PkgThing } from 'fakepkg';",
        'export function usePkg(thing: PkgThing) {',
        '  return thing;',
        '}',
      ],
    });

    const withPackage = await collectGameApiSurface(projectDir);

    expect(withPackage.exportedSymbols.map((s) => s.name)).toEqual(['usePkg']);
    expect(symbolNamed(withPackage, 'usePkg').declaration).toEqual({
      text: 'export declare function usePkg(thing: PkgThing): PkgThing;',
    });
    expect(withPackage.referencedTypes).toEqual([]);
  });
});

const SYNTHETIC_PROJECT_DIR = join('/tmp', 'bs-synthetic-project');

describe('buildExampleTranslationPayload — translation (Task 3)', () => {
  const predicateSpec: WorkedExampleSpec = createWorkedExampleSpec({
    id: workedExampleId({ slicePath: 'rulebook/01-terms-and-deck.md', lineNumber: 12 }),
    sliceText: SETS_AND_RUNS_FIXTURE,
    returned: {
      slicePath: 'rulebook/01-terms-and-deck.md',
      lineNumber: 12,
      pageCitation: 'p.1',
      kind: 'predicate',
      sourceText: '"example: 4, 5, 6"',
      setup: 'The three cards 4, 5, 6.',
      expected: 'isRun([4, 5, 6]) is true.',
    },
  });

  const transitionSpec: WorkedExampleSpec = createWorkedExampleSpec({
    id: workedExampleId({ slicePath: 'rulebook/02-order-cards-and-nightfall.md', lineNumber: 4 }),
    sliceText: ATTACK_EXAMPLES_FIXTURE,
    returned: {
      slicePath: 'rulebook/02-order-cards-and-nightfall.md',
      lineNumber: 4,
      pageCitation: 'p.2',
      kind: 'transition',
      sourceText:
        'Example: your Towers are UP, DOWN, DOWN and you are attacked. Afterwards all three are DOWN.',
      setup: 'The attacked captain has one UP Tower and two DOWN Towers.',
      action: 'The captain is attacked.',
      expected: 'The last UP Tower turns DOWN, so all three are DOWN.',
    },
  });

  it('the predicate payload contains "predicate" and at least one symbol name from the supplied surface', () => {
    const api: GameApiSurface = {
      projectDir: SYNTHETIC_PROJECT_DIR,
      testDir: join(SYNTHETIC_PROJECT_DIR, 'tests'),
      exportedSymbols: [{ name: 'legalScoringPatterns', kind: 'function', module: 'src/rules/scoring.ts', declaration: { text: 'export declare function legalScoringPatterns(): void;' } }],
      referencedTypes: [],
    };
    const payload = buildExampleTranslationPayload(predicateSpec, api);
    expect(payload).toContain('predicate');
    expect(payload).toContain('legalScoringPatterns');
    expect(payload).toContain(EXAMPLE_TRANSLATION_TOKEN);
  });

  it('the transition payload names the table a transition is played on', () => {
    const api: GameApiSurface = {
      projectDir: SYNTHETIC_PROJECT_DIR,
      testDir: join(SYNTHETIC_PROJECT_DIR, 'tests'),
      exportedSymbols: [{ name: 'upTowers', kind: 'function', module: 'src/rules/towers.ts', declaration: { text: 'export declare function upTowers(): void;' } }],
      referencedTypes: [],
    };
    const payload = buildExampleTranslationPayload(transitionSpec, api);
    expect(payload).toContain('table(game, { seats, data })');
    expect(payload).not.toContain('doAction');
    expect(payload).toContain('TRANSITION');
  });

  it('the payload contains ZERO substrings read from the project testDir — implemented structurally: every symbol module resolves under src/, never testDir', async () => {
    const fixtureDir = tempTree('bs-example-derivation-payload-');
    await writeFixtureProject(fixtureDir);
    const api = await collectGameApiSurface(fixtureDir);
    const payload = buildExampleTranslationPayload(predicateSpec, api);
    for (const symbol of api.exportedSymbols) {
      expect(symbol.module.startsWith('src/')).toBe(true);
    }
    expect(payload).not.toContain('tests/');
  });

  it('states the generated file\'s two-directory depth so a translator can compute a correct relative import prefix (178-11 finding)', () => {
    const api: GameApiSurface = {
      projectDir: SYNTHETIC_PROJECT_DIR,
      testDir: join(SYNTHETIC_PROJECT_DIR, 'tests'),
      exportedSymbols: [{ name: 'upTowers', kind: 'function', module: 'src/rules/towers.ts', declaration: { text: 'export declare function upTowers(): void;' } }],
      referencedTypes: [],
    };
    const payload = buildExampleTranslationPayload(transitionSpec, api);
    expect(payload).toContain('two nested directories below the project root');
    expect(payload).toContain('../../src/rules/index.js');
    expect(payload).not.toContain('tests/');
  });

  it('dispatches even when the supplied surface has no viable target — unexecutable is the model\'s verdict, never a payload-builder shortcut', () => {
    const emptyApi: GameApiSurface = {
      projectDir: SYNTHETIC_PROJECT_DIR,
      testDir: join(SYNTHETIC_PROJECT_DIR, 'tests'),
      exportedSymbols: [],
      referencedTypes: [],
    };
    const payload = buildExampleTranslationPayload(predicateSpec, emptyApi);
    expect(payload).toContain('unexecutable');
    expect(payload.length).toBeGreaterThan(0);
  });
});

describe('buildExampleTranslationPayload — the declaration budget (#1087)', () => {
  function symbol(name: string, length: number): GameApiSurface['exportedSymbols'][number] {
    return { name, kind: 'const', module: 'src/rules/big.ts', declaration: { text: 'x'.repeat(length) } };
  }

  it('counts an unavailable reason against the budget', () => {
    const api: GameApiSurface = {
      projectDir: SYNTHETIC_PROJECT_DIR,
      testDir: join(SYNTHETIC_PROJECT_DIR, 'tests'),
      exportedSymbols: [
        symbol('first', TRANSLATION_DECLARATION_BUDGET - 10),
        { name: 'second', kind: 'const', module: 'src/rules/big.ts', declaration: { unavailable: 'r'.repeat(50) } },
      ],
      referencedTypes: [],
    };

    const payload = buildExampleTranslationPayload(DECLARATIONS_SPEC, api);

    expect(payload).toMatch(/- second \(const, src\/rules\/big\.ts\)\n {4}declaration omitted: /);
    expect(payload).not.toContain('r'.repeat(50));
  });

  it('prints declarations in order until the budget is spent, then marks every later one omitted', () => {
    const api: GameApiSurface = {
      projectDir: SYNTHETIC_PROJECT_DIR,
      testDir: join(SYNTHETIC_PROJECT_DIR, 'tests'),
      exportedSymbols: [
        symbol('first', TRANSLATION_DECLARATION_BUDGET - 10),
        symbol('second', 20),
        symbol('third', 1),
      ],
      referencedTypes: [
        { name: 'Later', kind: 'type', module: 'src/rules/big.ts', exported: true, declaration: { text: 'type Later = 1;' } },
      ],
    };

    const payload = buildExampleTranslationPayload(DECLARATIONS_SPEC, api);

    expect(payload).toContain('x'.repeat(TRANSLATION_DECLARATION_BUDGET - 10));
    for (const name of ['second (const', 'third (const', 'Later (type']) {
      expect(payload).toMatch(new RegExp(`- ${name.replace('(', '\\(')}, src/rules/big\\.ts\\)\\n {4}declaration omitted: `));
    }
    expect(payload).not.toContain('type Later = 1;');
    expect(payload.length).toBeLessThan(TRANSLATION_DECLARATION_BUDGET + 10_000);
  });
});

describe('SC-3 — both pipeline sides derive from one module', () => {
  const CLI_PATH = fileURLToPath(new URL('../pipeline-cli.ts', import.meta.url));
  const REPLAY_PATH = fileURLToPath(new URL('./verify-example-replay.ts', import.meta.url));
  const EMIT_PATH = fileURLToPath(new URL('./example-test-emit.ts', import.meta.url));
  const RUN_PATH = fileURLToPath(new URL('./example-test-run.ts', import.meta.url));
  const SRC_DIR = fileURLToPath(new URL('../../', import.meta.url));

  const COMMAND_TO_HANDLER_MODULE: Record<string, string> = {
    'verify-example-replay': './commands/verify-example-replay.js',
    'verify-example-record': './commands/verify-example-replay.js',
    'verify-example-translate': './commands/verify-example-replay.js',
    'verify-example-emit': './commands/example-test-emit.js',
    'verify-example-run': './commands/example-test-run.js',
  };

  async function readAll(path: string): Promise<string> {
    return readFile(path, 'utf-8');
  }

  it(
    '(a) every verify-example-* command cited by build/test.md and verify-game.md is registered ' +
      "in pipeline-cli.ts, and each registration's handler module reaches example-derivation.ts, directly or " +
      'through verify-example-replay.ts (which test (b) pins to it) ' +
      '— fails the moment a skill cites a command that is never registered, or whose handler module ' +
      'stops importing example-derivation.ts',
    async () => {
      const [buildTestMd, verifyGameMd, cliSource, replaySource, emitSource, runSource] =
        await Promise.all([
          skillMarkdown('bs/build/test.md'),
          skillMarkdown('bs/verify-game.md'),
          readAll(CLI_PATH),
          readAll(REPLAY_PATH),
          readAll(EMIT_PATH),
          readAll(RUN_PATH),
        ]);

      const citedCommands = new Set(
        [...buildTestMd.matchAll(/verify-example-[a-z]+/g), ...verifyGameMd.matchAll(/verify-example-[a-z]+/g)].map(
          (m) => m[0],
        ),
      );
      expect([...citedCommands].sort()).toEqual(
        [
          'verify-example-emit',
          'verify-example-record',
          'verify-example-replay',
          'verify-example-run',
          'verify-example-translate',
        ].sort(),
      );

      const moduleSourceByPath: Record<string, string> = {
        './commands/verify-example-replay.js': replaySource,
        './commands/example-test-emit.js': emitSource,
        './commands/example-test-run.js': runSource,
      };

      for (const command of citedCommands) {
        expect(cliSource, `${command} must be registered via .command('${command}') in pipeline-cli.ts`).toContain(
          `.command('${command}')`,
        );
        const handlerModule = COMMAND_TO_HANDLER_MODULE[command];
        expect(handlerModule, `no known handler module mapping for ${command}`).toBeDefined();
        const handlerSource = moduleSourceByPath[handlerModule];
        expect(
          handlerSource.includes("from './example-derivation.js'") ||
            handlerSource.includes("from './verify-example-replay.js'"),
          `${command}'s handler module (${handlerModule}) must import from './example-derivation.js' ` +
            `or './verify-example-replay.js'`,
        ).toBe(true);
      }
    },
  );

  it(
    "(b) verify-example-replay.ts imports buildExampleExtractionPayload, buildExampleTranslationPayload, " +
      'AND collectGameApiSurface from example-derivation.js — the extraction half and the ' +
      'translation half, in one module — fails if either import is removed or re-pointed at a ' +
      'different module',
    async () => {
      const replaySource = await readAll(REPLAY_PATH);
      const importBlockMatch = replaySource.match(/from '\.\/example-derivation\.js';/);
      expect(importBlockMatch, 'verify-example-replay.ts must import from example-derivation.js').not.toBeNull();
      for (const symbol of [
        'buildExampleExtractionPayload',
        'buildExampleTranslationPayload',
        'collectGameApiSurface',
      ]) {
        expect(
          replaySource,
          `verify-example-replay.ts must import ${symbol} from example-derivation.js`,
        ).toMatch(new RegExp(`\\b${symbol}\\b[\\s\\S]{0,400}from '\\./example-derivation\\.js'`));
      }
    },
  );

  it(
    '(c) neither verify-example-replay.ts nor example-test-emit.ts declares its own build.*Payload ' +
      'or collect.*ApiSurface function — fails the moment either command module grows a second, ' +
      'locally-declared payload builder instead of importing the shared one',
    async () => {
      const [replaySource, emitSource] = await Promise.all([readAll(REPLAY_PATH), readAll(EMIT_PATH)]);
      const localDeclarationRe = /(?:export\s+)?(?:async\s+)?function\s+(build\w*Payload|collect\w*ApiSurface)\s*\(/;
      expect(replaySource.match(localDeclarationRe)).toBeNull();
      expect(emitSource.match(localDeclarationRe)).toBeNull();
    },
  );

  it(
    '(d) each of buildExampleExtractionPayload, buildExampleTranslationPayload, and ' +
      'collectGameApiSurface has exactly ONE `export function` declaration site under src/, and it ' +
      'is example-derivation.ts — fails the instant anyone copies the derivation logic into a ' +
      'second module, even if that second module also imports the original (duplication, not ' +
      'reuse, is what this assertion catches)',
    async () => {
      async function walk(dir: string): Promise<string[]> {
        const entries = await fs.readdir(dir, { withFileTypes: true });
        const files: string[] = [];
        for (const entry of entries) {
          if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
          const full = join(dir, entry.name);
          if (entry.isDirectory()) {
            files.push(...(await walk(full)));
          } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
            files.push(full);
          }
        }
        return files;
      }

      const allSrcFiles = await walk(SRC_DIR);
      const symbols = [
        'buildExampleExtractionPayload',
        'buildExampleTranslationPayload',
        'collectGameApiSurface',
      ];

      const sites = new Map(symbols.map((symbol) => [symbol, [] as string[]]));
      const patterns = symbols.map((symbol) => ({
        symbol,
        declRe: new RegExp(`export (?:async )?function ${symbol}\\s*\\(`),
      }));
      const sources = await Promise.all(
        allSrcFiles.map(async (file) => ({ file, source: await readFile(file, 'utf-8') })),
      );
      for (const { file, source } of sources) {
        for (const { symbol, declRe } of patterns) {
          if (declRe.test(source)) sites.get(symbol)!.push(file);
        }
      }

      for (const symbol of symbols) {
        const sitesFound = sites.get(symbol)!;
        expect(sitesFound, `${symbol} must have exactly one export-function declaration site`).toHaveLength(1);
        expect(sitesFound[0]).toContain('example-derivation.ts');
      }
    },
  );
});

describe('portableMessage', () => {
  it('makes a quoted path inside a POSIX project root project-relative', () => {
    expect(portableMessage(['/work/game'], `Cannot find module "/work/game/src/rules.ts".`)).toBe(
      'Cannot find module "src/rules.ts".',
    );
  });

  it('makes a quoted path inside a drive-letter project root project-relative (#1147)', () => {
    expect(portableMessage(['C:/work/game'], `Cannot find module "C:/work/game/src/rules.ts".`)).toBe(
      'Cannot find module "src/rules.ts".',
    );
  });

  it('hides a quoted drive-letter path outside the project the same way as a POSIX one (#1147)', () => {
    expect(portableMessage(['C:/work/game'], `Type from 'C:/Users/someone/lib/x.ts' and "/home/someone/lib/x.ts".`)).toBe(
      `Type from 'a module outside the project' and "a module outside the project".`,
    );
    expect(portableMessage(['C:/work/game'], `Type from "D:/cache/node_modules/pkg/index.d.ts".`)).toBe(
      'Type from "node_modules/pkg/index.d.ts".',
    );
  });
});

describe('resolveCitedSliceScope (#2079)', () => {
  const SLICE = [
    '# Gameplay',
    '',
    '## Order of Play',
    'Draw two cards.',
    '### Showing a Card',
    'Show one.',
    '',
    '## Upside-down Cards',
    'Turn it round.',
    '',
  ].join('\n');

  it('resolves chained §"Section" citations to heading line ranges, keeping nested subheadings inside', () => {
    const scope = resolveCitedSliceScope(
      ['Citations: rulebook/01-gameplay.md §"Order of Play" §"Upside-down Cards"'],
      'rulebook/01-gameplay.md',
      SLICE,
    );
    expect(scope).toEqual({
      wholeSlice: false,
      citations: ['§"Order of Play"', '§"Upside-down Cards"'],
      lineRanges: [
        { section: 'Order of Play', startLine: 3, endLine: 7 },
        { section: 'Upside-down Cards', startLine: 8, endLine: 10 },
      ],
      allCitationsResolved: true,
    });
  });

  it('resolves explicit :N and :N-M line ranges', () => {
    const scope = resolveCitedSliceScope(
      ['Source: rulebook/01-gameplay.md:4-6 and rulebook/01-gameplay.md:9'],
      'rulebook/01-gameplay.md',
      SLICE,
    );
    expect(scope).toEqual({
      wholeSlice: false,
      citations: [':4-6', ':9'],
      lineRanges: [
        { startLine: 4, endLine: 6 },
        { startLine: 9, endLine: 9 },
      ],
      allCitationsResolved: true,
    });
  });

  it('falls back to wholeSlice when cited without section or line qualifiers', () => {
    const scope = resolveCitedSliceScope(
      ['Cites rulebook/01-gameplay.md.'],
      'rulebook/01-gameplay.md',
      SLICE,
    );
    expect(scope).toEqual({
      wholeSlice: true,
      citations: [],
      lineRanges: [],
      allCitationsResolved: false,
    });
  });
});
