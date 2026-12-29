import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { trackedFiles } from './tracked-files.test-helper.mjs';

// Links this guard to the files it scans, so `--changed` runs it when one changes; nothing loads.
import.meta.glob(['/{src,docs,scripts,bin,planning}/**/*', '/*.{json,md,mjs,ts}', '/{LICENSE,.gitignore,.stylelintrc.cjs,.agent-policy.json}', '!/**/dist/**'], { query: '?raw' });

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// CLAUDE.md is the owner's to change. The rest record what past versions were called, and this file spells the old name to test for it.
const NOT_SCANNED = ['CLAUDE.md', '.fallow', 'docs/migration-guide.md', 'src/contract/engine-contract.json', 'scripts/no-old-package-name.test.mjs'];

// The package was called boardsmith until #2231. The commands, boardsmith.json, .boardsmith/ and the BoardSmith name itself stay.
const OLD_NAME = [
  // An import path, a lint rule or the prefix of either: boardsmith/ui, boardsmith\/ui in a pattern, 'boardsmith/'.
  /(?<![\w.@/\\-])boardsmith\\?\/(?=[\w.$*{'"`])/,
  // An installed copy, as one path, a pattern for one or the parts join takes.
  /node_modules[^\w.@]{1,6}boardsmith(?![\w-])/,
  // The bare name imported, mocked or resolved.
  /(?:\bfrom |\bimport |\b(?:import|require|mock|doMock|importActual|resolve)\()['"`]boardsmith['"`]/,
  // The name compared with, as a string or a whole pattern.
  /[=!]==? ?['"`]boardsmith['"`]/,
  /\^boardsmith(?!\\?\.|[\w:-])/,
  // The name in a manifest, or a dependency on it.
  /\bname['"]?: ?['"]boardsmith['"]/,
  /\bboardsmith['"]?: ?['"`](?:file:|link:|npm:|workspace:|[\^~*]|\d+\.)/,
  /ependencies\??\.boardsmith\b/,
  // The name given to npm, with or without a version, and the pack's file name.
  /\bnpm [\w-]+(?: -{1,2}[\w=-]+)* boardsmith(?![\w/-]|\.\w)/,
  /(?<![\w./@-])boardsmith@[\d^~$]/,
  /\bboardsmith-\d[\w.-]*\.tgz/,
];

const oldNamesIn = (text) =>
  text.split('\n').flatMap((line, index) => (OLD_NAME.some((pattern) => pattern.test(line)) ? [{ line: index + 1, text: line.trim().slice(0, 160) }] : []));

// Read here, where no test timeout applies.
const found = trackedFiles(['.', ...NOT_SCANNED.map((path) => `:(exclude)${path}`)])
  .flatMap((file) => oldNamesIn(readFileSync(join(ROOT, file), 'utf-8')).map(({ line, text }) => `${file}:${line}: ${text}`));

describe('the package is @boardsmith/engine everywhere (#2231)', () => {
  it('leaves its old name in no code, doc, scaffold, skill, lint rule or test', () => {
    expect(found, 'The package is @boardsmith/engine: write `@boardsmith/engine/stepped`, `node_modules/@boardsmith/engine` or `npm rebuild @boardsmith/engine`.').toEqual([]);
  });

  it.each([
    "import { table } from 'boardsmith/stepped/testing';",
    'Import `boardsmith/ui`.',
    "const RULE = 'boardsmith/no-network';",
    'expect(text).toMatch(/from `boardsmith\\/stepped`/);',
    '[`boardsmith/${name}`, level]',
    "m.ruleId?.startsWith('boardsmith/')",
    "if (pkg?.name === 'boardsmith') {",
    'onResolve({ filter: /^boardsmith(\\/.*)?$/ }',
    "it('resolves boardsmith/* from source')",
    'Read node_modules/boardsmith/docs/ui.md.',
    '`node_modules/boardsmith` is read-only',
    'toThrow(/node_modules[\\\\/]boardsmith[\\\\/]package/)',
    "join(dir, 'node_modules', 'boardsmith')",
    "import { Game } from 'boardsmith';",
    "vi.mock('boardsmith', () => ({}));",
    '"name": "boardsmith",',
    "JSON.stringify({ name: 'boardsmith' })",
    '"boardsmith": "file:../BoardSmith"',
    "const deps = { boardsmith: 'file:./vendor/pack.tgz' };",
    'pkg.dependencies.boardsmith',
    'pkg.devDependencies?.boardsmith',
    'Run npm rebuild boardsmith.',
    'npm install -g boardsmith',
    "execSync('npm ls -g --depth=0 boardsmith')",
    'boardsmith@1.0.0',
    'vendor/boardsmith-0.0.1-r700-abc.tgz',
  ])('refuses %s', (line) => expect(oldNamesIn(line)).toHaveLength(1));

  it.each([
    "import { table } from '@boardsmith/engine/stepped/testing';",
    'node_modules/@boardsmith/engine/docs/ui.md',
    "join(dir, 'node_modules', '@boardsmith/engine')",
    '"@boardsmith/engine": "file:../BoardSmith"',
    '"boardsmith": "./bin/boardsmith.js",',
    'npx --no-install boardsmith-pipeline chunk-check',
    'Run `npm install`, then boardsmith dev.',
    'node_modules/.bin/boardsmith',
    'boardsmith.json and .boardsmith/scratch/probe.mjs',
    "'/__boardsmith/realtime'",
    'vendor/boardsmith-engine-0.0.1.tgz',
    '.toThrow(/^boardsmith\\.json has a problem/)',
  ])('allows %s', (line) => expect(oldNamesIn(line)).toEqual([]));
});
