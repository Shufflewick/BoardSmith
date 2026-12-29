import { describe, expect, it } from 'vitest';
import { gameBlockFiles, parseMarkedBlocks, unmarkedFileBlocks } from './doc-typecheck-blocks.test-helper.js';

const block = (marker: string, code = 'export {};\n') => `${marker}\n\`\`\`typescript\n${code}\`\`\`\n`;

describe('the doc typecheck markers (#511)', () => {
  it('reads a known kind and its path', () => {
    expect(parseMarkedBlocks('docs/a.md', block('<!-- typecheck: game src/a.ts -->'), 'game')).toEqual([
      { doc: 'docs/a', path: 'src/a.ts', code: 'export {};\n' },
    ]);
  });

  it('reads a marked block from a doc saved with CRLF line endings (#808)', () => {
    const text = block('<!-- typecheck: game src/a.ts -->').replaceAll('\n', '\r\n');
    expect(parseMarkedBlocks('docs/a.md', text, 'game')).toEqual([
      { doc: 'docs/a', path: 'src/a.ts', code: 'export {};\r\n' },
    ]);
  });

  it('refuses a kind no gate compiles, naming the doc and the known kinds', () => {
    expect(() => parseMarkedBlocks('docs/a.md', block('<!-- typecheck: gmae src/a.ts -->'), 'game')).toThrow(
      /docs\/a\.md marks a block "gmae".*"game"/,
    );
  });

  it('compiles a board as game code beside the rules it imports, and refuses any other kind of file', () => {
    const text = block('<!-- typecheck: game src/ui/Board.vue -->') + block('<!-- typecheck: game src/notes.md -->');
    const blocks = parseMarkedBlocks('docs/a.md', text, 'game');
    expect(() => gameBlockFiles(blocks)).toThrow(/docs\/a\.md marks "src\/notes\.md".*\.ts or \.vue/);
    expect([...gameBlockFiles(blocks.slice(0, 1)).keys()]).toEqual(['docs/a/src/ui/Board.vue']);
  });

  it('refuses two game blocks with one path in one doc', () => {
    const text = block('<!-- typecheck: game src/a.ts -->') + block('<!-- typecheck: game src/a.ts -->');
    expect(() => gameBlockFiles(parseMarkedBlocks('docs/a.md', text, 'game'))).toThrow(
      /docs\/a\.md marks two blocks "src\/a\.ts"/,
    );
  });
});

describe('every doc block that shows its imports is compiled (#1050)', () => {
  const fence = (lang: string, code: string) => `\`\`\`${lang}\n${code}\`\`\`\n`;

  it('reports a ts block that opens with an import, or a vue block that opens with its script, by line', () => {
    const text =
      'Intro\n' +
      fence('typescript', "import { Game } from '@boardsmith/engine';\n") +
      fence('ts', "// src/rules/game.ts\n\nimport { Game } from '@boardsmith/engine';\n") +
      fence('vue', '<script setup lang="ts">\n</script>\n') +
      fence('vue', '<!-- src/ui/App.vue -->\n<script setup lang="ts">\n</script>\n');
    expect(unmarkedFileBlocks(text)).toEqual([2, 5, 10, 14]);
  });

  it('reports a block whose import or script follows other lines: template, indented //, multi-line comments', () => {
    const text =
      fence('vue', '<template>\n  <GameShell />\n</template>\n\n<script setup lang="ts">\n</script>\n') +
      fence('ts', "  // src/rules/game.ts\nimport { Game } from '@boardsmith/engine';\n") +
      fence('ts', "/*\n * src/rules/game.ts\n */\nimport { Game } from '@boardsmith/engine';\n") +
      fence('vue', '<!--\n  src/ui/App.vue\n-->\n<script setup lang="ts">\n</script>\n');
    expect(unmarkedFileBlocks(text)).toEqual([1, 9, 13, 19]);
  });

  it('passes a marked block, a fragment without imports, a template-only vue block and other languages', () => {
    const text =
      "<!-- typecheck: game src/a.ts -->\n" +
      fence('typescript', "import { Game } from '@boardsmith/engine';\n") +
      fence('typescript', 'game.players.length;\n') +
      fence('vue', '<template><div /></template>\n') +
      fence('bash', 'import x\n');
    expect(unmarkedFileBlocks(text)).toEqual([]);
  });

  it('finds none in docs/*.md and docs/api/*.md', () => {
    const docs = import.meta.glob<string>(['/docs/*.md', '/docs/api/*.md'], { query: '?raw', eager: true, import: 'default' });
    const unmarked = Object.entries(docs).flatMap(([path, text]) =>
      unmarkedFileBlocks(text).map((line) => `${path.slice(1)}:${line}`),
    );
    expect(
      unmarked,
      'These blocks show their imports, so an author copies them as a file, but nothing compiles them. Mark each ' +
        'with "<!-- typecheck: game <path> -->" (a .ts or .vue path in the game) on the line ' +
        'above its fence and make it compile, or cut it to a fragment without imports (docs/typecheck.md).',
    ).toEqual([]);
  });
});
