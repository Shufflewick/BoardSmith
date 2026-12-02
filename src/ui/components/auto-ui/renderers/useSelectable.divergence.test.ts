import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { join, dirname } from 'path';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes; nothing loads (#1504).
import.meta.glob('/src/ui/components/auto-ui/renderers/*.vue');

const RENDERERS_DIR = dirname(fileURLToPath(import.meta.url));

const RENDERER_FILES = [
  'CardRenderer.vue',
  'PieceRenderer.vue',
  'DeckRenderer.vue',
  'HandRenderer.vue',
  'SpaceRenderer.vue',
  'DieRenderer.vue',
  'GridBoardRenderer.vue',
  'HexBoardRenderer.vue',
] as const;

const FORBIDDEN_PATTERNS: Array<{ name: string; pattern: RegExp }> = [
  {
    name: 'function handleClick',
    pattern: /function handleClick\b/,
  },
  {
    name: 'handleCellClick identifier',
    pattern: /\bhandleCellClick\b/,
  },
  {
    name: 'handleHexClick identifier',
    pattern: /\bhandleHexClick\b/,
  },
  {
    name: '@click bound directly to triggerElementSelect',
    pattern: /@click(?:\.[\w]+)*="[^"]*triggerElementSelect/,
  },
];

describe('useSelectable divergence guard — renderer source scan', () => {
  for (const filename of RENDERER_FILES) {
    const filepath = join(RENDERERS_DIR, filename);

    it(`${filename}: no forbidden handlers; imports useSelectable, useSelectableGrid or useBoardCells`, () => {
      let source: string;
      try {
        source = readFileSync(filepath, 'utf8');
      } catch (err) {
        throw new Error(
          `Cannot read renderer source for divergence scan: ${filepath}\n` +
          `Ensure the file exists and all A11Y-01 migration plans (101-02/03/04) have run.\n` +
          `Original error: ${String(err)}`,
        );
      }

      for (const { name, pattern } of FORBIDDEN_PATTERNS) {
        const match = source.match(pattern);
        expect(
          match,
          `${filename}: found forbidden token "${name}" — ` +
          `re-adding per-renderer selection wiring breaks the A11Y-01 invariant. ` +
          `Use useSelectable / useSelectableGrid instead. Matched: "${match?.[0]}"`,
        ).toBeNull();
      }

      // An import, not a mention: a comment naming the composable does not wire anything.
      const importsComposable = /import\s*\{[^}]*\b(?:useSelectable|useSelectableGrid|useBoardCells)\b[^}]*\}\s*from/.test(source);
      expect(
        importsComposable,
        `${filename}: missing import of useSelectable, useSelectableGrid or useBoardCells. ` +
        `Every interactive renderer must wire click+keydown through the shared A11Y-01 composable.`,
      ).toBe(true);
    });
  }
});
