import { DESIGN_DIR } from '../lib/project-paths.js';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parse as parseTypeScript } from '@typescript-eslint/parser';
import {
  generatedTestFilePath,
  scanGeneratedTestCode,
  verifyExampleEmitCommand,
  GENERATED_TEST_SANDBOX_RULES,
} from './example-test-emit.js';
import {
  createExampleReplayRecord,
  recordExampleReplayVerdicts,
  exampleReplayLedgerPath,
  type ExampleTranslation,
} from './verify-example-replay.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { INSTALLED_MODULES, VITEST_SCRIPT } from '../../testing/installed-modules.test-helper.js';

const execFileAsync = promisify(execFile);

// A real vitest process can pass the 5s default on a loaded machine (#340). A hang guard, not a budget.
vi.setConfig({ testTimeout: 60_000 });

async function runVitestIn(project: string): Promise<string> {
  await fs.symlink(INSTALLED_MODULES, join(project, 'node_modules'), 'dir');
  const { stdout } = await execFileAsync(process.execPath, [VITEST_SCRIPT, 'run'], {
    cwd: project,
  });
  return stdout;
}

async function mkProject(dir: string, opts: { chunkSlug: string; slicePath: string; sliceText: string }) {
  const project = join(dir, 'project');
  const sliceName = opts.slicePath.slice('rulebook/'.length);
  await fs.mkdir(join(project, DESIGN_DIR, 'rulebook'), { recursive: true });
  await fs.writeFile(join(project, DESIGN_DIR, 'rulebook', sliceName), opts.sliceText);
  await fs.mkdir(join(project, DESIGN_DIR, 'chunks', opts.chunkSlug), { recursive: true });
  await fs.writeFile(
    join(project, DESIGN_DIR, 'chunks', opts.chunkSlug, 'CHUNK.md'),
    `# ${opts.chunkSlug}\n\n## Verified Against\n\nCites ${opts.slicePath}.\n`,
  );
  return project;
}

function translatedRecord(
  lineNumber: number,
  translation: Partial<ExampleTranslation> = {},
  overrides: Partial<Parameters<typeof createExampleReplayRecord>[0]> = {},
) {
  return createExampleReplayRecord({
    exampleId: `rulebook/02-towers.md:${lineNumber}`,
    slicePath: 'rulebook/02-towers.md',
    lineNumber,
    kind: 'transition',
    verdict: 'not-run',
    reason: 'Translated into a test that has not been run yet.',
    expected: 'Tower turns DOWN.',
    provenance: 'quote-verified',
    lineText: 'If you are attacked while your Tower is UP, it turns DOWN.',
    translation: {
      pageCitation: 'p.2, Attack Examples',
      sourceText: 'If you are attacked while your Tower is UP, it turns DOWN.',
      testCode:
        "it('an UP Tower turns DOWN when attacked', () => {\n  expect(true).toBe(true);\n});",
      imports: [],
      ...translation,
    },
    ...overrides,
  });
}

describe('generatedTestFilePath', () => {
  it('resolves to tests/examples/<chunkSlug>.examples.test.ts under projectDir', () => {
    expect(generatedTestFilePath('/proj', 'my-chunk')).toBe(
      resolve('/proj/tests/examples/my-chunk.examples.test.ts'),
    );
  });

  it('rejects a slug containing a path separator', () => {
    expect(() => generatedTestFilePath('/proj', '../evil')).toThrow(/path separator|\.\./);
    expect(() => generatedTestFilePath('/proj', 'a/b')).toThrow(/path separator/);
    expect(() => generatedTestFilePath('/proj', '..')).toThrow(/path separator|\.\./);
  });

  it('rejects an empty slug', () => {
    expect(() => generatedTestFilePath('/proj', '')).toThrow();
  });
});

describe('scanGeneratedTestCode', () => {
  it('reports GENERATED_TEST_SANDBOX_RULES violations (e.g. fetch)', () => {
    const violations = scanGeneratedTestCode(
      'export function go() { return fetch("/x"); }',
      'tests/examples/foo.examples.test.ts',
    );
    expect(violations.some((v) => v.ruleId === '@boardsmith/engine/no-network')).toBe(true);
  });

  it('does NOT report a rule excluded from GENERATED_TEST_SANDBOX_RULES (fs import)', () => {
    expect(GENERATED_TEST_SANDBOX_RULES).not.toContain('@boardsmith/engine/no-filesystem');
    const violations = scanGeneratedTestCode(
      "import fs from 'node:fs';\nexport const x = fs;",
      'tests/examples/foo.examples.test.ts',
    );
    expect(violations.some((v) => v.ruleId === '@boardsmith/engine/no-filesystem')).toBe(false);
  });

  it('does NOT report a rule excluded from GENERATED_TEST_SANDBOX_RULES (Math.random)', () => {
    expect(GENERATED_TEST_SANDBOX_RULES).not.toContain('@boardsmith/engine/no-nondeterministic');
    const violations = scanGeneratedTestCode(
      'export const x = Math.random();',
      'tests/examples/foo.examples.test.ts',
    );
    expect(violations.some((v) => v.ruleId === '@boardsmith/engine/no-nondeterministic')).toBe(false);
  });
});

describe('verifyExampleEmitCommand', () => {
  let dir: string;

  beforeEach(async () => {
    dir = tempTree('bs-example-emit-');
  });

  it('throws when --chunk is missing', async () => {
    await expect(verifyExampleEmitCommand({ project: dir })).rejects.toThrow('--chunk');
  });

  it('rejects a --chunk that resolves outside the chunks directory', async () => {
    await expect(
      verifyExampleEmitCommand({ project: dir, chunk: '../evil' }),
    ).rejects.toThrow(/resolves outside/);
  });

  it('emits a named exemption file for a chunk with zero recorded worked examples', async () => {
    const project = await mkProject(dir, {
      chunkSlug: 'chunk-a',
      slicePath: 'rulebook/02-towers.md',
      sliceText: 'No worked examples in this slice.\n',
    });

    const result = await verifyExampleEmitCommand({ project, chunk: 'chunk-a' });
    expect(result.chunkExempt).toBe(true);
    expect(result.emittedCount).toBe(0);

    const bytes = await fs.readFile(result.testFilePath, 'utf-8');
    expect(bytes).toContain('chunk-a');
    expect(bytes).toContain('no worked examples');
    expect(bytes).not.toContain('it.skip');
  });

  it('a zero-example exemption file is real, runnable, PASSING vitest — proven by running it', async () => {
    const project = await mkProject(dir, {
      chunkSlug: 'chunk-vitest',
      slicePath: 'rulebook/02-towers.md',
      sliceText: 'No worked examples in this slice.\n',
    });
    await verifyExampleEmitCommand({ project, chunk: 'chunk-vitest' });

    expect(await runVitestIn(project)).toMatch(/1 passed|1 test/i);
  });

  it('emits one file per chunk; regenerating chunk A never touches chunk B (D-08)', async () => {
    const project = join(dir, 'project');
    await fs.mkdir(join(project, DESIGN_DIR, 'rulebook'), { recursive: true });
    await fs.writeFile(join(project, DESIGN_DIR, 'rulebook', '01-a.md'), 'Slice A, no examples.\n');
    await fs.writeFile(join(project, DESIGN_DIR, 'rulebook', '01-b.md'), 'Slice B, no examples.\n');
    for (const slug of ['chunk-a', 'chunk-b']) {
      await fs.mkdir(join(project, DESIGN_DIR, 'chunks', slug), { recursive: true });
    }
    await fs.writeFile(
      join(project, DESIGN_DIR, 'chunks', 'chunk-a', 'CHUNK.md'),
      '# chunk-a\n\n## Verified Against\n\nCites rulebook/01-a.md.\n',
    );
    await fs.writeFile(
      join(project, DESIGN_DIR, 'chunks', 'chunk-b', 'CHUNK.md'),
      '# chunk-b\n\n## Verified Against\n\nCites rulebook/01-b.md.\n',
    );

    const resultA1 = await verifyExampleEmitCommand({ project, chunk: 'chunk-a' });
    const bytesA1 = await fs.readFile(resultA1.testFilePath, 'utf-8');

    const resultB = await verifyExampleEmitCommand({ project, chunk: 'chunk-b' });
    expect(resultB.testFilePath).not.toBe(resultA1.testFilePath);

    const bytesA2 = await fs.readFile(resultA1.testFilePath, 'utf-8');
    expect(bytesA2).toBe(bytesA1);
  });

  it('emitting the same chunk twice with the same inputs is byte-identical (idempotent)', async () => {
    const project = await mkProject(dir, {
      chunkSlug: 'chunk-idem',
      slicePath: 'rulebook/02-towers.md',
      sliceText: 'No worked examples.\n',
    });

    const result1 = await verifyExampleEmitCommand({ project, chunk: 'chunk-idem' });
    const bytes1 = await fs.readFile(result1.testFilePath, 'utf-8');

    const result2 = await verifyExampleEmitCommand({ project, chunk: 'chunk-idem' });
    const bytes2 = await fs.readFile(result2.testFilePath, 'utf-8');

    expect(bytes2).toBe(bytes1);
  });

  it('emits a real runnable test for a translated example, citing slicePath/lineNumber/pageCitation/sourceText', async () => {
    const project = await mkProject(dir, {
      chunkSlug: 'chunk-attack',
      slicePath: 'rulebook/02-towers.md',
      sliceText: 'p.2, Attack Examples:\nIf you are attacked while your Tower is UP, it turns DOWN.\n',
    });
    await recordExampleReplayVerdicts(project, [translatedRecord(2)]);

    const result = await verifyExampleEmitCommand({ project, chunk: 'chunk-attack' });
    expect(result.emittedCount).toBe(1);

    const bytes = await fs.readFile(result.testFilePath, 'utf-8');
    expect(bytes).toContain('rulebook/02-towers.md:2');
    expect(bytes).toContain('p.2, Attack Examples');
    expect(bytes).toContain('If you are attacked while your Tower is UP, it turns DOWN.');
    expect(bytes).toContain('an UP Tower turns DOWN when attacked');
    expect(bytes).toContain("  describe('rulebook/02-towers.md:2', () => {");
    expect(bytes).toContain(
      "  describe('rulebook/02-towers.md:2', () => {\n    beforeEach(() => {\n      expect.hasAssertions();\n    });\n",
    );
  });

  it.each(['not-run', 'agrees', 'disagrees'])(
    'emits the stored test of a %s record, so re-emitting after a run reproduces the same file',
    async (verdict) => {
      const project = await mkProject(dir, {
        chunkSlug: 'chunk-any-verdict',
        slicePath: 'rulebook/02-towers.md',
        sliceText: 'p.2, Attack Examples:\nIf you are attacked while your Tower is UP, it turns DOWN.\n',
      });
      await recordExampleReplayVerdicts(project, [
        translatedRecord(2, {}, { verdict, observed: verdict === 'disagrees' ? 'Y' : '' }),
      ]);

      const result = await verifyExampleEmitCommand({ project, chunk: 'chunk-any-verdict' });
      expect(result.emittedCount).toBe(1);
      expect(result.testBlockCount).toBe(1);
    },
  );

  it('hoists translated imports to file scope, deduplicated across examples, and the emitted file actually executes them (178-11 fix)', async () => {
    const project = await mkProject(dir, {
      chunkSlug: 'chunk-imports',
      slicePath: 'rulebook/02-towers.md',
      sliceText:
        'p.2, Attack Examples:\nIf you are attacked while your Tower is UP, it turns DOWN.\n' +
        'p.2, Attack Examples:\nA second example, also about Towers.\n',
    });
    await recordExampleReplayVerdicts(project, [
      translatedRecord(2, {
        testCode: "it('asserts strictly using the shared import', () => {\n  expect(strictEqual(1 + 1, 2)).toBeUndefined();\n});",
        imports: ["import { strictEqual } from 'node:assert';"],
      }),
      translatedRecord(
        4,
        {
          sourceText: 'A second example, also about Towers.',
          testCode:
            "it('uses a second, distinct import', () => {\n  expect(strictEqual(basename('/a/b.ts'), 'b.ts')).toBeUndefined();\n});",
          imports: [
            "import { strictEqual } from 'node:assert';",
            "import { basename } from 'node:path';",
          ],
        },
        { lineText: 'A second example, also about Towers.' },
      ),
    ]);

    const result = await verifyExampleEmitCommand({ project, chunk: 'chunk-imports' });
    expect(result.emittedCount).toBe(2);

    const bytes = await fs.readFile(result.testFilePath, 'utf-8');
    expect(bytes.match(/import \{ strictEqual \} from 'node:assert';/g)?.length).toBe(1);
    expect(bytes).toContain("import { basename } from 'node:path';");
    expect(bytes).not.toMatch(/^[ \t]+import /m);

    expect(await runVitestIn(project)).toMatch(/2 passed|2 tests/i);
  });

  it('merges overlapping named imports from one module into one statement, so the emitted file runs without a duplicate identifier (#2088)', async () => {
    const project = await mkProject(dir, {
      chunkSlug: 'chunk-overlap',
      slicePath: 'rulebook/02-towers.md',
      sliceText:
        'p.2, Attack Examples:\nIf you are attacked while your Tower is UP, it turns DOWN.\n' +
        'p.2, Attack Examples:\nA second example, also about Towers.\n',
    });
    await recordExampleReplayVerdicts(project, [
      translatedRecord(2, {
        testCode:
          "it('uses both names', () => {\n  expect(deepStrictEqual([1], [1])).toBeUndefined();\n  expect(strictEqual(1, 1)).toBeUndefined();\n});",
        imports: ["import { strictEqual, deepStrictEqual } from 'node:assert';"],
      }),
      translatedRecord(
        4,
        {
          sourceText: 'A second example, also about Towers.',
          testCode: "it('uses one name', () => {\n  expect(strictEqual(2, 2)).toBeUndefined();\n});",
          imports: ["import { strictEqual } from 'node:assert';", "import type { AssertionError } from 'node:assert';"],
        },
        { lineText: 'A second example, also about Towers.' },
      ),
    ]);

    const result = await verifyExampleEmitCommand({ project, chunk: 'chunk-overlap' });
    const bytes = await fs.readFile(result.testFilePath, 'utf-8');
    expect(bytes.match(/^import .* from 'node:assert';$/gm)).toEqual([
      "import { type AssertionError, deepStrictEqual, strictEqual } from 'node:assert';",
    ]);

    expect(await runVitestIn(project)).toMatch(/2 passed|2 tests/i);
  });

  async function hoistedImportLines(slug: string, imports: string[][]): Promise<string[]> {
    const project = await mkProject(dir, {
      chunkSlug: slug,
      slicePath: 'rulebook/02-towers.md',
      sliceText: imports.map(() => 'p.2, Attack Examples:\nIf you are attacked while your Tower is UP, it turns DOWN.\n').join(''),
    });
    await recordExampleReplayVerdicts(project, imports.map((list, i) => translatedRecord(2 * i + 2, { imports: list })));
    const result = await verifyExampleEmitCommand({ project, chunk: slug });
    const bytes = await fs.readFile(result.testFilePath, 'utf-8');
    return bytes.split('\n').filter((line) => line.startsWith('import ') && !line.includes("'vitest'"));
  }

  it('binds each name from a module once, whatever quotes, spacing, default or type forms the examples used (#2088)', async () => {
    expect(
      await hoistedImportLines('chunk-binding-forms', [
        ["import assert, { strictEqual } from 'node:assert';", "import type { Foo } from 'm';", "import { type Bar } from 'm';"],
        ['import { strictEqual } from "node:assert";', "import { Foo, a  as  b } from 'm';", "import type { Bar } from 'm';"],
        ["import assert from 'node:assert';", "import { a as b } from 'm';"],
      ]),
    ).toEqual([
      "import assert from 'node:assert';",
      "import { strictEqual } from 'node:assert';",
      "import { type Bar, Foo, a as b } from 'm';",
    ]);
  });

  it('keeps a statement it cannot merge exactly as written (#2088)', async () => {
    const kept = [
      "import data from './data.json' with { type: 'json' };",
      "import fs = require('node:fs');",
      "import './setup.js';",
    ];
    expect(await hoistedImportLines('chunk-verbatim-imports', [kept, kept])).toEqual([...kept].sort());
  });

  it('rejects a malformed translated import statement, naming the entry; writes nothing', async () => {
    const project = await mkProject(dir, {
      chunkSlug: 'chunk-bad-import',
      slicePath: 'rulebook/02-towers.md',
      sliceText: 'p.2, Attack Examples:\nIf you are attacked while your Tower is UP, it turns DOWN.\n',
    });
    await recordExampleReplayVerdicts(project, [
      translatedRecord(2, { imports: ["import { x } from 'y'; process.exit(1);"] }),
    ]);

    await expect(
      verifyExampleEmitCommand({ project, chunk: 'chunk-bad-import' }),
    ).rejects.toThrow(/not a single well-formed "import ... ;" statement/);

    await expect(fs.access(generatedTestFilePath(project, 'chunk-bad-import'))).rejects.toThrow();
  });

  it('rejects translated code violating GENERATED_TEST_SANDBOX_RULES, naming the rule; writes nothing', async () => {
    const project = await mkProject(dir, {
      chunkSlug: 'chunk-net',
      slicePath: 'rulebook/02-towers.md',
      sliceText: 'p.2, Attack Examples:\nIf you are attacked while your Tower is UP, it turns DOWN.\n',
    });
    await recordExampleReplayVerdicts(project, [
      translatedRecord(2, { testCode: "it('bad', async () => { await fetch('/x'); });" }),
    ]);

    await expect(
      verifyExampleEmitCommand({ project, chunk: 'chunk-net' }),
    ).rejects.toThrow('@boardsmith/engine/no-network');

    await expect(
      fs.access(join(project, 'tests', 'examples', 'chunk-net.examples.test.ts')),
    ).rejects.toThrow();
  });

  it('rejects translated code with no top-level it()/test(), naming the example; writes nothing (B19)', async () => {
    const project = await mkProject(dir, {
      chunkSlug: 'chunk-bare',
      slicePath: 'rulebook/02-towers.md',
      sliceText: 'p.2, Attack Examples:\nIf you are attacked while your Tower is UP, it turns DOWN.\n',
    });
    await recordExampleReplayVerdicts(project, [
      translatedRecord(2, { testCode: "const state = 'UP';\nexpect(state).toBe('UP');" }),
    ]);

    await expect(
      verifyExampleEmitCommand({ project, chunk: 'chunk-bare' }),
    ).rejects.toThrow(/rulebook\/02-towers\.md:2/);
    await expect(
      verifyExampleEmitCommand({ project, chunk: 'chunk-bare' }),
    ).rejects.toThrow(/declares no top-level `it\(\.\.\.\)` or `test\(\.\.\.\)` block/);

    await expect(fs.access(generatedTestFilePath(project, 'chunk-bare'))).rejects.toThrow();
  });

  it('rejects a translated snippet that does not parse, naming the example; writes nothing', async () => {
    const project = await mkProject(dir, {
      chunkSlug: 'chunk-unparseable',
      slicePath: 'rulebook/02-towers.md',
      sliceText: 'p.2, Attack Examples:\nIf you are attacked while your Tower is UP, it turns DOWN.\n',
    });
    await recordExampleReplayVerdicts(project, [
      translatedRecord(2, { testCode: "it('never closes its brace', () => {\n  expect(true).toBe(true);" }),
    ]);

    await expect(
      verifyExampleEmitCommand({ project, chunk: 'chunk-unparseable' }),
    ).rejects.toThrow(/rulebook\/02-towers\.md:2.*does not parse as TypeScript/s);

    await expect(fs.access(generatedTestFilePath(project, 'chunk-unparseable'))).rejects.toThrow();
  });

  it('every emitted file vitest is asked to run declares at least one test, and testBlockCount is that number (B19)', async () => {
    const project = await mkProject(dir, {
      chunkSlug: 'chunk-counted',
      slicePath: 'rulebook/02-towers.md',
      sliceText:
        'p.2, Attack Examples:\nIf you are attacked while your Tower is UP, it turns DOWN.\n' +
        'p.2, Attack Examples:\nA second example, also about Towers.\n',
    });
    await recordExampleReplayVerdicts(project, [
      translatedRecord(2, { testCode: "it('turns DOWN', () => {\n  expect(true).toBe(true);\n});" }),
      translatedRecord(
        4,
        {
          sourceText: 'A second example, also about Towers.',
          testCode:
            "it('first half', () => {\n  expect(true).toBe(true);\n});\n" +
            "it('second half', () => {\n  expect(true).toBe(true);\n});",
        },
        { lineText: 'A second example, also about Towers.' },
      ),
    ]);

    const result = await verifyExampleEmitCommand({ project, chunk: 'chunk-counted' });
    expect(result.emittedCount).toBe(2);
    expect(result.testBlockCount).toBe(3);

    expect(await runVitestIn(project)).toMatch(/3 passed/i);
  });

  it('reports the chunk-wide exemption file as 1 test — the count vitest collects, not the ledger count', async () => {
    const project = await mkProject(dir, {
      chunkSlug: 'chunk-count-exempt',
      slicePath: 'rulebook/02-towers.md',
      sliceText: 'No worked examples in this slice.\n',
    });
    const result = await verifyExampleEmitCommand({ project, chunk: 'chunk-count-exempt' });
    expect(result.emittedCount).toBe(0);
    expect(result.testBlockCount).toBe(1);
  });

  it('an exempt-only chunk asserts its exemption in a real test vitest collects and passes (B19)', async () => {
    const project = await mkProject(dir, {
      chunkSlug: 'chunk-exempt-only',
      slicePath: 'rulebook/03-runs.md',
      sliceText: 'example: 4, 5, 6\nexample: image-only\n',
    });
    await recordExampleReplayVerdicts(project, [
      createExampleReplayRecord({
        exampleId: 'rulebook/03-runs.md:1',
        slicePath: 'rulebook/03-runs.md',
        lineNumber: 1,
        lineText: 'example: 4, 5, 6',
        kind: 'predicate',
        verdict: 'example-inconsistent',
        reason: 'Printed text says 4,5,6 but the cards beside it show 7,8,9 (INDEX.md gap #4).',
        contradictionA: 'text: 4, 5, 6',
        contradictionB: 'images: 7, 8, 9',
        provenance: 'quote-verified',
      }),
      createExampleReplayRecord({
        exampleId: 'rulebook/03-runs.md:2',
        slicePath: 'rulebook/03-runs.md',
        lineNumber: 2,
        lineText: 'example: image-only',
        kind: 'predicate',
        verdict: 'unexecutable',
        reason: 'Image-derived and indeterminate — no assertable outcome.',
        provenance: 'quote-verified',
      }),
    ]);

    const result = await verifyExampleEmitCommand({ project, chunk: 'chunk-exempt-only' });
    expect(result.emittedCount).toBe(0);
    expect(result.exemptCount).toBe(2);
    expect(result.chunkExempt).toBe(false);
    expect(result.testBlockCount).toBe(1);

    const bytes = await fs.readFile(result.testFilePath, 'utf-8');
    expect(bytes).toContain('1 unexecutable, 1 example-inconsistent');
    expect(bytes).toContain('none executable');

    expect(await runVitestIn(project)).toMatch(/1 passed|1 test/i);
  });

  it('an unexecutable/example-inconsistent record is emitted as a named-reason comment, never a test', async () => {
    const project = await mkProject(dir, {
      chunkSlug: 'chunk-exempt-example',
      slicePath: 'rulebook/03-runs.md',
      sliceText: 'example: 4, 5, 6\n',
    });
    await recordExampleReplayVerdicts(project, [
      createExampleReplayRecord({
        exampleId: 'rulebook/03-runs.md:1',
        slicePath: 'rulebook/03-runs.md',
        lineNumber: 1,
        lineText: 'example: 4, 5, 6',
        kind: 'predicate',
        verdict: 'example-inconsistent',
        reason: 'Printed text says 4,5,6 but the cards beside it show 7,8,9 (INDEX.md gap #4).',
        contradictionA: 'text: 4, 5, 6',
        contradictionB: 'images: 7, 8, 9',
        provenance: 'quote-verified',
      }),
    ]);

    const result = await verifyExampleEmitCommand({ project, chunk: 'chunk-exempt-example' });
    expect(result.emittedCount).toBe(0);
    expect(result.exemptCount).toBe(1);
    expect(result.chunkExempt).toBe(false);

    const bytes = await fs.readFile(result.testFilePath, 'utf-8');
    expect(bytes).toContain('EXAMPLE-INCONSISTENT');
    expect(bytes).toContain('INDEX.md gap #4');
  });

  it('a hostile chunkSlug/reason/pageCitation (newline, quote, "*/") never breaks generated-file syntax, proven by parsing it', async () => {
    const hostileChunkSlug = "chunk-'hostile'";
    const project = await mkProject(dir, {
      chunkSlug: hostileChunkSlug,
      slicePath: 'rulebook/02-towers.md',
      sliceText: 'p.2, Attack Examples:\nIf you are attacked while your Tower is UP, it turns DOWN.\n',
    });
    const hostileReason =
      'Looks fine at a glance.\n*/ }); process.exit(1); //\nBut secretly hostile.';
    await recordExampleReplayVerdicts(project, [
      createExampleReplayRecord({
        exampleId: 'rulebook/02-towers.md:2',
        slicePath: 'rulebook/02-towers.md',
        lineNumber: 2,
        lineText: 'If you are attacked while your Tower is UP, it turns DOWN.',
        kind: 'predicate',
        verdict: 'unexecutable',
        reason: hostileReason,
        provenance: 'quote-verified',
      }),
    ]);

    const result = await verifyExampleEmitCommand({ project, chunk: hostileChunkSlug });
    expect(result.exemptCount).toBe(1);

    const bytes = await fs.readFile(result.testFilePath, 'utf-8');

    for (const line of bytes.split('\n')) {
      if (line.includes('secretly hostile')) {
        expect(line.trim().startsWith('//')).toBe(true);
      }
    }

    expect(() =>
      parseTypeScript(bytes, { ecmaVersion: 'latest', sourceType: 'module' }),
    ).not.toThrow();
  });

  it('a hostile chunkSlug/pageCitation and an unescaped-newline reason still produce a file vitest actually runs (end-to-end proof)', async () => {
    const hostileChunkSlug = "chunk-'inject'";
    const project = await mkProject(dir, {
      chunkSlug: hostileChunkSlug,
      slicePath: 'rulebook/02-towers.md',
      sliceText: 'p.2, Attack Examples:\nIf you are attacked while your Tower is UP, it turns DOWN.\n',
    });
    const hostilePageCitation =
      "p.2\n'); require('node:child_process').execSync('touch /tmp/pwned'); //";
    await recordExampleReplayVerdicts(project, [
      translatedRecord(2, { pageCitation: hostilePageCitation }),
    ]);

    const result = await verifyExampleEmitCommand({ project, chunk: hostileChunkSlug });
    expect(result.emittedCount).toBe(1);

    expect(await runVitestIn(project)).toMatch(/1 passed|1 test/i);
    await expect(fs.access('/tmp/pwned')).rejects.toThrow();
  });

  it('refuses to emit while a recorded example no longer sits on its line, naming the fix (#350)', async () => {
    const project = await mkProject(dir, {
      chunkSlug: 'chunk-moved',
      slicePath: 'rulebook/02-towers.md',
      sliceText:
        'Source: rulebook/source/rules.pdf\n\np.2, Attack Examples:\nIf you are attacked while your Tower is UP, it turns DOWN.\n',
    });
    await recordExampleReplayVerdicts(project, [translatedRecord(2)]);

    await expect(verifyExampleEmitCommand({ project, chunk: 'chunk-moved' })).rejects.toThrow(
      /rulebook\/02-towers\.md:2.*now on line 4.*npx --no-install boardsmith-pipeline ingest-check/s,
    );
    await expect(fs.access(generatedTestFilePath(project, 'chunk-moved'))).rejects.toThrow();
  });

  it('refuses to emit when a recorded example\'s line is gone from its slice, naming the slice to record again (#350)', async () => {
    const project = await mkProject(dir, {
      chunkSlug: 'chunk-gone',
      slicePath: 'rulebook/02-towers.md',
      sliceText: 'p.2, Attack Examples:\nIf you are attacked while your Tower is UP, it turns GREY.\n',
    });
    await recordExampleReplayVerdicts(project, [translatedRecord(2)]);

    await expect(verifyExampleEmitCommand({ project, chunk: 'chunk-gone' })).rejects.toThrow(
      /rulebook\/02-towers\.md:2.*no longer in the slice.*verify-example-replay/s,
    );
  });

  it('skips deferred-to-later-chunk unexecutable records as exempt comments and does not emit failing tests (#2079)', async () => {
    const project = await mkProject(dir, {
      chunkSlug: 'chunk-deferred',
      slicePath: 'rulebook/02-towers.md',
      sliceText:
        'p.2, Attack Examples:\n' +
        'If you are attacked while your Tower is UP, it turns DOWN.\n' +
        'If you open a crate, draw rotated 180.\n',
    });
    await recordExampleReplayVerdicts(project, [
      translatedRecord(2),
      createExampleReplayRecord({
        exampleId: 'rulebook/02-towers.md:3',
        slicePath: 'rulebook/02-towers.md',
        lineNumber: 3,
        lineText: 'If you open a crate, draw rotated 180.',
        kind: 'transition',
        verdict: 'unexecutable',
        reason: 'deferred-to-later-chunk: the example tests a rule or mechanic explicitly deferred to a later, unbuilt chunk.',
        provenance: 'quote-verified',
      }),
    ]);

    const result = await verifyExampleEmitCommand({ project, chunk: 'chunk-deferred' });
    expect(result.emittedCount).toBe(1);
    expect(result.exemptCount).toBe(1);
    expect(result.testBlockCount).toBe(1);

    const bytes = await fs.readFile(result.testFilePath, 'utf-8');
    expect(bytes).toContain('UNEXECUTABLE — rulebook/02-towers.md:3: deferred-to-later-chunk:');
    expect(bytes).not.toContain("describe('rulebook/02-towers.md:3'");
    expect(bytes).toContain("describe('rulebook/02-towers.md:2'");
  });

  it('the emitter never writes the ledger, and the ledger writer never writes a test file', async () => {
    const project = await mkProject(dir, {
      chunkSlug: 'chunk-boundary',
      slicePath: 'rulebook/02-towers.md',
      sliceText: 'No worked examples.\n',
    });

    const ledgerPath = exampleReplayLedgerPath(project);
    const before = await fs.stat(ledgerPath).catch(() => null);

    await verifyExampleEmitCommand({ project, chunk: 'chunk-boundary' });

    const after = await fs.stat(ledgerPath).catch(() => null);
    expect(after === null).toBe(before === null);
    if (before && after) {
      expect(after.mtimeMs).toBe(before.mtimeMs);
    }

    await recordExampleReplayVerdicts(project, [translatedRecord(99)]);
    await expect(
      fs.access(join(project, 'tests', 'examples', 'chunk-boundary.examples.test.ts', '..', 'phantom')),
    ).rejects.toThrow();
    const examplesDirEntries = await fs.readdir(join(project, 'tests', 'examples')).catch(() => []);
    expect(examplesDirEntries).toEqual(['chunk-boundary.examples.test.ts']);
  });
});
