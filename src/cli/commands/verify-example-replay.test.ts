import { DESIGN_DIR, resolveDesignRelative } from '../lib/project-paths.js';
import { generateTsConfig } from '../lib/project-scaffold.js';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EXAMPLE_REPLAY_LEDGER_END,
  createExampleReplayRecord,
  exampleReplayLedgerPath,
  recordExampleReplayVerdicts,
  readExampleReplayVerdicts,
  verifyExampleReplayCommand,
  verifyExampleRecordCommand,
  verifyExampleTranslateCommand,
  reanchorExampleLedger,
  findUnanchoredExamples,
  describeUnanchoredExamples,
  readSlicesWithoutExamples,
  type ExampleReplayRecord,
} from './verify-example-replay.js';
import {
  buildExampleExtractionPayload,
  buildExampleTranslationPayload,
  collectGameApiSurface,
  createWorkedExampleSpec,
  workedExampleId,
} from './example-derivation.js';
import { renderIndex } from './ingest-archive.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { archiveRulebookSource, designProjectFixtures } from './design-project.test-helper.js';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes; nothing loads (#1504).
import.meta.glob(['/src/**/*.ts', '!**/*.test.ts']);

function exampleReturnWriters(writeJson: (name: string, value: unknown) => Promise<string>) {
  return {
    writeExtraction(name: string, examples: unknown[]) {
      return writeJson(name, { examples });
    },
    writeTranslations(name: string, entries: Record<string, unknown>[]) {
      const byId: Record<string, unknown> = {};
      for (const { slicePath, lineNumber, ...translatorReturn } of entries) {
        byId[workedExampleId({ slicePath: String(slicePath), lineNumber: Number(lineNumber) })] =
          translatorReturn;
      }
      return writeJson(name, byId);
    },
  };
}

async function expectRecordRefused(
  project: string,
  extraction: string,
  translations: string,
  message: string | RegExp,
): Promise<void> {
  await expect(
    verifyExampleRecordCommand({
      project,
      slicePath: 'rulebook/02-punch.md',
      extraction,
      translations,
    }),
  ).rejects.toThrow(message);
  expect(await readExampleReplayVerdicts(project)).toEqual([]);
}

async function printedReport(project: string): Promise<string> {
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    await verifyExampleReplayCommand({ project });
    return logSpy.mock.calls.map((c) => c.join(' ')).join('\n');
  } finally {
    logSpy.mockRestore();
  }
}

const TRANSLATION = {
  pageCitation: 'p.2, Punch Examples',
  sourceText: 'If you are punched while READY, you become EXHAUSTED.',
  testCode: "it('a READY guard becomes EXHAUSTED', () => {\n  expect(true).toBe(true);\n});",
  imports: [] as string[],
};

const TRANSLATED_VERDICTS = ['not-run', 'agrees', 'disagrees'];

function validAgreesInput(overrides: Partial<Parameters<typeof createExampleReplayRecord>[0]> = {}) {
  const input = {
    exampleId: 'rulebook/02-punch.md:84',
    slicePath: 'rulebook/02-punch.md',
    lineNumber: 84,
    kind: 'transition',
    verdict: 'agrees',
    reason: 'The generated test executed and matched the expected outcome.',
    provenance: 'quote-verified',
    lineText: '"If you are punched while READY, become EXHAUSTED."',
    ...overrides,
  };
  return TRANSLATED_VERDICTS.includes(input.verdict) && !('translation' in overrides)
    ? { ...input, translation: TRANSLATION }
    : input;
}

describe('createExampleReplayRecord — verdict', () => {
  it('constructs a valid "agrees" record', () => {
    const record = createExampleReplayRecord(validAgreesInput());
    expect(record.verdict).toBe('agrees');
    expect(record.exampleId).toBe('rulebook/02-punch.md:84');
    expect(record.kind).toBe('transition');
    expect(record.provenance).toBe('quote-verified');
    expect(record.expected).toBe('');
    expect(record.observed).toBe('');
    expect(record.contradictionA).toBe('');
    expect(record.contradictionB).toBe('');
    expect(record.supportingQuoteLines).toEqual([]);
    expect(typeof record.recordedAt).toBe('string');
  });

  it('throws on a verdict outside EXAMPLE_REPLAY_VERDICTS, naming the set', () => {
    expect(() => createExampleReplayRecord(validAgreesInput({ verdict: 'banana' }))).toThrow(
      /Invalid verdict "banana".*agrees, disagrees, example-inconsistent, unexecutable, not-run/s,
    );
  });

  it('"unexecutable" requires a non-empty reason — a record without one throws', () => {
    expect(() =>
      createExampleReplayRecord(validAgreesInput({ verdict: 'unexecutable', reason: '' })),
    ).toThrow(/has no recorded reason/);
    expect(() =>
      createExampleReplayRecord(validAgreesInput({ verdict: 'unexecutable', reason: '   ' })),
    ).toThrow(/has no recorded reason/);
  });

  it('a record with an empty reason throws regardless of verdict — the reason IS the artifact', () => {
    expect(() => createExampleReplayRecord(validAgreesInput({ reason: '' }))).toThrow(
      /has no recorded reason/,
    );
  });

  it('"example-inconsistent" requires BOTH contradicting excerpts — missing contradictionA throws', () => {
    expect(() =>
      createExampleReplayRecord(
        validAgreesInput({
          verdict: 'example-inconsistent',
          reason: 'The printed text and the card art disagree.',
          contradictionB: 'card art shows 1, 2, 3',
        }),
      ),
    ).toThrow(/missing one of its contradicting excerpts/);
  });

  it('"example-inconsistent" requires BOTH contradicting excerpts — missing contradictionB throws', () => {
    expect(() =>
      createExampleReplayRecord(
        validAgreesInput({
          verdict: 'example-inconsistent',
          reason: 'The printed text and the card art disagree.',
          contradictionA: 'text reads "5, 6, 7"',
        }),
      ),
    ).toThrow(/missing one of its contradicting excerpts/);
  });

  it('"example-inconsistent" constructs successfully with BOTH excerpts', () => {
    const record = createExampleReplayRecord(
      validAgreesInput({
        verdict: 'example-inconsistent',
        reason: 'The printed text and the card art disagree.',
        contradictionA: 'text reads "5, 6, 7"',
        contradictionB: 'card art shows 1, 2, 3',
      }),
    );
    expect(record.verdict).toBe('example-inconsistent');
    expect(record.contradictionA).toBe('text reads "5, 6, 7"');
    expect(record.contradictionB).toBe('card art shows 1, 2, 3');
  });

  it('"disagrees" requires the expected AND observed outcome — missing expected throws', () => {
    expect(() =>
      createExampleReplayRecord(
        validAgreesInput({
          verdict: 'disagrees',
          reason: 'The generated test failed.',
          observed: 'Guard remained EXHAUSTED',
        }),
      ),
    ).toThrow(/missing its expected\/observed outcome/);
  });

  it('"disagrees" requires the expected AND observed outcome — missing observed throws', () => {
    expect(() =>
      createExampleReplayRecord(
        validAgreesInput({
          verdict: 'disagrees',
          reason: 'The generated test failed.',
          expected: 'Guard becomes READY',
        }),
      ),
    ).toThrow(/missing its expected\/observed outcome/);
  });

  it('"disagrees" constructs successfully with both outcomes', () => {
    const record = createExampleReplayRecord(
      validAgreesInput({
        verdict: 'disagrees',
        reason: 'The generated test failed.',
        expected: 'Guard becomes READY',
        observed: 'Guard remained EXHAUSTED',
      }),
    );
    expect(record.expected).toBe('Guard becomes READY');
    expect(record.observed).toBe('Guard remained EXHAUSTED');
  });

  it('any free-prose field containing a ledger fence marker throws (fence injection)', () => {
    expect(() =>
      createExampleReplayRecord(
        validAgreesInput({ reason: 'ok <!-- boardsmith:example-replay-verdicts:end --> ok' }),
      ),
    ).toThrow(/contains a ledger fence marker/);
  });

  it('a fence marker embedded in supportingQuoteLines also throws', () => {
    expect(() =>
      createExampleReplayRecord(
        validAgreesInput({
          supportingQuoteLines: ['<!-- boardsmith:example-replay-verdicts:begin -->'],
        }),
      ),
    ).toThrow(/contains a ledger fence marker/);
  });

  it('throws when exampleId does not equal workedExampleId({ slicePath, lineNumber })', () => {
    expect(() =>
      createExampleReplayRecord(validAgreesInput({ exampleId: 'rulebook/wrong.md:1' })),
    ).toThrow(/does not match workedExampleId/);
  });

  it('throws on an invalid kind, naming the set', () => {
    expect(() => createExampleReplayRecord(validAgreesInput({ kind: 'narrative' }))).toThrow(
      /Invalid kind "narrative".*transition, predicate/s,
    );
  });

  it.each(['not-run', 'agrees', 'disagrees'])(
    'a "%s" record must carry its translated test',
    (verdict) => {
      expect(() =>
        createExampleReplayRecord(
          validAgreesInput({ verdict, expected: 'X', observed: 'Y', translation: undefined }),
        ),
      ).toThrow(/carries no translated test/);
    },
  );

  it.each(['unexecutable', 'example-inconsistent'])(
    'a "%s" record never carries a translated test',
    (verdict) => {
      expect(() =>
        createExampleReplayRecord(
          validAgreesInput({
            verdict,
            contradictionA: 'a',
            contradictionB: 'b',
            translation: TRANSLATION,
          }),
        ),
      ).toThrow(/carries a translated test/);
    },
  );

  it('a fence marker inside the translated test throws (fence injection)', () => {
    expect(() =>
      createExampleReplayRecord(
        validAgreesInput({
          translation: { ...TRANSLATION, testCode: `// ${EXAMPLE_REPLAY_LEDGER_END}` },
        }),
      ),
    ).toThrow(/translation\.testCode contains a ledger fence marker/);
  });

  it('throws on an invalid provenance value', () => {
    expect(() => createExampleReplayRecord(validAgreesInput({ provenance: 'unknown' }))).toThrow(
      /Invalid provenance "unknown".*quote-verified, quote-unverified/s,
    );
  });
});

function makeRecord(overrides: Partial<Parameters<typeof createExampleReplayRecord>[0]> = {}) {
  return createExampleReplayRecord(validAgreesInput(overrides));
}

function recordFor(
  slicePath: string,
  lineNumber: number,
  overrides: Partial<Parameters<typeof createExampleReplayRecord>[0]> = {},
): ExampleReplayRecord {
  return makeRecord({
    exampleId: `${slicePath}:${lineNumber}`,
    slicePath,
    lineNumber,
    ...overrides,
  });
}

describe('exampleReplayLedgerPath / recordExampleReplayVerdicts / readExampleReplayVerdicts — ledger', () => {
  let dir: string;

  beforeEach(async () => {
    dir = tempTree('bs-verify-example-replay-ledger-');
  });

  it('exampleReplayLedgerPath resolves to rulebook/.example-replay/EXAMPLE-VERDICTS.md', () => {
    expect(exampleReplayLedgerPath('/project')).toBe(
      join('/project', DESIGN_DIR, 'rulebook', '.example-replay', 'EXAMPLE-VERDICTS.md'),
    );
  });

  it('keeps every record when several record calls run in parallel (#831)', async () => {
    const records = [1, 2, 3, 4, 5, 6].map((n) => recordFor(`rulebook/0${n}-x.md`, n));
    await Promise.all(records.map((r) => recordExampleReplayVerdicts(dir, [r])));
    expect((await readExampleReplayVerdicts(dir)).map((r) => r.exampleId).sort()).toEqual(
      records.map((r) => r.exampleId).sort(),
    );
  });

  it('recording B leaves a previously-recorded A byte-identical, and both are readable', async () => {
    const a = recordFor('rulebook/01-a.md', 1);
    await recordExampleReplayVerdicts(dir, [a]);
    const b = recordFor('rulebook/02-b.md', 5);
    await recordExampleReplayVerdicts(dir, [b]);

    const all = await readExampleReplayVerdicts(dir);
    expect(all).toHaveLength(2);
    const readA = all.find((r) => r.exampleId === a.exampleId);
    const readB = all.find((r) => r.exampleId === b.exampleId);
    expect(readA).toEqual(a);
    expect(readB).toEqual(b);
  });

  it('re-recording A twice with different verdicts leaves exactly one A entry, carrying the second verdict', async () => {
    const a1 = recordFor('rulebook/01-a.md', 1, { verdict: 'agrees' });
    await recordExampleReplayVerdicts(dir, [a1]);
    const a2 = recordFor('rulebook/01-a.md', 1, {
      verdict: 'disagrees',
      reason: 'Second dispatch disagreed.',
      expected: 'Guard becomes READY',
      observed: 'Guard remained EXHAUSTED',
    });
    await recordExampleReplayVerdicts(dir, [a2]);

    const all = await readExampleReplayVerdicts(dir);
    expect(all).toHaveLength(1);
    expect(all[0].verdict).toBe('disagrees');
  });

  it('readExampleReplayVerdicts returns [] when no ledger has ever been written', async () => {
    expect(await readExampleReplayVerdicts(dir)).toEqual([]);
  });

  it('a hand-corrupted ledger entry (verdict outside the set) makes the read THROW, naming the offending exampleId', async () => {
    const good = recordFor('rulebook/01-a.md', 1);
    await recordExampleReplayVerdicts(dir, [good]);
    const ledgerPath = exampleReplayLedgerPath(dir);
    const original = await fs.readFile(ledgerPath, 'utf-8');
    const corrupted = original.replace('"agrees"', '"banana"');
    await fs.writeFile(ledgerPath, corrupted);

    await expect(readExampleReplayVerdicts(dir)).rejects.toThrow(
      new RegExp(`Invalid verdict "banana".*rulebook/01-a\\.md:1`, 's'),
    );
  });

  it('a ledger entry missing a required field for its verdict makes the read THROW', async () => {
    const good = recordFor('rulebook/01-a.md', 1, {
      verdict: 'disagrees',
      expected: 'Guard becomes READY',
      observed: 'Guard remained EXHAUSTED',
    });
    await recordExampleReplayVerdicts(dir, [good]);
    const ledgerPath = exampleReplayLedgerPath(dir);
    const original = await fs.readFile(ledgerPath, 'utf-8');
    const corrupted = original.replace('"Guard becomes READY"', '""');
    await fs.writeFile(ledgerPath, corrupted);

    await expect(readExampleReplayVerdicts(dir)).rejects.toThrow(
      /missing its expected\/observed outcome/,
    );
  });
});

describe('verifyExampleReplayCommand — command', () => {
  let dir: string;

  beforeEach(async () => {
    dir = tempTree('bs-verify-example-replay-command-');
  });

  const { makeProject } = designProjectFixtures(() => dir);

  it('never sets process.exitCode, even when every recorded verdict is "disagrees"', async () => {
    const project = await makeProject({
      'rulebook/02-punch.md':
        'p.2, Punch Examples:\n"If you are punched while READY, become EXHAUSTED."\n',
    });
    await recordExampleReplayVerdicts(project, [
      recordFor('rulebook/02-punch.md', 2, {
        verdict: 'disagrees',
        reason: 'The generated test failed.',
        expected: 'Guard becomes EXHAUSTED',
        observed: 'Guard remained READY',
      }),
    ]);

    const before = process.exitCode;
    await verifyExampleReplayCommand({ project, json: true });
    expect(process.exitCode === before || process.exitCode === undefined).toBe(true);
    process.exitCode = before;
  });

  it('enumerates PROJECT-WIDE from readLiveSlices, ignoring a .verify/<runId>/ staging decoy', async () => {
    const project = await makeProject({
      'rulebook/01-x.md': 'p.1, Definitions:\n"A worked example lives here."\n',
      'rulebook/.verify/run-abc123/slices/decoy.md': 'STALE STAGED COPY — must never be read.\n',
    });

    const result = await verifyExampleReplayCommand({ project });
    expect(result.slices.map((s) => s.slicePath)).toEqual(['rulebook/01-x.md']);
    for (const slice of result.slices) {
      expect(slice.slicePath).not.toContain('.verify/');
    }
  });

  it('--chunk scopes slices[] to exactly that chunk\'s cited slices via resolveCitedSlices', async () => {
    const project = await makeProject({
      'rulebook/01-a.md': 'p.1, A:\n"Example A content."\n',
      'rulebook/02-b.md': 'p.2, B:\n"Example B content."\n',
      'chunks/my-chunk/CHUNK.md': '## Verified Against\nrulebook/01-a.md\n',
    });

    const result = await verifyExampleReplayCommand({ project, chunk: 'my-chunk' });
    expect(result.slices.map((s) => s.slicePath)).toEqual(['rulebook/01-a.md']);
  });

  it('--chunk errors actionably when the slug names no chunk', async () => {
    const project = await makeProject({
      'rulebook/01-a.md': 'p.1, A:\n"Example A content."\n',
    });

    await expect(verifyExampleReplayCommand({ project, chunk: 'no-such-chunk' })).rejects.toThrow(
      /No chunk named "no-such-chunk"/,
    );
  });

  it('--chunk rejects a value that resolves outside the project chunks directory', async () => {
    const project = await makeProject({
      'rulebook/01-a.md': 'p.1, A:\n"Example A content."\n',
    });

    await expect(
      verifyExampleReplayCommand({ project, chunk: '../../etc/passwd' }),
    ).rejects.toThrow(/resolves outside/);
  });

  it('a pending slice\'s extractionPayload is byte-equal to buildExampleExtractionPayload(slice).payload', async () => {
    const text = 'p.1, Definitions:\n"A worked example lives here."\n';
    const project = await makeProject({ 'rulebook/01-x.md': text });

    const result = await verifyExampleReplayCommand({ project });
    expect(result.slices).toHaveLength(1);
    expect(result.slices[0].pending).toBe(true);
    const { payload } = buildExampleExtractionPayload({ path: 'rulebook/01-x.md', text });
    expect(result.slices[0].extractionPayload).toBe(payload);
  });

  it('a slice with zero extractable content lines is reported notDispatchable and carries no extractionPayload (178-12 RED)', async () => {
    const project = await makeProject({
      'rulebook/01-x.md': 'Just some plain prose with no quotes, headers, or markers at all.\n',
    });

    const result = await verifyExampleReplayCommand({ project });
    expect(result.slices).toHaveLength(1);
    expect(result.slices[0].extractionPayload).toBeUndefined();
    expect(result.slices[0].notDispatchable).toBe('no-extractable-content');
  });

  it('a slice with a recorded verdict is reported not-pending', async () => {
    const text = 'p.1, Definitions:\n"A worked example lives here."\n';
    const project = await makeProject({ 'rulebook/01-x.md': text });
    const { lines } = buildExampleExtractionPayload({ path: 'rulebook/01-x.md', text });
    const extractionHash = createHash('sha256').update(lines.map((l) => l.text).join('\n')).digest('hex');
    await recordExampleReplayVerdicts(project, [
      recordFor('rulebook/01-x.md', 2, { lineText: '"A worked example lives here."', extractionHash }),
    ]);

    const result = await verifyExampleReplayCommand({ project });
    expect(result.slices[0].pending).toBe(false);
  });

  it('--json output never contains a percentage field', async () => {
    const project = await makeProject({
      'rulebook/01-x.md': 'p.1, Definitions:\n"A worked example lives here."\n',
    });
    await recordExampleReplayVerdicts(project, [
      recordFor('rulebook/01-x.md', 2, {
        verdict: 'disagrees',
        reason: 'The generated test failed.',
        expected: 'X',
        observed: 'Y',
      }),
    ]);

    const result = await verifyExampleReplayCommand({ project, json: true });
    const json = JSON.stringify(result);
    expect(json).not.toMatch(/percent|Percentage|%/i);
  });

  it('counts are raw per-verdict integers, and perGameBreakdown groups by slicePath', async () => {
    const project = await makeProject({
      'rulebook/01-x.md': 'p.1, Definitions:\n"A worked example lives here."\n',
    });
    await recordExampleReplayVerdicts(project, [
      recordFor('rulebook/01-x.md', 2, { verdict: 'agrees' }),
      recordFor('rulebook/01-x.md', 3, {
        verdict: 'disagrees',
        reason: 'Failed.',
        expected: 'X',
        observed: 'Y',
      }),
      recordFor('rulebook/01-x.md', 4, { verdict: 'not-run', reason: 'Not run yet.' }),
    ]);

    const result = await verifyExampleReplayCommand({ project });
    expect(result.counts.agrees).toBe(1);
    expect(result.counts.disagrees).toBe(1);
    expect(result.counts['not-run']).toBe(1);
    expect(result.perGameBreakdown).toEqual([
      {
        slicePath: 'rulebook/01-x.md',
        verdictCounts: {
          agrees: 1,
          disagrees: 1,
          'example-inconsistent': 0,
          unexecutable: 0,
          'not-run': 1,
        },
      },
    ]);
  });

  it('names each translated example that has not been run, and the two commands that run it', async () => {
    const project = await makeProject({
      'rulebook/01-x.md': 'p.1, Definitions:\n"A worked example lives here."\n',
    });
    await recordExampleReplayVerdicts(project, [
      recordFor('rulebook/01-x.md', 2, { verdict: 'not-run', reason: 'Not run yet.' }),
    ]);

    const printed = await printedReport(project);
    expect(printed).toMatch(/not run yet.*verify-example-emit.*verify-example-run/s);
    expect(printed).toContain('rulebook/01-x.md:2');
    expect(printed).not.toContain('never a verdict');
  });
});

describe('verifyExampleRecordCommand — record', () => {
  let dir: string;

  beforeEach(async () => {
    dir = tempTree('bs-verify-example-record-');
  });

  const { makeProject, writeJson } = designProjectFixtures(() => dir);
  const { writeExtraction, writeTranslations } = exampleReturnWriters(writeJson);

  const SLICE_TEXT =
    'p.2, Punch Examples:\n' +
    '"If you are punched while READY, you become EXHAUSTED."\n' +
    '"If you are punched while EXHAUSTED, you stay EXHAUSTED."\n';

  function extractionEntry(overrides: Partial<Record<string, unknown>> = {}) {
    return {
      lineNumber: 2,
      pageCitation: 'p.2, Punch Examples',
      kind: 'transition',
      sourceText: 'If you are punched while READY, you become EXHAUSTED.',
      setup: 'Guard is READY.',
      action: 'Guard is punched.',
      expected: 'Guard becomes EXHAUSTED.',
      supportingQuoteLines: ['If you are punched while READY, you become EXHAUSTED.'],
      ...overrides,
    };
  }

  function translationEntry(overrides: Partial<Record<string, unknown>> = {}) {
    return {
      slicePath: 'rulebook/02-punch.md',
      lineNumber: 2,
      testCode: TRANSLATION.testCode,
      imports: [],
      verdictHint: 'agrees',
      ...overrides,
    };
  }

  it('rejects a --slice-path that escapes rulebook/, naming rulebook, and never reads it', async () => {
    const project = await makeProject({
      'rulebook/02-punch.md': SLICE_TEXT,
    });
    const extractionPath = await writeExtraction('extraction.json', [extractionEntry()]);
    const translationPath = await writeTranslations('translations.json', [translationEntry()]);
    const ledgerPath = exampleReplayLedgerPath(project);
    expect(
      await fs.readFile(ledgerPath, 'utf-8').catch(() => null),
    ).toBeNull();

    await expect(
      verifyExampleRecordCommand({
        project,
        slicePath: '../../../../etc/passwd',
        extraction: extractionPath,
        translations: translationPath,
      }),
    ).rejects.toThrow(/rulebook/);

    expect(await fs.readFile(ledgerPath, 'utf-8').catch(() => null)).toBeNull();
  });

  it('two extraction entries sharing lineNumber cause the command to throw naming both, writing nothing', async () => {
    const project = await makeProject({
      'rulebook/02-punch.md': SLICE_TEXT,
    });
    const extractionPath = await writeExtraction('extraction.json', [
      extractionEntry({ sourceText: 'If you are punched while READY, you become EXHAUSTED.' }),
      extractionEntry({
        sourceText: 'If you are punched while EXHAUSTED, you stay EXHAUSTED.',
        expected: 'Guard stays EXHAUSTED.',
      }),
    ]);
    const translationPath = await writeTranslations('translations.json', [translationEntry()]);

    await expectRecordRefused(project, extractionPath, translationPath, /two entries resolving to the same slicePath\+lineNumber/);
  });

  it('a sourceText absent from the slice is rejected, quoting the offending text, writing nothing', async () => {
    const project = await makeProject({
      'rulebook/02-punch.md': SLICE_TEXT,
    });
    const extractionPath = await writeExtraction('extraction.json', [
      extractionEntry({ sourceText: 'This sentence does not appear in the slice at all.' }),
    ]);
    const translationPath = await writeTranslations('translations.json', [translationEntry()]);

    await expectRecordRefused(project, extractionPath, translationPath, /This sentence does not appear in the slice at all\./);
  });

  it('records two examples and readExampleReplayVerdicts returns exactly those two, each with the id workedExampleId computes', async () => {
    const project = await makeProject({
      'rulebook/02-punch.md': SLICE_TEXT,
    });
    const extractionPath = await writeExtraction('extraction.json', [
      extractionEntry({
        lineNumber: 2,
        sourceText: 'If you are punched while READY, you become EXHAUSTED.',
      }),
      extractionEntry({
        lineNumber: 3,
        sourceText: 'If you are punched while EXHAUSTED, you stay EXHAUSTED.',
        expected: 'Guard stays EXHAUSTED.',
      }),
    ]);
    const translationPath = await writeTranslations('translations.json', [
      translationEntry({ lineNumber: 2 }),
      translationEntry({ lineNumber: 3 }),
    ]);

    const result = await verifyExampleRecordCommand({
      project,
      slicePath: 'rulebook/02-punch.md',
      extraction: extractionPath,
      translations: translationPath,
    });
    expect(result.records).toHaveLength(2);

    const recorded = await readExampleReplayVerdicts(project);
    expect(recorded).toHaveLength(2);
    expect(recorded.map((r) => r.exampleId).sort()).toEqual(
      ['rulebook/02-punch.md:2', 'rulebook/02-punch.md:3'].sort(),
    );
  });

  it('records an example under the slice\'s rulebook/ path when --slice-path starts with ./ (#839)', async () => {
    const project = await makeProject({ 'rulebook/02-punch.md': SLICE_TEXT });
    const extractionPath = await writeExtraction('extraction.json', [
      extractionEntry({ lineNumber: 2, sourceText: 'If you are punched while READY, you become EXHAUSTED.' }),
    ]);
    const translationPath = await writeTranslations('translations.json', [translationEntry({ lineNumber: 2 })]);

    await verifyExampleRecordCommand({
      project,
      slicePath: './rulebook/02-punch.md',
      extraction: extractionPath,
      translations: translationPath,
    });

    const recorded = await readExampleReplayVerdicts(project);
    expect(recorded.map((r) => r.exampleId)).toEqual(['rulebook/02-punch.md:2']);
  });

  it('a fabricated --extraction lineNumber not among the slice\'s retained lines is rejected, naming the slice and value, writing nothing', async () => {
    const project = await makeProject({
      'rulebook/02-punch.md': SLICE_TEXT,
    });
    const extractionPath = await writeExtraction('extraction.json', [
      extractionEntry({ lineNumber: 99 }),
    ]);
    const translationPath = await writeTranslations('translations.json', [
      translationEntry({ lineNumber: 99 }),
    ]);

    await expectRecordRefused(project, extractionPath, translationPath, /rulebook\/02-punch\.md:99.*never retained/s);
  });

  it('a fabricated lineNumber cannot silently overwrite a genuine, different example already in the ledger', async () => {
    const project = await makeProject({
      'rulebook/02-punch.md': SLICE_TEXT,
    });
    const extractionPath1 = await writeExtraction('extraction1.json', [
      extractionEntry({
        lineNumber: 3,
        sourceText: 'If you are punched while EXHAUSTED, you stay EXHAUSTED.',
        expected: 'Guard stays EXHAUSTED.',
      }),
    ]);
    const translationPath1 = await writeTranslations('translations1.json', [
      translationEntry({ lineNumber: 3 }),
    ]);
    await verifyExampleRecordCommand({
      project,
      slicePath: 'rulebook/02-punch.md',
      extraction: extractionPath1,
      translations: translationPath1,
    });
    const before = await readExampleReplayVerdicts(project);
    expect(before).toHaveLength(1);
    expect(before[0].exampleId).toBe('rulebook/02-punch.md:3');

    const extractionPath2 = await writeExtraction('extraction2.json', [
      extractionEntry({ lineNumber: 50, sourceText: 'A sentence never present in this slice.' }),
    ]);
    const translationPath2 = await writeTranslations('translations2.json', [
      translationEntry({ lineNumber: 50 }),
    ]);
    await expect(
      verifyExampleRecordCommand({
        project,
        slicePath: 'rulebook/02-punch.md',
        extraction: extractionPath2,
        translations: translationPath2,
      }),
    ).rejects.toThrow(/rulebook\/02-punch\.md:50.*never retained/s);

    const after = await readExampleReplayVerdicts(project);
    expect(after).toEqual(before);
  });

  it('requires --slice-path, --extraction and --translations, each named in its own error', async () => {
    await expect(verifyExampleRecordCommand({})).rejects.toThrow(/--slice-path/);
    await expect(
      verifyExampleRecordCommand({ slicePath: 'rulebook/x.md' }),
    ).rejects.toThrow(/--extraction/);
    await expect(
      verifyExampleRecordCommand({ slicePath: 'rulebook/x.md', extraction: '/tmp/x.json' }),
    ).rejects.toThrow(/--translations/);
  });

  const SEVEN_SLICE_TEXT =
    'p.1, Definitions:\n' +
    '"Run: 3+ cards in numeric order."\n' +
    '"example: 5, 6, 7"\n' +
    '\n' +
    'Visual (p.1): The Run example is illustrated by three card images side by side: a red 1, ' +
    'a blue 2, and a red 3 (the printed example text reads 5, 6, 7 while the accompanying card ' +
    'images show 1, 2, 3).\n';

  function inconsistentEntry(overrides: Partial<Record<string, unknown>> = {}) {
    return {
      lineNumber: 3,
      pageCitation: 'p.1, Definitions',
      kind: 'example-inconsistent',
      reason: 'The quoted text reads "5, 6, 7" but the Visual line names card images 1, 2, 3.',
      supportingQuoteLines: [
        '"example: 5, 6, 7"',
        'Visual (p.1): ...the accompanying card images show 1, 2, 3.',
      ],
      ...overrides,
    };
  }

  it('a seven-shaped example-inconsistent --extraction entry is recorded end to end (the 178-07 seam), never thrown for', async () => {
    const project = await makeProject({
      'rulebook/01-definitions.md': SEVEN_SLICE_TEXT,
    });
    const extractionPath = await writeExtraction('extraction.json', [inconsistentEntry()]);
    const translationPath = await writeTranslations('translations.json', []);

    const result = await verifyExampleRecordCommand({
      project,
      slicePath: 'rulebook/01-definitions.md',
      extraction: extractionPath,
      translations: translationPath,
    });

    expect(result.records).toHaveLength(1);
    expect(result.records[0].verdict).toBe('example-inconsistent');
    expect(result.records[0].kind).toBe('example-inconsistent');
    expect(result.records[0].exampleId).toBe('rulebook/01-definitions.md:3');
    expect(result.records[0].contradictionA).toBe('"example: 5, 6, 7"');
    expect(result.records[0].contradictionB).toContain('1, 2, 3');
    expect(result.records[0].reason).toBe(
      'The quoted text reads "5, 6, 7" but the Visual line names card images 1, 2, 3.',
    );

    const recorded = await readExampleReplayVerdicts(project);
    expect(recorded).toHaveLength(1);
    expect(recorded[0].verdict).toBe('example-inconsistent');
  });

  it('an example-inconsistent entry with an empty reason throws, writing nothing', async () => {
    const project = await makeProject({
      'rulebook/01-definitions.md': SEVEN_SLICE_TEXT,
    });
    const extractionPath = await writeExtraction('extraction.json', [
      inconsistentEntry({ reason: '' }),
    ]);
    const translationPath = await writeTranslations('translations.json', []);

    await expect(
      verifyExampleRecordCommand({
        project,
        slicePath: 'rulebook/01-definitions.md',
        extraction: extractionPath,
        translations: translationPath,
      }),
    ).rejects.toThrow(/example-inconsistent.*no reason/s);

    expect(await readExampleReplayVerdicts(project)).toEqual([]);
  });

  it('a mixed extraction (one transition, one example-inconsistent) records both, keeping the transition example paired with its --translations entry and the inconsistent one standing alone', async () => {
    const project = await makeProject({
      'rulebook/01-definitions.md':
        SEVEN_SLICE_TEXT + '"If you are punched while READY, you become EXHAUSTED."\n',
    });
    const extractionPath = await writeExtraction('extraction.json', [
      inconsistentEntry({ lineNumber: 3 }),
      extractionEntry({ lineNumber: 6 }),
    ]);
    const translationPath = await writeTranslations('translations.json', [
      translationEntry({ slicePath: 'rulebook/01-definitions.md', lineNumber: 6 }),
    ]);

    const result = await verifyExampleRecordCommand({
      project,
      slicePath: 'rulebook/01-definitions.md',
      extraction: extractionPath,
      translations: translationPath,
    });

    expect(result.records).toHaveLength(2);
    const byLine = new Map(result.records.map((r) => [r.lineNumber, r]));
    expect(byLine.get(3)?.verdict).toBe('example-inconsistent');
    expect(byLine.get(6)?.verdict).toBe('not-run');
    expect(byLine.get(6)?.kind).toBe('transition');
  });

  it('refuses a bare extraction array, naming the { "examples": [...] } shape, writing nothing', async () => {
    const project = await makeProject({ 'rulebook/02-punch.md': SLICE_TEXT });
    const extractionPath = await writeJson('extraction.json', [extractionEntry()]);
    const translationPath = await writeTranslations('translations.json', [translationEntry()]);

    await expectRecordRefused(project, extractionPath, translationPath, /\{ "examples": \[ \.\.\. \] \}/);
  });

  it('refuses a translations file that is not an object keyed by exampleId', async () => {
    const project = await makeProject({ 'rulebook/02-punch.md': SLICE_TEXT });
    const extractionPath = await writeExtraction('extraction.json', [extractionEntry()]);
    const translationPath = await writeJson('translations.json', [translationEntry()]);

    await expectRecordRefused(project, extractionPath, translationPath, /keyed by exampleId/);
  });

  it('a translated example is recorded not-run, carrying its test and the spec it came from', async () => {
    const project = await makeProject({ 'rulebook/02-punch.md': SLICE_TEXT });
    const extractionPath = await writeExtraction('extraction.json', [extractionEntry()]);
    const translationPath = await writeTranslations('translations.json', [
      translationEntry({ imports: ["import { strictEqual } from 'node:assert';"] }),
    ]);

    const result = await verifyExampleRecordCommand({
      project,
      slicePath: 'rulebook/02-punch.md',
      extraction: extractionPath,
      translations: translationPath,
    });

    const [recorded] = await readExampleReplayVerdicts(project);
    expect(recorded).toEqual(result.records[0]);
    expect(recorded.verdict).toBe('not-run');
    expect(recorded.expected).toBe('Guard becomes EXHAUSTED.');
    expect(recorded.translation).toEqual({
      pageCitation: 'p.2, Punch Examples',
      sourceText: 'If you are punched while READY, you become EXHAUSTED.',
      testCode: TRANSLATION.testCode,
      imports: ["import { strictEqual } from 'node:assert';"],
    });
  });

  it('never takes agrees/disagrees from verdictHint: a "disagrees" hint is still recorded not-run', async () => {
    const project = await makeProject({ 'rulebook/02-punch.md': SLICE_TEXT });
    const extractionPath = await writeExtraction('extraction.json', [extractionEntry()]);
    const translationPath = await writeTranslations('translations.json', [
      translationEntry({ verdictHint: 'disagrees' }),
    ]);

    const result = await verifyExampleRecordCommand({
      project,
      slicePath: 'rulebook/02-punch.md',
      extraction: extractionPath,
      translations: translationPath,
    });
    expect(result.records[0].verdict).toBe('not-run');
  });

  it.each(['unmodeled-component-state', 'missing-api-declaration', 'deferred-to-later-chunk'])('an unexecutable translator return is recorded unexecutable with its named reason (%s) and no test', async (unexecutableReason) => {
    const project = await makeProject({ 'rulebook/02-punch.md': SLICE_TEXT });
    const extractionPath = await writeExtraction('extraction.json', [extractionEntry()]);
    const translationPath = await writeTranslations('translations.json', [
      translationEntry({
        testCode: '',
        verdictHint: 'unexecutable',
        unexecutableReason,
      }),
    ]);

    const result = await verifyExampleRecordCommand({
      project,
      slicePath: 'rulebook/02-punch.md',
      extraction: extractionPath,
      translations: translationPath,
    });
    expect(result.records[0].verdict).toBe('unexecutable');
    expect(result.records[0].reason).toMatch(new RegExp(`^${unexecutableReason}: `));
    expect(result.records[0].translation).toBeUndefined();
  });

  it.each([
    [
      'an unexecutable return without a named reason',
      { testCode: '', verdictHint: 'unexecutable' },
      /without a named reason.*no-matching-symbol/s,
    ],
    [
      'an unexecutable return with a reason outside the list',
      { testCode: '', verdictHint: 'unexecutable', unexecutableReason: 'too-hard' },
      /without a named reason/,
    ],
    [
      'an unexecutable return that carries testCode',
      { verdictHint: 'unexecutable', unexecutableReason: 'no-matching-symbol' },
      /carries testCode/,
    ],
    ['a translated return with empty testCode', { testCode: '  ' }, /no testCode/],
    [
      'a translated return that names an unexecutableReason',
      { unexecutableReason: 'no-matching-symbol' },
      /names an unexecutableReason/,
    ],
    ['a return with an unknown verdictHint', { verdictHint: 'maybe' }, /return shape/],
    ['a return with no imports array', { imports: undefined }, /return shape/],
  ])('refuses %s, writing nothing', async (_label, overrides, message) => {
    const project = await makeProject({ 'rulebook/02-punch.md': SLICE_TEXT });
    const extractionPath = await writeExtraction('extraction.json', [extractionEntry()]);
    const translationPath = await writeTranslations('translations.json', [
      translationEntry(overrides),
    ]);

    await expect(
      verifyExampleRecordCommand({
        project,
        slicePath: 'rulebook/02-punch.md',
        extraction: extractionPath,
        translations: translationPath,
      }),
    ).rejects.toThrow(message);
  });

  it('refuses a translations entry keyed by an id no translatable example has', async () => {
    const project = await makeProject({ 'rulebook/02-punch.md': SLICE_TEXT });
    const extractionPath = await writeExtraction('extraction.json', [extractionEntry()]);
    const translationPath = await writeTranslations('translations.json', [
      translationEntry(),
      translationEntry({ lineNumber: 3 }),
    ]);

    await expectRecordRefused(
      project,
      extractionPath,
      translationPath,
      /"rulebook\/02-punch\.md:3" with no matching translatable --extraction entry/,
    );
  });
});

describe('worked examples stay anchored to their slice line (#350)', () => {
  let dir: string;

  beforeEach(async () => {
    dir = tempTree('bs-verify-example-anchor-');
  });

  const { makeProject, writeJson } = designProjectFixtures(() => dir);
  const { writeExtraction, writeTranslations } = exampleReturnWriters(writeJson);

  const SLICE = 'rulebook/02-punch.md';
  const READY_LINE = 'Example (p.2): "If you are punched while READY, you become EXHAUSTED."';
  const TIRED_LINE = 'Example (p.2): "If you are punched while EXHAUSTED, you stay EXHAUSTED."';
  const SLICE_TEXT = `# Punch\n\np.2, Punch Examples:\n${READY_LINE}\n${TIRED_LINE}\n`;

  const slicePathOnDisk = (project: string) => join(project, DESIGN_DIR, SLICE);

  async function recordBoth(project: string, lines: [number, number] = [4, 5]): Promise<void> {
    const extraction = await writeExtraction(`extraction-${lines[0]}.json`, [
      {
        lineNumber: lines[0],
        pageCitation: 'p.2, Punch Examples',
        kind: 'transition',
        sourceText: 'If you are punched while READY, you become EXHAUSTED.',
        setup: 'Guard is READY.',
        action: 'Guard is punched.',
        expected: 'Guard becomes EXHAUSTED.',
      },
      {
        lineNumber: lines[1],
        pageCitation: 'p.2, Punch Examples',
        kind: 'transition',
        sourceText: 'If you are punched while EXHAUSTED, you stay EXHAUSTED.',
        setup: 'Guard is EXHAUSTED.',
        action: 'Guard is punched.',
        expected: 'Guard stays EXHAUSTED.',
      },
    ]);
    const translations = await writeTranslations(`translations-${lines[0]}.json`, [
      { slicePath: SLICE, lineNumber: lines[0], testCode: TRANSLATION.testCode, imports: [], verdictHint: 'agrees' },
      {
        slicePath: SLICE,
        lineNumber: lines[1],
        testCode: '',
        imports: [],
        verdictHint: 'unexecutable',
        unexecutableReason: 'no-matching-symbol',
      },
    ]);
    await verifyExampleRecordCommand({ project, slicePath: SLICE, extraction, translations });
  }

  async function insertSourceLine(project: string): Promise<void> {
    const text = await fs.readFile(slicePathOnDisk(project), 'utf-8');
    await fs.writeFile(
      slicePathOnDisk(project),
      text.replace('# Punch\n', '# Punch\n\nSource: rulebook/source/rules.pdf\n'),
    );
  }

  it('verify-example-record stores the text of the line each example sits on', async () => {
    const project = await makeProject({ [SLICE]: SLICE_TEXT });
    await recordBoth(project);

    const recorded = await readExampleReplayVerdicts(project);
    expect(recorded.map((r) => [r.exampleId, r.lineText])).toEqual([
      [`${SLICE}:4`, READY_LINE],
      [`${SLICE}:5`, TIRED_LINE],
    ]);
  });

  it('a record with no line text is refused, saying what the field is and how to get one', () => {
    expect(() => createExampleReplayRecord(validAgreesInput({ lineText: '  ' }))).toThrow(
      /lineText.*verify-example-record/s,
    );
  });

  it('a ledger fence marker in lineText is refused', () => {
    expect(() =>
      createExampleReplayRecord(validAgreesInput({ lineText: `x ${EXAMPLE_REPLAY_LEDGER_END}` })),
    ).toThrow(/lineText contains a ledger fence marker/);
  });

  it('re-recording a slice replaces every record it held, so a moved example leaves no stale entry', async () => {
    const project = await makeProject({ [SLICE]: SLICE_TEXT });
    await recordBoth(project);
    await insertSourceLine(project);

    await recordBoth(project, [6, 7]);

    const recorded = await readExampleReplayVerdicts(project);
    expect(recorded.map((r) => r.exampleId)).toEqual([`${SLICE}:6`, `${SLICE}:7`]);
  });

  it('re-recording one slice leaves every other slice\'s records alone', async () => {
    const project = await makeProject({
      [SLICE]: SLICE_TEXT,
      'rulebook/01-x.md': 'p.1, Definitions:\n"A worked example lives here."\n',
    });
    await recordExampleReplayVerdicts(project, [
      recordFor('rulebook/01-x.md', 2, { lineText: '"A worked example lives here."' }),
    ]);
    await recordBoth(project);
    await recordBoth(project);

    const recorded = await readExampleReplayVerdicts(project);
    expect(recorded.map((r) => r.exampleId)).toEqual([
      'rulebook/01-x.md:2',
      `${SLICE}:4`,
      `${SLICE}:5`,
    ]);
  });

  it('reanchorExampleLedger moves each record to the line its text now sits on, changing nothing else', async () => {
    const project = await makeProject({ [SLICE]: SLICE_TEXT });
    await recordBoth(project);
    const before = await readExampleReplayVerdicts(project);
    await insertSourceLine(project);

    const result = await reanchorExampleLedger(project);

    expect(result.moved.map((m) => [m.from, m.to])).toEqual([
      [`${SLICE}:4`, `${SLICE}:6`],
      [`${SLICE}:5`, `${SLICE}:7`],
    ]);
    expect(result.lost).toEqual([]);
    const after = await readExampleReplayVerdicts(project);
    expect(after).toEqual(
      before.map((r) => ({ ...r, exampleId: `${SLICE}:${r.lineNumber + 2}`, lineNumber: r.lineNumber + 2 })),
    );

    expect(await reanchorExampleLedger(project)).toEqual({ moved: [], lost: [] });
  });

  it('reanchoring alongside a record call keeps the record (#831)', async () => {
    const project = await makeProject({ [SLICE]: SLICE_TEXT });
    await recordBoth(project);
    await insertSourceLine(project);
    const added = recordFor('rulebook/09-z.md', 3);

    await Promise.all([reanchorExampleLedger(project), recordExampleReplayVerdicts(project, [added])]);

    expect((await readExampleReplayVerdicts(project)).map((r) => r.exampleId).sort()).toEqual(
      [`${SLICE}:6`, `${SLICE}:7`, added.exampleId].sort(),
    );
  });

  it('a record whose text is no longer in its slice is reported lost and left as it was', async () => {
    const project = await makeProject({ [SLICE]: SLICE_TEXT });
    await recordBoth(project);
    const before = await readExampleReplayVerdicts(project);
    await fs.writeFile(slicePathOnDisk(project), SLICE_TEXT.replace('become EXHAUSTED', 'become TIRED'));

    const result = await reanchorExampleLedger(project);

    expect(result.moved).toEqual([]);
    expect(result.lost).toEqual([
      { exampleId: `${SLICE}:4`, slicePath: SLICE, lineText: READY_LINE, reason: 'text-gone' },
    ]);
    expect(await readExampleReplayVerdicts(project)).toEqual(before);
  });

  it('a record whose text now appears on several other lines is reported lost, never guessed', async () => {
    const project = await makeProject({ [SLICE]: SLICE_TEXT });
    await recordBoth(project);
    await fs.writeFile(
      slicePathOnDisk(project),
      `# Punch\n\np.2, Punch Examples:\n\n${READY_LINE}\n${TIRED_LINE}\n${READY_LINE}\n`,
    );

    const result = await reanchorExampleLedger(project);

    expect(result.lost).toEqual([
      { exampleId: `${SLICE}:4`, slicePath: SLICE, lineText: READY_LINE, reason: 'text-ambiguous' },
    ]);
    expect(result.moved.map((m) => m.from)).toEqual([`${SLICE}:5`]);
  });

  it('a record whose text moved onto the line of a record that stays put is reported lost, never given its id (#836)', async () => {
    const project = await makeProject({ [SLICE]: SLICE_TEXT });
    await recordBoth(project);
    const before = await readExampleReplayVerdicts(project);
    await fs.writeFile(slicePathOnDisk(project), `# Punch\n\np.2, Punch Examples:\n${TIRED_LINE}\n`);

    const result = await reanchorExampleLedger(project);

    expect(result.moved).toEqual([]);
    expect(result.lost).toEqual([
      { exampleId: `${SLICE}:4`, slicePath: SLICE, lineText: READY_LINE, reason: 'text-gone' },
      { exampleId: `${SLICE}:5`, slicePath: SLICE, lineText: TIRED_LINE, reason: 'text-ambiguous' },
    ]);
    expect(await readExampleReplayVerdicts(project)).toEqual(before);
  });

  it('two records whose texts both lose their lines to the same one are both reported lost (#836)', () => {
    const slice = { path: SLICE, text: `# Punch\n\np.2, Punch Examples:\n\n\n${READY_LINE}\n` };
    const records = [
      recordFor(SLICE, 4, { lineText: READY_LINE }),
      recordFor(SLICE, 5, { lineText: READY_LINE }),
    ];

    expect(findUnanchoredExamples(records, [slice]).map((u) => [u.exampleId, u.reason])).toEqual([
      [`${SLICE}:4`, 'text-ambiguous'],
      [`${SLICE}:5`, 'text-ambiguous'],
    ]);
  });

  it('a move blocked only once another move is blocked is reported lost too (#836)', () => {
    const slice = { path: SLICE, text: `# Punch\n\n${READY_LINE}\n${TIRED_LINE}\n` };
    const records = [
      recordFor(SLICE, 2, { lineText: READY_LINE }),
      recordFor(SLICE, 3, { lineText: TIRED_LINE }),
      recordFor(SLICE, 4, { lineText: TIRED_LINE }),
    ];

    const unanchored = findUnanchoredExamples(records, [slice]);

    expect(unanchored.map((u) => [u.exampleId, u.reason])).toEqual([
      [`${SLICE}:2`, 'text-ambiguous'],
      [`${SLICE}:3`, 'text-ambiguous'],
    ]);
    expect(describeUnanchoredExamples(unanchored)[0]).toBe(
      `  ${SLICE}:2: its line "${READY_LINE}" is on several other lines, or its new line is kept by, ` +
        `or also wanted by, another example, so it cannot be placed.`,
    );
  });

  it('a record that may not move keeps its id, so no other record moves onto it (#836)', () => {
    const slice = { path: SLICE, text: `# Punch\n\n\n${READY_LINE}\n${TIRED_LINE}\n` };
    const records = [recordFor(SLICE, 3, { lineText: READY_LINE }), recordFor(SLICE, 4, { lineText: TIRED_LINE })];

    expect(findUnanchoredExamples(records, [slice], new Set([`${SLICE}:3`]))).toEqual([
      { exampleId: `${SLICE}:3`, slicePath: SLICE, lineText: READY_LINE, reason: 'text-ambiguous' },
    ]);
  });

  it('two records whose lines swapped both move, each to the other\'s line (#836)', async () => {
    const project = await makeProject({ [SLICE]: SLICE_TEXT });
    await recordBoth(project);
    await fs.writeFile(slicePathOnDisk(project), `# Punch\n\np.2, Punch Examples:\n${TIRED_LINE}\n${READY_LINE}\n`);

    const result = await reanchorExampleLedger(project);

    expect(result.lost).toEqual([]);
    expect(result.moved.map((m) => [m.from, m.to])).toEqual([
      [`${SLICE}:4`, `${SLICE}:5`],
      [`${SLICE}:5`, `${SLICE}:4`],
    ]);
  });

  it('verify-example-replay reports unanchored examples and sends a slice with a lost one back to pending', async () => {
    const project = await makeProject({ [SLICE]: SLICE_TEXT });
    await recordBoth(project);
    await insertSourceLine(project);
    const slice = await fs.readFile(slicePathOnDisk(project), 'utf-8');
    await fs.writeFile(slicePathOnDisk(project), slice.replace('become EXHAUSTED', 'become TIRED'));

    const result = await verifyExampleReplayCommand({ project, json: true });

    expect(result.unanchored).toEqual([
      { exampleId: `${SLICE}:4`, slicePath: SLICE, lineText: READY_LINE, reason: 'text-gone' },
      { exampleId: `${SLICE}:5`, slicePath: SLICE, lineText: TIRED_LINE, reason: 'moved', movedTo: 7 },
    ]);
    expect(result.slices.find((s) => s.slicePath === SLICE)?.pending).toBe(true);
    const printed = await printedReport(project);
    expect(printed).toContain('ingest-check');
    expect(printed).toContain(`${SLICE}:4`);
  });

  it('a slice whose records all merely moved stays recorded, and the report says ingest-check re-anchors them', async () => {
    const project = await makeProject({ [SLICE]: SLICE_TEXT });
    await recordBoth(project);
    await insertSourceLine(project);

    const result = await verifyExampleReplayCommand({ project, json: true });

    expect(result.unanchored.map((u) => u.reason)).toEqual(['moved', 'moved']);
    expect(result.slices.find((s) => s.slicePath === SLICE)?.pending).toBe(false);
  });
});

describe('a slice recorded with no worked examples (#370)', () => {
  let dir: string;

  beforeEach(async () => {
    dir = tempTree('bs-verify-example-none-');
  });

  const { makeProject, writeJson } = designProjectFixtures(() => dir);
  const { writeExtraction, writeTranslations } = exampleReturnWriters(writeJson);

  const SLICE = 'rulebook/03-terrain.md';
  const SLICE_TEXT = '# Terrain\n\np.3, Terrain:\n"Hills slow every unit that crosses them."\n';
  const EXAMPLE_LINE = 'Example (p.3): "A Crawler crossing a hill moves 1 space."';

  const slicePathOnDisk = (project: string) => join(project, DESIGN_DIR, SLICE);
  const sliceReport = async (project: string) =>
    (await verifyExampleReplayCommand({ project, json: true })).slices.find((s) => s.slicePath === SLICE);

  async function recordNoExamples(project: string): Promise<void> {
    const extraction = await writeExtraction('none-extraction.json', []);
    const translations = await writeTranslations('none-translations.json', []);
    await verifyExampleRecordCommand({ project, slicePath: SLICE, extraction, translations, json: true });
  }

  it('is no longer pending once recorded, and says so', async () => {
    const project = await makeProject({ [SLICE]: SLICE_TEXT });
    expect((await sliceReport(project))?.pending).toBe(true);

    await recordNoExamples(project);

    const slice = await sliceReport(project);
    expect(slice?.pending).toBe(false);
    expect(slice?.noWorkedExamples).toBe('recorded');
    expect(await readExampleReplayVerdicts(project)).toEqual([]);
    expect(await readSlicesWithoutExamples(project)).toEqual([
      expect.objectContaining({ slicePath: SLICE }),
    ]);
  });

  it('verify-example-record says the slice was recorded as having no worked examples', async () => {
    const project = await makeProject({ [SLICE]: SLICE_TEXT });
    const extraction = await writeExtraction('none-extraction.json', []);
    const translations = await writeTranslations('none-translations.json', []);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await verifyExampleRecordCommand({ project, slicePath: SLICE, extraction, translations });
      const printed = logSpy.mock.calls.map((c) => c.join(' ')).join('\n');
      expect(printed).toContain(`Recorded ${SLICE} as having no worked examples`);
    } finally {
      logSpy.mockRestore();
    }
  });

  it('is pending again once the lines the extractor reads change, and says why', async () => {
    const project = await makeProject({ [SLICE]: SLICE_TEXT });
    await recordNoExamples(project);
    await fs.writeFile(slicePathOnDisk(project), `${SLICE_TEXT}${EXAMPLE_LINE}\n`);

    const slice = await sliceReport(project);
    expect(slice?.pending).toBe(true);
    expect(slice?.noWorkedExamples).toBe('slice-changed');
    expect(await printedReport(project)).toContain(SLICE);
  });

  it('stays recorded when only lines the extractor never reads change (a Source line, say)', async () => {
    const project = await makeProject({ [SLICE]: SLICE_TEXT });
    await recordNoExamples(project);
    await fs.writeFile(
      slicePathOnDisk(project),
      SLICE_TEXT.replace('# Terrain\n', '# Terrain\n\nSource: rulebook/source/rules.pdf\n'),
    );

    expect((await sliceReport(project))?.pending).toBe(false);
  });

  it('recording examples later replaces the no-examples record, and recording none replaces the examples', async () => {
    const project = await makeProject({ [SLICE]: `${SLICE_TEXT}${EXAMPLE_LINE}\n` });
    await recordNoExamples(project);

    const extraction = await writeExtraction('one-extraction.json', [
      {
        lineNumber: 5,
        pageCitation: 'p.3, Terrain',
        kind: 'transition',
        sourceText: 'A Crawler crossing a hill moves 1 space.',
        setup: 'A Crawler stands before a hill.',
        action: 'The Crawler moves.',
        expected: 'It moves 1 space.',
      },
    ]);
    const translations = await writeTranslations('one-translations.json', [
      { slicePath: SLICE, lineNumber: 5, testCode: '', imports: [], verdictHint: 'unexecutable', unexecutableReason: 'no-matching-symbol' },
    ]);
    await verifyExampleRecordCommand({ project, slicePath: SLICE, extraction, translations, json: true });
    expect(await readSlicesWithoutExamples(project)).toEqual([]);
    expect((await readExampleReplayVerdicts(project)).map((r) => r.exampleId)).toEqual([`${SLICE}:5`]);

    await recordNoExamples(project);
    expect(await readExampleReplayVerdicts(project)).toEqual([]);
    expect((await readSlicesWithoutExamples(project)).map((s) => s.slicePath)).toEqual([SLICE]);
  });

  it('survives the other ledger writers: verify-example-run\'s upsert and ingest-check\'s re-anchoring', async () => {
    const project = await makeProject({
      [SLICE]: SLICE_TEXT,
      'rulebook/01-x.md': 'p.1, Definitions:\n"A worked example lives here."\n',
    });
    await recordNoExamples(project);
    await recordExampleReplayVerdicts(project, [
      recordFor('rulebook/01-x.md', 2, { lineText: '"A worked example lives here."' }),
    ]);
    await reanchorExampleLedger(project);

    expect((await readSlicesWithoutExamples(project)).map((s) => s.slicePath)).toEqual([SLICE]);
    expect((await sliceReport(project))?.pending).toBe(false);
  });

  it('a ledger that says a slice has examples AND has none is refused', async () => {
    const project = await makeProject({ [SLICE]: SLICE_TEXT });
    await recordNoExamples(project);
    await expect(
      recordExampleReplayVerdicts(project, [
        recordFor(SLICE, 4, { lineText: '"Hills slow every unit that crosses them."' }),
      ]),
    ).rejects.toThrow(new RegExp(`${SLICE}.*both`, 's'));
  });

  it('a slice with nothing for an extractor to read is not pending: there is nothing to check', async () => {
    const project = await makeProject({ [SLICE]: '# Terrain\n\nPlain prose only.\n' });

    const slice = await sliceReport(project);
    expect(slice?.notDispatchable).toBe('no-extractable-content');
    expect(slice?.pending).toBe(false);
  });
});

describe('a slice recorded with worked examples goes pending when its text changes (#835)', () => {
  let dir: string;

  beforeEach(async () => {
    dir = tempTree('bs-verify-example-changed-');
  });

  const { makeProject, writeJson } = designProjectFixtures(() => dir);
  const { writeExtraction, writeTranslations } = exampleReturnWriters(writeJson);

  const SLICE = 'rulebook/03-terrain.md';
  const SLICE_TEXT =
    '# Terrain\n\np.3, Terrain:\n"Hills slow every unit that crosses them."\n' +
    'Example (p.3): "A Crawler crossing a hill moves 1 space."\n';
  const SECOND_EXAMPLE = 'Example (p.3): "A Walker crossing a hill moves 2 spaces."';

  const slicePathOnDisk = (project: string) => join(project, DESIGN_DIR, SLICE);
  const sliceReport = async (project: string) =>
    (await verifyExampleReplayCommand({ project, json: true })).slices.find((s) => s.slicePath === SLICE);

  async function recordExamples(project: string, lineNumbers: number[]): Promise<void> {
    const extraction = await writeExtraction(
      'extraction.json',
      lineNumbers.map((lineNumber) => ({
        lineNumber,
        pageCitation: 'p.3, Terrain',
        kind: 'transition',
        sourceText: 'crossing a hill moves',
        setup: 'A unit stands before a hill.',
        action: 'The unit moves.',
        expected: 'It moves.',
      })),
    );
    const translations = await writeTranslations(
      'translations.json',
      lineNumbers.map((lineNumber) => ({
        slicePath: SLICE,
        lineNumber,
        testCode: '',
        imports: [],
        verdictHint: 'unexecutable',
        unexecutableReason: 'no-matching-symbol',
      })),
    );
    await verifyExampleRecordCommand({ project, slicePath: SLICE, extraction, translations, json: true });
  }

  it('is not pending while the lines the extractor reads are unchanged', async () => {
    const project = await makeProject({ [SLICE]: SLICE_TEXT });
    await recordExamples(project, [5]);

    expect((await sliceReport(project))?.pending).toBe(false);
  });

  it('is pending once a second worked example is added, says why, and is recorded again after re-extraction', async () => {
    const project = await makeProject({ [SLICE]: SLICE_TEXT });
    await recordExamples(project, [5]);
    await fs.writeFile(slicePathOnDisk(project), `${SLICE_TEXT}${SECOND_EXAMPLE}\n`);

    const changed = await sliceReport(project);
    expect(changed?.pending).toBe(true);
    expect(changed?.examples).toBe('slice-changed');
    expect(await printedReport(project)).toContain(`${SLICE}\n`);

    await recordExamples(project, [5, 6]);

    const rerecorded = await sliceReport(project);
    expect(rerecorded?.pending).toBe(false);
    expect(rerecorded?.examples).toBe('recorded');
  });

  it('keeps its extraction hash through verify-example-run\'s upsert and ingest-check\'s re-anchoring', async () => {
    const project = await makeProject({ [SLICE]: SLICE_TEXT });
    await recordExamples(project, [5]);
    const [record] = await readExampleReplayVerdicts(project);
    await recordExampleReplayVerdicts(project, [
      createExampleReplayRecord({ ...record, supportingQuoteLines: [...record.supportingQuoteLines] }),
    ]);
    await fs.writeFile(
      slicePathOnDisk(project),
      SLICE_TEXT.replace('# Terrain\n', '# Terrain\n\nSource: rulebook/source/rules.pdf\n'),
    );
    expect((await reanchorExampleLedger(project)).moved).toHaveLength(1);

    expect((await sliceReport(project))?.pending).toBe(false);
  });

  it('a record with no extraction hash leaves its slice pending: nothing says its extraction is current', async () => {
    const project = await makeProject({ [SLICE]: SLICE_TEXT });
    await recordExampleReplayVerdicts(project, [
      recordFor(SLICE, 5, { lineText: 'Example (p.3): "A Crawler crossing a hill moves 1 space."' }),
    ]);

    const slice = await sliceReport(project);
    expect(slice?.pending).toBe(true);
    expect(slice?.examples).toBe('slice-changed');
  });
});

describe('verifyExampleRecordCommand / verifyExampleReplayCommand — provenance gating (decision 12)', () => {
  let dir: string;

  beforeEach(async () => {
    dir = tempTree('bs-verify-example-provenance-');
  });

  const SLICE_TEXT =
    'p.2, Punch Examples:\n"If you are punched while READY, you become EXHAUSTED."\n';

  function extractionEntry() {
    return {
      lineNumber: 2,
      pageCitation: 'p.2, Punch Examples',
      kind: 'transition' as const,
      sourceText: 'If you are punched while READY, you become EXHAUSTED.',
      setup: 'Guard is READY.',
      action: 'Guard is punched.',
      expected: 'Guard becomes EXHAUSTED.',
      supportingQuoteLines: ['If you are punched while READY, you become EXHAUSTED.'],
    };
  }

  const { writeJson } = designProjectFixtures(() => dir);
  const { writeExtraction, writeTranslations } = exampleReturnWriters(writeJson);

  async function recordThenObserveFailure(project: string, slicePath: string) {
    const extractionPath = await writeExtraction('extraction.json', [extractionEntry()]);
    const translationPath = await writeTranslations('translations.json', [
      { slicePath, lineNumber: 2, testCode: TRANSLATION.testCode, imports: [], verdictHint: 'agrees' },
    ]);
    const result = await verifyExampleRecordCommand({
      project,
      slicePath,
      extraction: extractionPath,
      translations: translationPath,
    });
    const [notRun] = result.records;
    await recordExampleReplayVerdicts(project, [
      createExampleReplayRecord({
        ...notRun,
        supportingQuoteLines: [...notRun.supportingQuoteLines],
        verdict: 'disagrees',
        reason: 'The emitted test failed against the game.',
        observed: 'Guard remained READY.',
      }),
    ]);
    return result;
  }

  async function makeUnverifiedProject(): Promise<string> {
    const project = join(dir, 'unverified-project');
    await fs.mkdir(join(project, DESIGN_DIR, 'rulebook'), { recursive: true });
    await fs.writeFile(join(project, DESIGN_DIR, 'rulebook', '02-punch.md'), SLICE_TEXT);
    return project;
  }

  async function makeVerifiedProject(): Promise<string> {
    const project = join(dir, 'verified-project');
    const { bytes: sourceBuf } = await archiveRulebookSource(project);
    await fs.writeFile(join(project, 'rules.pdf'), sourceBuf);
    await fs.writeFile(join(project, DESIGN_DIR, 'rulebook', '02-punch.md'), SLICE_TEXT);
    return project;
  }

  async function makeUncoveredSliceProject(): Promise<string> {
    const project = join(dir, 'uncovered-project');
    const { bytes: sourceBuf } = await archiveRulebookSource(project);
    await fs.writeFile(join(project, 'rules.pdf'), sourceBuf);
    await fs.writeFile(join(project, 'cards.pdf'), Buffer.from('fake bytes for cards.pdf\n'));
    await fs.writeFile(join(project, DESIGN_DIR, 'rulebook', 'CARDS.md'), SLICE_TEXT);
    return project;
  }

  it('no archived source at all — every recorded "disagrees" carries quote-unverified, and the report never accuses the code', async () => {
    const project = await makeUnverifiedProject();
    const result = await recordThenObserveFailure(project, 'rulebook/02-punch.md');
    expect(result.provenance).toBe('quote-unverified');
    expect(result.records[0].provenance).toBe('quote-unverified');
    expect((await readExampleReplayVerdicts(project))[0].verdict).toBe('disagrees');

    const printed = await printedReport(project);
    expect(printed).toContain('not an accusation against the code');
  });

  it('archived source does not cover this slice — the same downgrade applies, and the report names the slice', async () => {
    const project = await makeUncoveredSliceProject();
    const result = await recordThenObserveFailure(project, 'rulebook/CARDS.md');
    expect(result.provenance).toBe('quote-unverified');

    const printed = await printedReport(project);
    expect(printed).toContain('rulebook/CARDS.md');
    expect(printed).toContain('not an accusation against the code');
  });

  it('a fully-verified project records the example as quote-verified, and a later "disagrees" keeps both', async () => {
    const project = await makeVerifiedProject();
    const result = await recordThenObserveFailure(project, 'rulebook/02-punch.md');
    expect(result.provenance).toBe('quote-verified');
    expect(result.records[0].provenance).toBe('quote-verified');
    const [observed] = await readExampleReplayVerdicts(project);
    expect(observed.verdict).toBe('disagrees');
    expect(observed.provenance).toBe('quote-verified');
  });

  it('createExampleReplayRecord throws when provenance is omitted', () => {
    expect(() =>
      createExampleReplayRecord({
        exampleId: 'rulebook/02-punch.md:2',
        slicePath: 'rulebook/02-punch.md',
        lineNumber: 2,
        lineText: '"If you are punched while READY, you become EXHAUSTED."',
        kind: 'transition',
        verdict: 'agrees',
        reason: 'ok',
        provenance: undefined as unknown as string,
      }),
    ).toThrow(/Invalid provenance/);
  });

  it('non-empty unarchivedSources — each basename appears in the report output', async () => {
    const project = await makeUncoveredSliceProject();
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const result = await verifyExampleReplayCommand({ project });
      expect(result.unarchivedSources).toEqual(['cards.pdf']);
      const printed = logSpy.mock.calls.map((c) => c.join(' ')).join('\n');
      expect(printed).toContain('cards.pdf');
    } finally {
      logSpy.mockRestore();
    }
  });
});

describe('verifyExampleTranslateCommand — translate', () => {
  let dir: string;

  beforeEach(async () => {
    dir = tempTree('bs-verify-example-translate-');
  });

  const SLICE_TEXT =
    'p.2, Punch Examples:\n' +
    '"If you are punched while READY, you become EXHAUSTED."\n' +
    '"If you are punched while EXHAUSTED, you stay EXHAUSTED."\n';

  async function makeProject(files: Record<string, string> = {}): Promise<string> {
    const project = join(dir, 'project');
    const withDefaults = {
      'rulebook/02-punch.md': SLICE_TEXT,
      'tsconfig.json': generateTsConfig(),
      'src/rules/index.ts':
        "export function checkPunch(input: { ready: boolean }): boolean {\n" +
        '  return input.ready;\n' +
        '}\n',
      ...files,
    };
    for (const [relPath, text] of Object.entries(withDefaults)) {
      const full = resolveDesignRelative(project, relPath);
      await fs.mkdir(dirname(full), { recursive: true });
      await fs.writeFile(full, text);
    }
    return project;
  }

  const { writeJson } = designProjectFixtures(() => dir);
  const { writeExtraction } = exampleReturnWriters(writeJson);

  function extractionEntry(overrides: Partial<Record<string, unknown>> = {}) {
    return {
      lineNumber: 2,
      pageCitation: 'p.2, Punch Examples',
      kind: 'transition',
      sourceText: 'If you are punched while READY, you become EXHAUSTED.',
      setup: 'Guard is READY.',
      action: 'Guard is punched.',
      expected: 'Guard becomes EXHAUSTED.',
      supportingQuoteLines: ['If you are punched while READY, you become EXHAUSTED.'],
      ...overrides,
    };
  }

  it('rejects a --slice-path that escapes rulebook/, naming rulebook, and emits no payload', async () => {
    const project = await makeProject();
    const extractionPath = await writeExtraction('extraction.json', [extractionEntry()]);

    await expect(
      verifyExampleTranslateCommand({
        project,
        slicePath: '../../../../etc/passwd',
        extraction: extractionPath,
      }),
    ).rejects.toThrow(/rulebook/);
  });

  it('names an example by the slice\'s rulebook/ path, however --slice-path spells it (#839)', async () => {
    const project = await makeProject();
    const extractionPath = await writeExtraction('extraction.json', [extractionEntry()]);

    const result = await verifyExampleTranslateCommand({
      project,
      slicePath: './rulebook/../rulebook/02-punch.md',
      extraction: extractionPath,
    });
    expect(result.payloads[0].exampleId).toBe('rulebook/02-punch.md:2');
  });

  it('each emitted exampleId deep-equals workedExampleId for its own entry, unaffected by changing the model-supplied text', async () => {
    const project = await makeProject();
    const extractionPath = await writeExtraction('extraction.json', [extractionEntry()]);

    const result = await verifyExampleTranslateCommand({
      project,
      slicePath: 'rulebook/02-punch.md',
      extraction: extractionPath,
    });
    expect(result.payloads).toHaveLength(1);
    expect(result.payloads[0].exampleId).toBe(
      workedExampleId({ slicePath: 'rulebook/02-punch.md', lineNumber: 2 }),
    );

    const extractionPath2 = await writeExtraction('extraction2.json', [
      extractionEntry({ expected: 'A totally different worded outcome.' }),
    ]);
    const result2 = await verifyExampleTranslateCommand({
      project,
      slicePath: 'rulebook/02-punch.md',
      extraction: extractionPath2,
    });
    expect(result2.payloads[0].exampleId).toBe(result.payloads[0].exampleId);
  });

  it('each emitted translationPayload is byte-equal to buildExampleTranslationPayload called directly with the same spec and surface', async () => {
    const project = await makeProject();
    const extractionPath = await writeExtraction('extraction.json', [extractionEntry()]);

    const result = await verifyExampleTranslateCommand({
      project,
      slicePath: 'rulebook/02-punch.md',
      extraction: extractionPath,
    });

    const api = await collectGameApiSurface(project);
    const spec = createWorkedExampleSpec({
      id: workedExampleId({ slicePath: 'rulebook/02-punch.md', lineNumber: 2 }),
      sliceText: SLICE_TEXT,
      returned: { ...extractionEntry(), slicePath: 'rulebook/02-punch.md', kind: 'transition' } as Parameters<
        typeof createWorkedExampleSpec
      >[0]['returned'],
    });
    expect(result.payloads[0].translationPayload).toBe(buildExampleTranslationPayload(spec, api));
    expect(result.apiSurfaceSymbolCount).toBe(api.exportedSymbols.length);
  });

  it('two returned entries sharing lineNumber throw naming both, emitting nothing', async () => {
    const project = await makeProject();
    const extractionPath = await writeExtraction('extraction.json', [
      extractionEntry({ sourceText: 'If you are punched while READY, you become EXHAUSTED.' }),
      extractionEntry({
        sourceText: 'If you are punched while EXHAUSTED, you stay EXHAUSTED.',
        expected: 'Guard stays EXHAUSTED.',
      }),
    ]);

    await expect(
      verifyExampleTranslateCommand({
        project,
        slicePath: 'rulebook/02-punch.md',
        extraction: extractionPath,
      }),
    ).rejects.toThrow(/two entries resolving to the same slicePath\+lineNumber/);
  });

  it('a fabricated --extraction lineNumber not among the slice\'s retained lines is rejected, naming the slice and value, emitting no payload', async () => {
    const project = await makeProject();
    const extractionPath = await writeExtraction('extraction.json', [
      extractionEntry({ lineNumber: 99 }),
    ]);

    await expect(
      verifyExampleTranslateCommand({
        project,
        slicePath: 'rulebook/02-punch.md',
        extraction: extractionPath,
      }),
    ).rejects.toThrow(/rulebook\/02-punch\.md:99.*never retained/s);
  });

  it('an example-inconsistent entry appears in notTranslated[] with its reason, builds no payload, and exit stays clean', async () => {
    const project = await makeProject();
    const extractionPath = await writeExtraction('extraction.json', [
      {
        lineNumber: 3,
        kind: 'example-inconsistent',
        reason: 'The printed text and the card art disagree about the resulting state.',
      },
    ]);

    const result = await verifyExampleTranslateCommand({
      project,
      slicePath: 'rulebook/02-punch.md',
      extraction: extractionPath,
    });
    expect(result.payloads).toEqual([]);
    expect(result.notTranslated).toEqual([
      {
        lineNumber: 3,
        reason: 'The printed text and the card art disagree about the resulting state.',
      },
    ]);
    expect(process.exitCode === undefined || process.exitCode === 0).toBe(true);
  });

  it('refuses a bare extraction array, naming the { "examples": [...] } shape (#319)', async () => {
    const project = await makeProject();
    const extractionPath = await writeJson('extraction.json', [extractionEntry()]);

    await expect(
      verifyExampleTranslateCommand({
        project,
        slicePath: 'rulebook/02-punch.md',
        extraction: extractionPath,
      }),
    ).rejects.toThrow(/\{ "examples": \[ \.\.\. \] \}/);
  });

  it('a zero-example extraction return produces zero payloads and exit stays clean', async () => {
    const project = await makeProject();
    const extractionPath = await writeExtraction('extraction.json', []);

    const result = await verifyExampleTranslateCommand({
      project,
      slicePath: 'rulebook/02-punch.md',
      extraction: extractionPath,
    });
    expect(result.payloads).toEqual([]);
    expect(result.notTranslated).toEqual([]);
    expect(process.exitCode === undefined || process.exitCode === 0).toBe(true);
  });

  it('writes nothing: the ledger file bytes/mtime are unchanged and no file is created under the project', async () => {
    const project = await makeProject();
    const extractionPath = await writeExtraction('extraction.json', [extractionEntry()]);

    const ledgerPath = exampleReplayLedgerPath(project);
    expect(await fs.readFile(ledgerPath, 'utf-8').catch(() => null)).toBeNull();

    const beforeFiles = new Set(
      (await fs.readdir(project, { recursive: true } as { recursive: true })) as string[],
    );

    await verifyExampleTranslateCommand({
      project,
      slicePath: 'rulebook/02-punch.md',
      extraction: extractionPath,
    });

    expect(await fs.readFile(ledgerPath, 'utf-8').catch(() => null)).toBeNull();
    const afterFiles = new Set(
      (await fs.readdir(project, { recursive: true } as { recursive: true })) as string[],
    );
    expect(afterFiles).toEqual(beforeFiles);
  });
});

describe('CHECK-06 — one derivation implementation (SC-3)', () => {
  const SHARED_SYMBOLS = [
    'buildExampleTranslationPayload',
    'buildExampleExtractionPayload',
    'collectGameApiSurface',
  ] as const;

  function declarationRe(name: string): RegExp {
    return new RegExp(`^export\\s+(?:async\\s+)?function\\s+${name}\\b`, 'gm');
  }

  async function walkNonTestTsFiles(dir: string): Promise<string[]> {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const files: string[] = [];
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules') continue;
        files.push(...(await walkNonTestTsFiles(full)));
      } else if (
        entry.isFile() &&
        entry.name.endsWith('.ts') &&
        !entry.name.endsWith('.test.ts')
      ) {
        files.push(full);
      }
    }
    return files;
  }

  const HERE = dirname(fileURLToPath(import.meta.url));
  const SRC_ROOT = join(HERE, '..', '..');

  async function collectDeclarationSites(): Promise<Map<string, string[]>> {
    const allFiles = await walkNonTestTsFiles(SRC_ROOT);
    const sites = new Map<string, string[]>();
    for (const name of SHARED_SYMBOLS) sites.set(name, []);
    for (const file of allFiles) {
      const text = await fs.readFile(file, 'utf-8');
      const relPath = relative(SRC_ROOT, file).split('\\').join('/');
      for (const name of SHARED_SYMBOLS) {
        if (declarationRe(name).test(text)) {
          sites.get(name)!.push(relPath);
        }
      }
    }
    return sites;
  }

  it('each shared symbol is declared exactly once across src/, in example-derivation.ts', async () => {
    const sites = await collectDeclarationSites();
    for (const name of SHARED_SYMBOLS) {
      expect(sites.get(name)).toEqual(['cli/commands/example-derivation.ts']);
    }
  });

  it('verify-example-replay.ts imports all three shared symbols from example-derivation.js, and declares none of them itself', async () => {
    const source = await fs.readFile(join(HERE, 'verify-example-replay.ts'), 'utf-8');
    for (const name of SHARED_SYMBOLS) {
      const importRe = new RegExp(
        `import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*'\\./example-derivation\\.js'`,
      );
      expect(source).toMatch(importRe);
    }
    expect(source).not.toMatch(/\bfunction\s+build\w*Payload\b/);
    expect(source).not.toMatch(/\bfunction\s+collect\w*ApiSurface\b/);
  });

  it('is a real detector: scanning a mutated COPY of example-derivation.ts (a duplicate declaration appended) reports 2 matches, never a real file on disk', async () => {
    const derivationPath = join(SRC_ROOT, 'cli', 'commands', 'example-derivation.ts');
    const realText = await fs.readFile(derivationPath, 'utf-8');
    const name = 'buildExampleTranslationPayload';

    const realMatches = [...realText.matchAll(declarationRe(name))];
    expect(realMatches).toHaveLength(1);

    const mutatedText =
      realText +
      `\nexport function ${name}(spec: unknown, api: unknown): string {\n  return '';\n}\n`;
    const mutatedMatches = [...mutatedText.matchAll(declarationRe(name))];
    expect(mutatedMatches).toHaveLength(2);
    expect(mutatedMatches.length).not.toBe(realMatches.length);
  });
});

describe('verify-example-record: an unreadable --extraction (#1110)', () => {
  it('names the file rather than calling it missing', async () => {
    const project = tempTree('bs-example-unreadable-');
    await fs.mkdir(join(project, DESIGN_DIR, 'rulebook'), { recursive: true });
    await fs.writeFile(join(project, DESIGN_DIR, 'rulebook', '01-setup.md'), '# Setup\n');
    const folder = join(project, 'extraction.json');
    await fs.mkdir(folder);
    await expect(
      verifyExampleRecordCommand({
        project,
        slicePath: 'rulebook/01-setup.md',
        extraction: folder,
        translations: join(project, 'translations.json'),
      }),
    ).rejects.toThrow(`Could not read ${folder} (EISDIR)`);
  });
});

describe('deferred-chunk worked examples and cross-chunk re-evaluation (#2079)', () => {
  let dir: string;

  beforeEach(() => {
    dir = tempTree('bs-example-deferred-chunk-');
  });

  const WALKTHROUGH_SLICE = 'rulebook/01-walkthrough.md';
  const WALKTHROUGH_TEXT = [
    '# Walkthrough',
    '',
    '## Turn 1: Room Resolution',
    'p.1, Turn 1:',
    '"Example: Armory grants +2 Ammo, clamped at 7."',
    '',
    '## Turn 2: Opening a Crate',
    'p.2, Turn 2:',
    '"Example: Storage opens a Small Crate for +1 Oxygen."',
    '',
    '## Turn 3: Image Sample',
    'Worked example content (p.3, panel -1-, verbatim from card art):',
    '"AMBIGUOUS ICON"',
    '',
  ].join('\n');

  const SKETCH_TEXT = [
    '# Sketch: Multi-Chunk Game',
    '',
    '## Ordered Chunk List',
    '',
    '### core-turn',
    '- What it builds: Core turn loop and Armory room resolution (+2 Ammo clamped at 7).',
    '- Citations: rulebook/01-walkthrough.md §"Turn 1: Room Resolution"',
    '- Depends on: none',
    '- Status (derived from chunks/core-turn/CHUNK.md): approved',
    '',
    '### opening-crates',
    '- What it builds: Storage room and Opening Crates resolution.',
    '- Citations: rulebook/01-walkthrough.md §"Turn 2: Opening a Crate"',
    '- Depends on: core-turn',
    '- Status (derived from chunks/opening-crates/CHUNK.md): proposed',
    '',
    '### conflict-encounter',
    '- What it builds: Alien conflict combat and retaliation.',
    '- Depends on: opening-crates',
    '- Status: proposed (sketch-level — no CHUNK.md yet)',
    '',
    '## Variants (deferred)',
    '- Hardcore mode: start with 2 Oxygen.',
    '',
  ].join('\n');

  const CORE_CHUNK_MD = [
    '# Chunk: core-turn',
    '',
    'Status: approved',
    '',
    '## Interpretation',
    '1. **Armory Room (+2 Ammo).** Resolving Armory grants +2 Ammo.',
    '   Source: rulebook/01-walkthrough.md §"Turn 1: Room Resolution"',
    '',
    '## Verified Against',
    '<!-- boardsmith:verified-against:begin -->',
    'Cited slices:',
    '',
    '| slice | sha256 |',
    '|---|---|',
    '| rulebook/01-walkthrough.md | 0000 |',
    '<!-- boardsmith:verified-against:end -->',
    '',
  ].join('\n');

  const CRATES_CHUNK_MD = [
    '# Chunk: opening-crates',
    '',
    'Status: proposed',
    '',
    '## Interpretation',
    '1. **Opening Crates.** Storage opens a Small Crate.',
    '   Source: rulebook/01-walkthrough.md §"Turn 2: Opening a Crate"',
    '',
  ].join('\n');

  const { writeJson } = designProjectFixtures(() => dir);
  const { writeExtraction, writeTranslations } = exampleReturnWriters(writeJson);

  async function makeMultiChunkProject(overrides: Record<string, string> = {}): Promise<string> {
    const project = join(dir, 'project');
    const files: Record<string, string> = {
      'SKETCH.md': SKETCH_TEXT,
      [WALKTHROUGH_SLICE]: WALKTHROUGH_TEXT,
      'chunks/core-turn/CHUNK.md': CORE_CHUNK_MD,
      'chunks/opening-crates/CHUNK.md': CRATES_CHUNK_MD,
      'tsconfig.json': generateTsConfig(),
      'src/rules/index.ts':
        'export function resolveArmory(ammo: number): number {\n  return Math.min(7, ammo + 2);\n}\n',
      ...overrides,
    };
    for (const [relPath, text] of Object.entries(files)) {
      const full = resolveDesignRelative(project, relPath);
      await fs.mkdir(dirname(full), { recursive: true });
      await fs.writeFile(full, text);
    }
    return project;
  }

  function walkthroughExtractionEntries() {
    return [
      {
        lineNumber: 5,
        pageCitation: 'p.1, Turn 1',
        kind: 'transition',
        sourceText: 'Example: Armory grants +2 Ammo, clamped at 7.',
        setup: 'Ammo is 6.',
        action: 'Resolve Armory.',
        expected: 'Ammo is 7.',
      },
      {
        lineNumber: 9,
        pageCitation: 'p.2, Turn 2',
        kind: 'transition',
        sourceText: 'Example: Storage opens a Small Crate for +1 Oxygen.',
        setup: 'Oxygen is 3.',
        action: 'Resolve Storage and pick +1 Oxygen.',
        expected: 'Oxygen is 4.',
      },
    ];
  }

  it('verify-example-replay --chunk attaches citedScope resolved from CHUNK.md sections, ignoring Verified Against', async () => {
    const project = await makeMultiChunkProject();
    const result = await verifyExampleReplayCommand({ project, chunk: 'core-turn', json: true });

    expect(result.slices).toHaveLength(1);
    expect(result.slices[0].citedScope).toEqual({
      wholeSlice: false,
      citations: ['§"Turn 1: Room Resolution"'],
      lineRanges: [{ section: 'Turn 1: Room Resolution', startLine: 3, endLine: 6 }],
      allCitationsResolved: true,
    });
  });

  it('verify-example-translate --chunk passes chunk scope, cited section bounds, and deferred unbuilt chunks', async () => {
    const project = await makeMultiChunkProject();
    const extractionPath = await writeExtraction('walkthrough-extraction.json', walkthroughExtractionEntries());

    const result = await verifyExampleTranslateCommand({
      project,
      slicePath: WALKTHROUGH_SLICE,
      extraction: extractionPath,
      chunk: 'core-turn',
      json: true,
    });

    expect(result.chunk).toBe('core-turn');
    expect(result.payloads).toHaveLength(2);

    const armoryPayload = result.payloads[0].translationPayload;
    const cratePayload = result.payloads[1].translationPayload;

    expect(armoryPayload).toContain('Current chunk: core-turn');
    expect(armoryPayload).toContain('Core turn loop and Armory room resolution');
    expect(armoryPayload).toContain('opening-crates');
    expect(armoryPayload).toContain('conflict-encounter');
    expect(armoryPayload).toContain('deferred-to-later-chunk');
    expect(armoryPayload).toContain('Hardcore mode: start with 2 Oxygen.');
    expect(armoryPayload).toMatch(/line 5.*INSIDE/i);

    expect(cratePayload).toContain('Current chunk: core-turn');
    expect(cratePayload).toContain('Storage room and Opening Crates resolution');
    expect(cratePayload).toContain('deferred-to-later-chunk');
    expect(cratePayload).toMatch(/line 9.*OUTSIDE/i);
  });

  it('verify-example-translate --chunk excludes already-verified chunks from the deferred list', async () => {
    const project = await makeMultiChunkProject({
      'chunks/core-turn/CHUNK.md': CORE_CHUNK_MD.replace('Status: approved', 'Status: verified'),
      'chunks/opening-crates/CHUNK.md': CRATES_CHUNK_MD.replace('Status: proposed', 'Status: approved'),
    });
    const extractionPath = await writeExtraction('walkthrough-extraction.json', walkthroughExtractionEntries());

    const result = await verifyExampleTranslateCommand({
      project,
      slicePath: WALKTHROUGH_SLICE,
      extraction: extractionPath,
      chunk: 'opening-crates',
      json: true,
    });

    const cratePayload = result.payloads[1].translationPayload;
    expect(cratePayload).toContain('Current chunk: opening-crates');
    expect(cratePayload).toMatch(/line 9.*INSIDE/i);
    expect(cratePayload).toContain('conflict-encounter');
    expect(cratePayload).not.toContain('- core-turn (');
  });

  it('verify-example-translate --chunk rejects a path-escaping or missing chunk', async () => {
    const project = await makeMultiChunkProject();
    const extractionPath = await writeExtraction('walkthrough-extraction.json', walkthroughExtractionEntries());

    await expect(
      verifyExampleTranslateCommand({
        project,
        slicePath: WALKTHROUGH_SLICE,
        extraction: extractionPath,
        chunk: '../../etc/passwd',
      }),
    ).rejects.toThrow(/resolves outside/);

    await expect(
      verifyExampleTranslateCommand({
        project,
        slicePath: WALKTHROUGH_SLICE,
        extraction: extractionPath,
        chunk: 'no-such-chunk',
      }),
    ).rejects.toThrow(/No chunk named "no-such-chunk"/);
  });

  it('re-offers previously deferred/unmodeled unexecutable examples on later chunks and whole-game replay, and replaces verdicts cleanly when re-recorded', async () => {
    const project = await makeMultiChunkProject();
    const extractionPath = await writeExtraction('walkthrough-extraction.json', walkthroughExtractionEntries());
    const chunk1Translations = await writeTranslations('chunk1-translations.json', [
      {
        slicePath: WALKTHROUGH_SLICE,
        lineNumber: 5,
        testCode: "it('Armory clamps at 7', () => { expect(7).toBe(7); });",
        imports: [],
        verdictHint: 'agrees',
      },
      {
        slicePath: WALKTHROUGH_SLICE,
        lineNumber: 9,
        testCode: '',
        imports: [],
        verdictHint: 'unexecutable',
        unexecutableReason: 'deferred-to-later-chunk',
      },
    ]);

    const rec1 = await verifyExampleRecordCommand({
      project,
      slicePath: WALKTHROUGH_SLICE,
      extraction: extractionPath,
      translations: chunk1Translations,
      chunk: 'core-turn',
      json: true,
    });
    expect(rec1.records.map((r) => [r.lineNumber, r.verdict, r.evaluatedForChunk])).toEqual([
      [5, 'not-run', 'core-turn'],
      [9, 'unexecutable', 'core-turn'],
    ]);
    expect(rec1.records[1].reason).toMatch(/^deferred-to-later-chunk: /);

    // Same chunk stays settled (not pending again)
    const replaySameChunk = await verifyExampleReplayCommand({ project, chunk: 'core-turn', json: true });
    expect(replaySameChunk.slices[0].pending).toBe(false);
    expect(replaySameChunk.slices[0].examples).toBe('recorded');

    // Explicit --recheck-unexecutable forces re-evaluation even on the same chunk
    const replayForce = await verifyExampleReplayCommand({
      project,
      chunk: 'core-turn',
      recheckUnexecutable: true,
      json: true,
    });
    expect(replayForce.slices[0].pending).toBe(true);
    expect(replayForce.slices[0].examples).toBe('unexecutable-recheck');
    expect(replayForce.slices[0].recheckableExamples).toEqual([`${WALKTHROUGH_SLICE}:9`]);

    // Later chunk citing the same slice sees the deferred example as pending again
    const replayLaterChunk = await verifyExampleReplayCommand({
      project,
      chunk: 'opening-crates',
      json: true,
    });
    expect(replayLaterChunk.slices[0].pending).toBe(true);
    expect(replayLaterChunk.slices[0].examples).toBe('unexecutable-recheck');
    expect(replayLaterChunk.slices[0].recheckableExamples).toEqual([`${WALKTHROUGH_SLICE}:9`]);

    // Whole-game replay (no --chunk) also refuses to treat a deferred-to-later-chunk verdict as settled
    const replayWholeGame = await verifyExampleReplayCommand({ project, json: true });
    expect(replayWholeGame.slices[0].pending).toBe(true);
    expect(replayWholeGame.slices[0].examples).toBe('unexecutable-recheck');

    // Chunk 2 translates line 9 and re-records cleanly, replacing the old unexecutable verdict
    const chunk2Translations = await writeTranslations('chunk2-translations.json', [
      {
        slicePath: WALKTHROUGH_SLICE,
        lineNumber: 5,
        testCode: "it('Armory clamps at 7', () => { expect(7).toBe(7); });",
        imports: [],
        verdictHint: 'agrees',
      },
      {
        slicePath: WALKTHROUGH_SLICE,
        lineNumber: 9,
        testCode: "it('Storage grants +1 Oxygen', () => { expect(4).toBe(4); });",
        imports: [],
        verdictHint: 'agrees',
      },
    ]);
    await verifyExampleRecordCommand({
      project,
      slicePath: WALKTHROUGH_SLICE,
      extraction: extractionPath,
      translations: chunk2Translations,
      chunk: 'opening-crates',
      json: true,
    });

    const after = await readExampleReplayVerdicts(project);
    expect(after.map((r) => [r.lineNumber, r.verdict, r.evaluatedForChunk])).toEqual([
      [5, 'not-run', 'opening-crates'],
      [9, 'not-run', 'opening-crates'],
    ]);

    const replayChunk2After = await verifyExampleReplayCommand({
      project,
      chunk: 'opening-crates',
      json: true,
    });
    expect(replayChunk2After.slices[0].pending).toBe(false);
    expect(replayChunk2After.slices[0].examples).toBe('recorded');
  });

  it('re-offers unmodeled-component-state on later chunks, but does not churn on image-derived-indeterminate unless --recheck-unexecutable is passed', async () => {
    const project = await makeMultiChunkProject();
    const extractionPath = await writeExtraction('img-extraction.json', [
      {
        lineNumber: 13,
        pageCitation: 'p.3, panel -1-',
        kind: 'predicate',
        sourceText: 'AMBIGUOUS ICON',
        setup: 'Card art shows an icon.',
        expected: 'Some effect happens.',
      },
    ]);
    const translationsPath = await writeTranslations('img-translations.json', [
      {
        slicePath: WALKTHROUGH_SLICE,
        lineNumber: 13,
        testCode: '',
        imports: [],
        verdictHint: 'unexecutable',
        unexecutableReason: 'image-derived-indeterminate',
      },
    ]);

    await verifyExampleRecordCommand({
      project,
      slicePath: WALKTHROUGH_SLICE,
      extraction: extractionPath,
      translations: translationsPath,
      chunk: 'core-turn',
      json: true,
    });

    const laterWithoutFlag = await verifyExampleReplayCommand({
      project,
      chunk: 'opening-crates',
      json: true,
    });
    expect(laterWithoutFlag.slices[0].pending).toBe(false);

    const laterWithFlag = await verifyExampleReplayCommand({
      project,
      chunk: 'opening-crates',
      recheckUnexecutable: true,
      json: true,
    });
    expect(laterWithFlag.slices[0].pending).toBe(true);
    expect(laterWithFlag.slices[0].examples).toBe('unexecutable-recheck');

    // Now test unmodeled-component-state recorded in chunk 1: later chunk DOES re-offer it
    const unmodeledTranslations = await writeTranslations('unmodeled-translations.json', [
      {
        slicePath: WALKTHROUGH_SLICE,
        lineNumber: 13,
        testCode: '',
        imports: [],
        verdictHint: 'unexecutable',
        unexecutableReason: 'unmodeled-component-state',
      },
    ]);
    await verifyExampleRecordCommand({
      project,
      slicePath: WALKTHROUGH_SLICE,
      extraction: extractionPath,
      translations: unmodeledTranslations,
      chunk: 'core-turn',
      json: true,
    });

    const laterUnmodeled = await verifyExampleReplayCommand({
      project,
      chunk: 'opening-crates',
      json: true,
    });
    expect(laterUnmodeled.slices[0].pending).toBe(true);
    expect(laterUnmodeled.slices[0].examples).toBe('unexecutable-recheck');
  });
});
