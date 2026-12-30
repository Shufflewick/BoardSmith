import { describe, it, expect, beforeEach } from 'vitest';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { DESIGN_DIR } from '../lib/project-paths.js';
import { gameTsConfig } from '../lib/game-tsconfig.test-helper.js';
import { buildExampleExtractionPayload } from './example-derivation.js';
import {
  readExampleReplayVerdicts,
  verifyExampleRecordCommand,
  verifyExampleTranslateCommand,
} from './verify-example-replay.js';
import { verifyExampleEmitCommand } from './example-test-emit.js';
import { verifyExampleRunCommand } from './example-test-run.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { linkGameModules } from '../../testing/installed-modules.test-helper.js';
import { skillMarkdown } from '../slash-command/skill-markdown.test-helper.js';


const SLICE_PATH = 'rulebook/02-towers.md';
const SLICE_TEXT = [
  'p.2, Attack Examples:',
  '"Example: your Towers are UP, DOWN, DOWN and you are attacked."',
  '"After the attack your Towers are DOWN, DOWN, DOWN."',
  '',
  'p.3, Sets and Runs:',
  '"Set: three or more cards of one number. example: 4, 4, 4"',
  '"Run: three or more cards whose numbers follow on. example: 4, 5, 6"',
  'Visual (p.3): The Run example is drawn as a white 7, an orange 8, and a white 9.',
  '',
].join('\n');

const RULES_SOURCE = [
  "import { defineSchema, perSeat, rulesFor, value } from '@boardsmith/engine/stepped';",
  '',
  "export type Tower = 'UP' | 'DOWN';",
  '',
  'const schema = defineSchema({',
  '  towers: perSeat(value<Tower[]>()),',
  '  turn: value<number>(),',
  '});',
  '',
  'const rules = rulesFor(schema);',
  '',
  "// An attack knocks down the other seat's first UP Tower.",
  'const attack = rules',
  "  .move({ label: 'Attack', who: (state) => state.turn })",
  '  .apply(({ draft, seat, end }) => {',
  '    const target = draft.towers[3 - seat]!;',
  "    const first = target.indexOf('UP');",
  "    draft.towers[3 - seat] = target.map((tower, index) => (index === first ? 'DOWN' : tower));",
  '    draft.turn = 3 - seat;',
  "    if (!draft.towers[3 - seat]!.includes('UP')) end({ winners: [seat] });",
  '  });',
  '',
  'export const game = rules.game({',
  "  name: 'Towers',",
  '  players: { min: 2, max: 2 },',
  "  setup: ({ perSeat: eachSeat }) => ({ towers: eachSeat(() => ['UP', 'UP', 'UP']), turn: 1 }),",
  '  moves: { attack },',
  '});',
  '',
].join('\n');

function fencedBlocks(contract: string, heading: string, language: string): string[] {
  const text = skillMarkdown(`bs/verify/${contract}`);
  const start = text.indexOf(`\n## ${heading}\n`);
  if (start === -1) throw new Error(`${contract} has no "## ${heading}" section.`);
  const rest = text.slice(start + heading.length + 5);
  const end = rest.search(/\n## /);
  const section = end === -1 ? rest : rest.slice(0, end);
  const blocks = [...section.matchAll(new RegExp('```' + language + '\\n([\\s\\S]*?)\\n```', 'g'))].map(
    (m) => m[1],
  );
  if (blocks.length === 0) {
    throw new Error(`${contract}'s "## ${heading}" section has no \`\`\`${language} block.`);
  }
  return blocks;
}

describe('the worked-example contracts feed the commands they go to (#319)', () => {
  let dir: string;
  let project: string;

  beforeEach(async () => {
    dir = tempTree('bs-example-contracts-');
    project = join(dir, 'project');
    await fs.mkdir(join(project, DESIGN_DIR, 'rulebook'), { recursive: true });
    await fs.writeFile(join(project, DESIGN_DIR, SLICE_PATH), SLICE_TEXT);
    await fs.mkdir(join(project, DESIGN_DIR, 'chunks', 'towers'), { recursive: true });
    await fs.writeFile(
      join(project, DESIGN_DIR, 'chunks', 'towers', 'CHUNK.md'),
      `# towers\n\n## Verified Against\n\nCites ${SLICE_PATH}.\n`,
    );
    await fs.mkdir(join(project, 'src', 'rules'), { recursive: true });
    await fs.writeFile(join(project, 'tsconfig.json'), gameTsConfig());
    await fs.writeFile(join(project, 'src', 'rules', 'index.ts'), RULES_SOURCE);
    linkGameModules(project);
  });

  it("extract-example.md's example payload is what verify-example-replay dispatches for the example slice", () => {
    const [documented] = fencedBlocks('extract-example.md', 'Example', 'text');
    expect(documented).toBe(buildExampleExtractionPayload({ path: SLICE_PATH, text: SLICE_TEXT }).payload);
  });

  it('carries both contracts\' documented returns through translate, record, emit and run', async () => {
    const [extractorReturn] = fencedBlocks('extract-example.md', 'Example', 'json');
    const extractionPath = join(dir, 'extraction.json');
    await fs.writeFile(extractionPath, extractorReturn);

    const translate = await verifyExampleTranslateCommand({
      project,
      slicePath: SLICE_PATH,
      extraction: extractionPath,
    });
    expect(translate.payloads.map((p) => [p.lineNumber, p.kind])).toEqual([
      [2, 'transition'],
      [6, 'predicate'],
    ]);
    expect(translate.notTranslated.map((n) => n.lineNumber)).toEqual([7]);

    const translatorReturns = fencedBlocks('translate-example.md', 'Example', 'json');
    expect(translatorReturns).toHaveLength(translate.payloads.length);
    const translations: Record<string, unknown> = {};
    translate.payloads.forEach((p, i) => {
      translations[p.exampleId] = JSON.parse(translatorReturns[i]);
    });
    const translationsPath = join(dir, 'translations.json');
    await fs.writeFile(translationsPath, JSON.stringify(translations, null, 2));

    const recorded = await verifyExampleRecordCommand({
      project,
      slicePath: SLICE_PATH,
      extraction: extractionPath,
      translations: translationsPath,
    });
    expect(recorded.records.map((r) => [r.lineNumber, r.verdict])).toEqual([
      [2, 'not-run'],
      [6, 'unexecutable'],
      [7, 'example-inconsistent'],
    ]);

    const emitted = await verifyExampleEmitCommand({ project, chunk: 'towers' });
    expect(emitted.testBlockCount).toBe(1);

    const run = await verifyExampleRunCommand({ project, chunk: 'towers' });
    expect(run.records.map((r) => [r.lineNumber, r.verdict])).toEqual([[2, 'agrees']]);

    const ledger = await readExampleReplayVerdicts(project);
    const byLine = [...ledger].sort((a, b) => a.lineNumber - b.lineNumber);
    expect(byLine.map((r) => [r.lineNumber, r.verdict])).toEqual([
      [2, 'agrees'],
      [6, 'unexecutable'],
      [7, 'example-inconsistent'],
    ]);
  }, 60_000);
});
