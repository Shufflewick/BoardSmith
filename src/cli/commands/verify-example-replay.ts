import {
  chunkSlugs,
  designChunksDir,
  designPath,
  designRulebookDir,
  readChunkMdIfExists,
  SKETCH_MD,
} from '../lib/project-paths.js';
import { sha256Hex } from '../lib/hash.js';
import { promises as fs } from 'node:fs';
import { readIfExists } from '../lib/read-if-exists.js';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { styleText } from 'node:util';
import { withLedgerLock } from '../lib/ledger-lock.js';
import {
  fieldWithFenceMarker,
  readFencedJsonLedger,
  writeFencedJsonLedger,
  type FencedJsonLedgerFile,
} from '../lib/fenced-json-ledger.js';
import { readLiveSlices } from './rulebook-sources.js';
import {
  readSliceArgument,
  parseSubagentJsonInput,
  type SubagentJsonParseResult,
} from './verify-derive-check.js';
import { resolveCitedSlices, withoutVerifiedAgainst } from './chunk-provenance.js';
import { readStatus } from './chunk-signoff.js';
import { parseSketchChunks, type SketchChunk } from './sketch-chunks.js';
import { extractSection, stripHtmlComments } from './build-manifest.js';
import { QuoteVerifiedProvenance } from './verify-enumerate.js';
import {
  WORKED_EXAMPLE_KINDS,
  workedExampleId,
  buildExampleExtractionPayload,
  buildExampleTranslationPayload,
  collectGameApiSurface,
  createWorkedExampleSpec,
  collectWorkedExampleSpecs,
  assertValidExampleLineNumbers,
  resolveCitedSliceScope,
  type CitedSliceScope,
  type DeferredChunkSummary,
  type ExampleExtractionPayload,
  type ExampleTranslationChunkScope,
  type WorkedExampleKind,
  type WorkedExampleSpec,
} from './example-derivation.js';
import { projectDirOption } from '../lib/user-path.js';
import { isRecord } from '../../utils/is-record.js';

const EXAMPLE_REPLAY_VERDICTS = Object.freeze([
  'agrees',
  'disagrees',
  'example-inconsistent',
  'unexecutable',
  'not-run',
] as const);

export type ExampleReplayVerdict = (typeof EXAMPLE_REPLAY_VERDICTS)[number];

const TRANSLATED_VERDICTS: readonly ExampleReplayVerdict[] = Object.freeze([
  'not-run',
  'agrees',
  'disagrees',
]);

function isExampleReplayVerdict(value: string): value is ExampleReplayVerdict {
  return (EXAMPLE_REPLAY_VERDICTS as readonly string[]).includes(value);
}

export type ExampleReplayProvenance = 'quote-verified' | 'quote-unverified';

const EXAMPLE_REPLAY_PROVENANCE_VALUES: readonly ExampleReplayProvenance[] = Object.freeze([
  'quote-verified',
  'quote-unverified',
]);

function isExampleReplayProvenance(value: string): value is ExampleReplayProvenance {
  return (EXAMPLE_REPLAY_PROVENANCE_VALUES as readonly string[]).includes(value);
}

const EXAMPLE_REPLAY_LEDGER_BEGIN = '<!-- boardsmith:example-replay-verdicts:begin -->';
export const EXAMPLE_REPLAY_LEDGER_END = '<!-- boardsmith:example-replay-verdicts:end -->';

const EXAMPLE_REPLAY_RECORD_KINDS = Object.freeze([
  ...WORKED_EXAMPLE_KINDS,
  'example-inconsistent',
] as const);

export interface ExampleTranslation {
  readonly pageCitation: string;
  readonly sourceText: string;
  readonly testCode: string;
  readonly imports: readonly string[];
}

export interface ExampleReplayRecord {
  readonly exampleId: string;
  readonly slicePath: string;
  readonly lineNumber: number;
  readonly lineText: string;
  readonly kind: WorkedExampleKind | 'example-inconsistent';
  readonly verdict: ExampleReplayVerdict;
  readonly reason: string;
  readonly expected: string;
  readonly observed: string;
  readonly contradictionA: string;
  readonly contradictionB: string;
  readonly supportingQuoteLines: readonly string[];
  readonly provenance: ExampleReplayProvenance;
  readonly recordedAt: string;
  readonly testFilePath?: string;
  readonly translation?: ExampleTranslation;
  readonly extractionHash?: string;
  readonly evaluatedForChunk?: string;
}

export function createExampleReplayRecord(input: {
  exampleId: string;
  slicePath: string;
  lineNumber: number;
  lineText: string;
  kind: string;
  verdict: string;
  reason: string;
  expected?: string;
  observed?: string;
  contradictionA?: string;
  contradictionB?: string;
  supportingQuoteLines?: string[];
  provenance: string;
  recordedAt?: string;
  testFilePath?: string;
  translation?: ExampleTranslation;
  extractionHash?: string;
  evaluatedForChunk?: string;
}): ExampleReplayRecord {
  const location = `${input.slicePath}:${input.lineNumber}`;

  if (!isExampleReplayVerdict(input.verdict)) {
    throw new Error(
      `Invalid verdict "${input.verdict}" for ${location}.\n` +
        `Expected one of: ${EXAMPLE_REPLAY_VERDICTS.join(', ')}.`,
    );
  }
  if (!(EXAMPLE_REPLAY_RECORD_KINDS as readonly string[]).includes(input.kind)) {
    throw new Error(
      `Invalid kind "${input.kind}" for the example-replay record at ${location}.\n` +
        `Expected one of: ${EXAMPLE_REPLAY_RECORD_KINDS.join(', ')}.`,
    );
  }
  if (!isExampleReplayProvenance(input.provenance)) {
    throw new Error(
      `Invalid provenance "${input.provenance}" for ${location}.\n` +
        `Expected one of: ${EXAMPLE_REPLAY_PROVENANCE_VALUES.join(', ')}.`,
    );
  }
  assertReasonAndLineText(location, input.reason, input.lineText);
  const extractionHash = optionalExtractionHash(location, input.extractionHash);

  const expected = input.expected ?? '';
  const observed = input.observed ?? '';
  const contradictionA = input.contradictionA ?? '';
  const contradictionB = input.contradictionB ?? '';
  const supportingQuoteLines = input.supportingQuoteLines ?? [];

  if (
    input.verdict === 'disagrees' &&
    (expected.trim().length === 0 || observed.trim().length === 0)
  ) {
    throw new Error(
      `${location}'s "disagrees" verdict is missing its expected/observed outcome.\n` +
        `A disagreement must cite BOTH the expected outcome and the observed outcome, verbatim ` +
        `— a disagreement citing neither is not a valid record.`,
    );
  }
  if (
    input.verdict === 'example-inconsistent' &&
    (contradictionA.trim().length === 0 || contradictionB.trim().length === 0)
  ) {
    throw new Error(
      `${location}'s "example-inconsistent" verdict is missing one of its contradicting excerpts.\n` +
        `An example-inconsistent finding must cite BOTH contradicting verbatim excerpts ` +
        `(contradictionA and contradictionB) — citing only one is not a valid record.`,
    );
  }

  const translation = input.translation;
  assertTranslationFitsVerdict(location, input.verdict, translation);

  const fenceCheckFields: [string, string][] = [
    ['reason', input.reason],
    ['lineText', input.lineText],
    ['expected', expected],
    ['observed', observed],
    ['contradictionA', contradictionA],
    ['contradictionB', contradictionB],
    ...(input.testFilePath ? ([['testFilePath', input.testFilePath]] as [string, string][]) : []),
    ...(input.evaluatedForChunk
      ? ([['evaluatedForChunk', input.evaluatedForChunk]] as [string, string][])
      : []),
    ...supportingQuoteLines.map((line, i): [string, string] => [`supportingQuoteLines[${i}]`, line]),
    ...translationFenceFields(translation),
  ];
  const fenced = fieldWithFenceMarker(fenceCheckFields, [EXAMPLE_REPLAY_LEDGER_BEGIN, EXAMPLE_REPLAY_LEDGER_END]);
  if (fenced) {
    throw new Error(
      `${location}'s ${fenced.field} contains a ledger fence marker.\n` +
        `Re-dispatch the subagent; an example-replay field may never carry the ledger's own ` +
        `delimiters.`,
    );
  }

  const expectedId = workedExampleId({ slicePath: input.slicePath, lineNumber: input.lineNumber });
  if (input.exampleId !== expectedId) {
    throw new Error(
      `The example-replay record's exampleId "${input.exampleId}" does not match ` +
        `workedExampleId({ slicePath: "${input.slicePath}", lineNumber: ${input.lineNumber} }) ` +
        `("${expectedId}").\n` +
        `exampleId must be caller-assigned from the example's own slicePath/lineNumber — never a ` +
        `model-supplied value.`,
    );
  }

  return Object.freeze({
    exampleId: input.exampleId,
    slicePath: input.slicePath,
    lineNumber: input.lineNumber,
    lineText: input.lineText,
    kind: input.kind as WorkedExampleKind | 'example-inconsistent',
    verdict: input.verdict,
    reason: input.reason,
    expected,
    observed,
    contradictionA,
    contradictionB,
    supportingQuoteLines: Object.freeze([...supportingQuoteLines]),
    provenance: input.provenance,
    recordedAt: input.recordedAt ?? new Date().toISOString(),
    ...(input.testFilePath ? { testFilePath: input.testFilePath } : {}),
    ...(translation ? { translation: frozenTranslation(translation) } : {}),
    ...extractionHash,
    ...(input.evaluatedForChunk ? { evaluatedForChunk: input.evaluatedForChunk } : {}),
  });
}

function optionalExtractionHash(location: string, hash: string | undefined): { extractionHash?: string } {
  if (hash === undefined) return {};
  if (!SHA256_HEX_RE.test(hash)) {
    throw new Error(
      `${location}'s extractionHash is not a SHA-256 hex digest.\n` +
        `Record the slice again with verify-example-record, which computes it.`,
    );
  }
  return { extractionHash: hash };
}

function assertReasonAndLineText(location: string, reason: string, lineText: string): void {
  if (reason.trim().length === 0) {
    throw new Error(
      `${location}'s verdict has no recorded reason.\n` +
        `The reason is the artifact this check exists to produce — a verdict label with no ` +
        `reason is not a valid record.`,
    );
  }
  if (lineText.trim().length === 0) {
    throw new Error(
      `${location} carries no lineText, the text of the slice line the example was recorded on.\n` +
        `Without it a record cannot be checked against its slice once the slice changes. Record ` +
        `the slice again with verify-example-record, which stores it.`,
    );
  }
}

function assertTranslationFitsVerdict(
  location: string,
  verdict: ExampleReplayVerdict,
  translation: ExampleTranslation | undefined,
): void {
  const translated = TRANSLATED_VERDICTS.includes(verdict);
  if (translated && translation === undefined) {
    throw new Error(
      `${location}'s "${verdict}" verdict carries no translated test.\n` +
        `A "${verdict}" record is about a test the translator wrote, so it must carry that test ` +
        `(its testCode and imports) — record it through verify-example-record.`,
    );
  }
  if (!translated && translation !== undefined) {
    throw new Error(
      `${location}'s "${verdict}" verdict carries a translated test.\n` +
        `Only a not-run, agrees or disagrees record is backed by a test.`,
    );
  }
}

function translationFenceFields(translation: ExampleTranslation | undefined): [string, string][] {
  if (translation === undefined) return [];
  return [
    ['translation.pageCitation', translation.pageCitation],
    ['translation.sourceText', translation.sourceText],
    ['translation.testCode', translation.testCode],
    ...translation.imports.map((imp, i): [string, string] => [`translation.imports[${i}]`, imp]),
  ];
}

function frozenTranslation(translation: ExampleTranslation): ExampleTranslation {
  return Object.freeze({
    pageCitation: translation.pageCitation,
    sourceText: translation.sourceText,
    testCode: translation.testCode,
    imports: Object.freeze([...translation.imports]),
  });
}

export interface SliceWithoutExamplesRecord {
  readonly slicePath: string;
  readonly noWorkedExamples: true;
  readonly extractionHash: string;
  readonly recordedAt: string;
}

// Hashes line text without line numbers, so a moved line or an added Source: line leaves it unchanged.
function sliceExtractionHash(slice: { path: string; text: string }): string {
  const { lines } = buildExampleExtractionPayload(slice);
  return sha256Hex(lines.map((l) => l.text).join('\n'));
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

function createSliceWithoutExamplesRecord(input: {
  slicePath: string;
  extractionHash: string;
  recordedAt?: string;
}): SliceWithoutExamplesRecord {
  if (input.slicePath.trim().length === 0) {
    throw new Error('A no-worked-examples record names no slicePath.');
  }
  if (!SHA256_HEX_RE.test(input.extractionHash)) {
    throw new Error(
      `${input.slicePath}'s no-worked-examples record has no valid extractionHash.\n` +
        `Record the slice again with verify-example-record, which computes it.`,
    );
  }
  return Object.freeze({
    slicePath: input.slicePath,
    noWorkedExamples: true,
    extractionHash: input.extractionHash,
    recordedAt: input.recordedAt ?? new Date().toISOString(),
  });
}

export function exampleReplayLedgerPath(projectDir: string): string {
  return join(designRulebookDir(projectDir), '.example-replay', 'EXAMPLE-VERDICTS.md');
}

function exampleReplayKey(r: Pick<ExampleReplayRecord, 'exampleId'>): string {
  return r.exampleId;
}

interface ExampleReplayLedger {
  records: ExampleReplayRecord[];
  slicesWithoutExamples: SliceWithoutExamplesRecord[];
}

function assertOneAnswerPerSlice(ledger: ExampleReplayLedger, where: string): void {
  const withExamples = new Set(ledger.records.map((r) => r.slicePath));
  const seen = new Set<string>();
  for (const { slicePath } of ledger.slicesWithoutExamples) {
    if (withExamples.has(slicePath) || seen.has(slicePath)) {
      throw new Error(
        `${where} records ${slicePath} both as having worked examples and as having none, or as ` +
          `having none twice.\nRecord the slice again with verify-example-record, which replaces ` +
          `everything the ledger holds for it.`,
      );
    }
    seen.add(slicePath);
  }
}

async function writeExampleReplayLedger(
  projectDir: string,
  ledger: ExampleReplayLedger,
): Promise<{ ledgerPath: string }> {
  const file = exampleReplayLedgerFile(projectDir);
  assertOneAnswerPerSlice(ledger, `The example-replay ledger write to ${relative(projectDir, file.path)}`);
  return writeFencedJsonLedger(file, [
    ...ledger.records,
    ...[...ledger.slicesWithoutExamples].sort((a, b) => a.slicePath.localeCompare(b.slicePath)),
  ]);
}

async function withExampleReplayLedgerLock<T>(projectDir: string, work: () => Promise<T>): Promise<T> {
  const ledgerPath = exampleReplayLedgerPath(projectDir);
  await fs.mkdir(dirname(ledgerPath), { recursive: true });
  return withLedgerLock(ledgerPath, work);
}

export async function recordExampleReplayVerdicts(
  projectDir: string,
  records: ExampleReplayRecord[],
): Promise<{ ledgerPath: string }> {
  return withExampleReplayLedgerLock(projectDir, async () => {
    const existing = await readExampleReplayLedger(projectDir);
    const incomingKeys = new Set(records.map((r) => exampleReplayKey(r)));
    return writeExampleReplayLedger(projectDir, {
      records: [...existing.records.filter((r) => !incomingKeys.has(exampleReplayKey(r))), ...records],
      slicesWithoutExamples: existing.slicesWithoutExamples,
    });
  });
}

// Replaces the whole slice rather than upserting by id: an example at a line the new extraction no longer names must go (#350).
async function replaceSliceExampleReplayVerdicts(
  projectDir: string,
  slicePath: string,
  recorded: { records: ExampleReplayRecord[] } | { noExamples: SliceWithoutExamplesRecord },
): Promise<{ ledgerPath: string }> {
  return withExampleReplayLedgerLock(projectDir, async () => {
    const existing = await readExampleReplayLedger(projectDir);
    return writeExampleReplayLedger(projectDir, {
      records: [
        ...existing.records.filter((r) => r.slicePath !== slicePath),
        ...('records' in recorded ? recorded.records : []),
      ],
      slicesWithoutExamples: [
        ...existing.slicesWithoutExamples.filter((s) => s.slicePath !== slicePath),
        ...('noExamples' in recorded ? [recorded.noExamples] : []),
      ],
    });
  });
}

// Every line goes back through the record constructors, so a hand-edited ledger fails loudly; never cast to the record type.
async function readExampleReplayLedger(projectDir: string): Promise<ExampleReplayLedger> {
  const file = exampleReplayLedgerFile(projectDir);
  const relLedgerPath = relative(projectDir, file.path);
  const lines = await readFencedJsonLedger(file, (r) =>
    isPreLineTextRecord(r) ? PRE_LINE_TEXT : readLedgerLine(r),
  );
  const preLineText = lines.filter((line) => line === PRE_LINE_TEXT).length;
  if (preLineText > 0) {
    throw new Error(
      `The example-replay ledger at ${relLedgerPath} has ${preLineText} record(s) written before ` +
        `records carried lineText, the text of the slice line each example cites.\n` +
        `Delete the ledger and record every slice's examples again: verify-example-replay reports ` +
        `each slice pending, and the build's test step records it.`,
    );
  }
  return partitionLedgerLines(lines.filter((line) => line !== PRE_LINE_TEXT), relLedgerPath);
}

const PRE_LINE_TEXT = Symbol('pre-lineText record');

function isPreLineTextRecord(r: Record<string, unknown>): boolean {
  return !isSliceWithoutExamplesLine(r) && r.lineText === undefined;
}

function readLedgerLine(
  r: Record<string, unknown>,
): ExampleReplayRecord | SliceWithoutExamplesRecord {
  return isSliceWithoutExamplesLine(r) ? readSliceWithoutExamplesLine(r) : readExampleRecordLine(r);
}

function partitionLedgerLines(
  lines: readonly (ExampleReplayRecord | SliceWithoutExamplesRecord)[],
  relLedgerPath: string,
): ExampleReplayLedger {
  const ledger: ExampleReplayLedger = { records: [], slicesWithoutExamples: [] };
  for (const line of lines) {
    if ('noWorkedExamples' in line) ledger.slicesWithoutExamples.push(line);
    else ledger.records.push(line);
  }
  assertOneAnswerPerSlice(ledger, `The example-replay ledger at ${relLedgerPath}`);
  return ledger;
}

function exampleReplayLedgerFile(projectDir: string): FencedJsonLedgerFile {
  return {
    projectDir,
    path: exampleReplayLedgerPath(projectDir),
    begin: EXAMPLE_REPLAY_LEDGER_BEGIN,
    end: EXAMPLE_REPLAY_LEDGER_END,
    name: 'example-replay',
    remedy: 'Delete the file to re-run CHECK-06 from scratch.',
    heading: '# Example Replay Verdicts (CHECK-06) — project-level, not scoped to any run',
  };
}

function isSliceWithoutExamplesLine(r: Record<string, unknown>): boolean {
  return r.noWorkedExamples !== undefined;
}

export async function readExampleReplayVerdicts(
  projectDir: string,
): Promise<ExampleReplayRecord[]> {
  return (await readExampleReplayLedger(projectDir)).records;
}

export async function readSlicesWithoutExamples(
  projectDir: string,
): Promise<SliceWithoutExamplesRecord[]> {
  return (await readExampleReplayLedger(projectDir)).slicesWithoutExamples;
}

function readSliceWithoutExamplesLine(r: Record<string, unknown>): SliceWithoutExamplesRecord {
  if (r.noWorkedExamples !== true) {
    throw new Error('its noWorkedExamples must be true.');
  }
  return createSliceWithoutExamplesRecord({
    slicePath: String(r.slicePath ?? ''),
    extractionHash: String(r.extractionHash ?? ''),
    recordedAt: r.recordedAt !== undefined ? String(r.recordedAt) : undefined,
  });
}

function readExampleRecordLine(r: Record<string, unknown>): ExampleReplayRecord {
  return createExampleReplayRecord({
    exampleId: String(r.exampleId ?? ''),
    slicePath: String(r.slicePath ?? ''),
    lineNumber: Number(r.lineNumber),
    lineText: String(r.lineText ?? ''),
    kind: String(r.kind ?? ''),
    verdict: String(r.verdict ?? ''),
    reason: String(r.reason ?? ''),
    expected: r.expected !== undefined ? String(r.expected) : '',
    observed: r.observed !== undefined ? String(r.observed) : '',
    contradictionA: r.contradictionA !== undefined ? String(r.contradictionA) : '',
    contradictionB: r.contradictionB !== undefined ? String(r.contradictionB) : '',
    supportingQuoteLines: Array.isArray(r.supportingQuoteLines)
      ? (r.supportingQuoteLines as string[])
      : [],
    provenance: String(r.provenance ?? ''),
    recordedAt: r.recordedAt !== undefined ? String(r.recordedAt) : undefined,
    testFilePath: r.testFilePath !== undefined ? String(r.testFilePath) : undefined,
    translation: readLedgerTranslation(r.translation),
    extractionHash: r.extractionHash !== undefined ? String(r.extractionHash) : undefined,
    evaluatedForChunk: r.evaluatedForChunk !== undefined ? String(r.evaluatedForChunk) : undefined,
  });
}

function readLedgerTranslation(raw: unknown): ExampleTranslation | undefined {
  if (raw === undefined) return undefined;
  const t = (raw ?? {}) as Record<string, unknown>;
  if (
    typeof t.pageCitation !== 'string' ||
    typeof t.sourceText !== 'string' ||
    typeof t.testCode !== 'string' ||
    !Array.isArray(t.imports) ||
    !t.imports.every((imp) => typeof imp === 'string')
  ) {
    throw new Error(
      'its translation must carry string pageCitation, sourceText and testCode, and an imports ' +
        'array of strings.',
    );
  }
  return {
    pageCitation: t.pageCitation,
    sourceText: t.sourceText,
    testCode: t.testCode,
    imports: t.imports as string[],
  };
}

interface UnanchoredExample {
  exampleId: string;
  slicePath: string;
  lineText: string;
  reason: 'moved' | 'text-gone' | 'text-ambiguous';
  movedTo?: number;
}

type LostExample = Omit<UnanchoredExample, 'movedTo'> & {
  reason: 'text-gone' | 'text-ambiguous';
};

export function findUnanchoredExamples(
  records: readonly ExampleReplayRecord[],
  slices: readonly { path: string; text: string }[],
  movable?: ReadonlySet<string>,
): UnanchoredExample[] {
  const linesBySlice = new Map(slices.map((s) => [s.path, s.text.split('\n').map((l) => l.trim())]));
  const foundAt = new Map<ExampleReplayRecord, number[]>();
  for (const r of records) {
    const lines = linesBySlice.get(r.slicePath);
    if (lines === undefined || lines[r.lineNumber - 1] === r.lineText) continue;
    if (movable !== undefined && !movable.has(r.exampleId)) continue;
    foundAt.set(r, lines.flatMap((line, i) => (line === r.lineText ? [i + 1] : [])));
  }
  // A move onto an id another record keeps, or another move also takes, would give two records one id (#836).
  let movers = [...foundAt].flatMap(([r, at]) =>
    at.length === 1 ? [{ r, to: workedExampleId({ slicePath: r.slicePath, lineNumber: at[0] }) }] : [],
  );
  for (;;) {
    const moving = new Set(movers.map((m) => m.r));
    const held = new Set(records.filter((r) => !moving.has(r)).map((r) => r.exampleId));
    const targets = movers.map((m) => m.to);
    const safe = movers.filter((m) => !held.has(m.to) && targets.indexOf(m.to) === targets.lastIndexOf(m.to));
    if (safe.length === movers.length) break;
    movers = safe;
  }

  const moving = new Set(movers.map((m) => m.r));
  return [...foundAt].map(([r, at]): UnanchoredExample => {
    const base = { exampleId: r.exampleId, slicePath: r.slicePath, lineText: r.lineText };
    if (at.length === 0) return { ...base, reason: 'text-gone' };
    if (!moving.has(r)) return { ...base, reason: 'text-ambiguous' };
    return { ...base, reason: 'moved', movedTo: at[0] };
  });
}

function isLost(u: UnanchoredExample): u is LostExample {
  return u.reason !== 'moved';
}

export interface ReanchorResult {
  moved: { from: string; to: string }[];
  lost: LostExample[];
}

export async function reanchorExampleLedger(projectDir: string): Promise<ReanchorResult> {
  return withExampleReplayLedgerLock(projectDir, async () => {
    const { records, slicesWithoutExamples } = await readExampleReplayLedger(projectDir);
    if (records.length === 0) return { moved: [], lost: [] };
    const unanchored = findUnanchoredExamples(records, await readLiveSlices(projectDir));
    const { rewritten, moved } = moveUnanchoredExamples(records, unanchored);
    if (moved.length > 0) await writeExampleReplayLedger(projectDir, { records: rewritten, slicesWithoutExamples });
    return { moved, lost: unanchored.filter(isLost) };
  });
}

function moveUnanchoredExamples(
  records: readonly ExampleReplayRecord[],
  unanchored: readonly UnanchoredExample[],
): { rewritten: ExampleReplayRecord[]; moved: ReanchorResult['moved'] } {
  const movedTo = new Map<string, number>();
  for (const u of unanchored) if (u.movedTo !== undefined) movedTo.set(u.exampleId, u.movedTo);
  const moved: ReanchorResult['moved'] = [];
  const rewritten = records.map((r) => {
    const lineNumber = movedTo.get(r.exampleId);
    if (lineNumber === undefined) return r;
    const exampleId = workedExampleId({ slicePath: r.slicePath, lineNumber });
    moved.push({ from: r.exampleId, to: exampleId });
    return createExampleReplayRecord({
      ...r,
      exampleId,
      lineNumber,
      supportingQuoteLines: [...r.supportingQuoteLines],
    });
  });
  return { rewritten, moved };
}

export function describeUnanchoredExamples(unanchored: readonly UnanchoredExample[]): string[] {
  const lines: string[] = [];
  for (const u of unanchored) {
    const where = u.exampleId;
    if (u.reason === 'moved') {
      lines.push(`  ${where} is now on line ${u.movedTo}.`);
    } else if (u.reason === 'text-gone') {
      lines.push(`  ${where}: its line "${u.lineText}" is no longer in the slice.`);
    } else {
      lines.push(`  ${where}: its line "${u.lineText}" is on several other lines, or its new line is kept by, ` +
          `or also wanted by, another example, so it cannot be placed.`);
    }
  }
  if (unanchored.some((u) => u.reason === 'moved')) {
    lines.push('Run `npx --no-install boardsmith-pipeline ingest-check`, which moves each example to the line its text is now on.');
  }
  const lostSlices = [...new Set(unanchored.filter(isLost).map((u) => u.slicePath))];
  if (lostSlices.length > 0) {
    lines.push(
      `Record the worked examples of ${lostSlices.join(', ')} again: \`npx --no-install boardsmith-pipeline verify-example-replay\` ` +
        `lists ${lostSlices.length === 1 ? 'it' : 'them'} as pending, and verify-example-record replaces ` +
        `everything the slice held.`,
    );
  }
  return lines;
}

function printUnanchoredExamples(unanchored: readonly UnanchoredExample[]): void {
  if (unanchored.length === 0) return;
  console.log(
    styleText('yellow', `  ⚠ ${unanchored.length} recorded example(s) no longer sit on the line they cite:`),
  );
  for (const line of describeUnanchoredExamples(unanchored)) console.log(`  ${line}`);
}

function warnSlices(slices: readonly VerifyExampleReplaySlice[], warning: string, line: (s: VerifyExampleReplaySlice) => string = (s) => s.slicePath): void {
  if (slices.length === 0) return;
  console.log(styleText('yellow', `  ⚠ ${slices.length} ${warning}`));
  for (const s of slices) console.log(`    ${line(s)}`);
}

function printSlicesWithoutExamples(slices: readonly VerifyExampleReplaySlice[]): void {
  const recorded = slices.filter((s) => s.noWorkedExamples === 'recorded');
  if (recorded.length > 0) {
    console.log(`  ${recorded.length} slice(s) checked and recorded as having no worked examples.`);
  }
  warnSlices(
    slices.filter((s) => s.noWorkedExamples === 'slice-changed'),
    'slice(s) recorded as having no worked examples have changed since, so they are pending again: extract and record each once more.',
  );
  warnSlices(
    slices.filter((s) => s.examples === 'slice-changed'),
    'slice(s) with recorded worked examples have changed since they were extracted, or were recorded before the ledger kept a fingerprint of the slice, ' +
      'so they may hold examples nobody has tested: extract and record each once more.',
  );
  warnSlices(
    slices.filter((s) => s.examples === 'unexecutable-recheck'),
    'slice(s) have previously unexecutable worked examples that need re-evaluation for this scope, so they are pending again:',
    (s) => `${s.slicePath}${s.recheckableExamples?.length ? ` (${s.recheckableExamples.join(', ')})` : ''}`,
  );
}

export interface VerifyExampleReplayOptions {
  project?: string;
  json?: boolean;
  chunk?: string;
  recheckUnexecutable?: boolean;
}

export type ExampleReplayNotDispatchableReason = 'no-extractable-content';

export interface VerifyExampleReplaySlice {
  slicePath: string;
  extractionPayload?: string;
  extractionError?: string;
  // A slice with nothing to extract is never dispatched: the model can only decline, which was once misread as model unreliability.
  notDispatchable?: ExampleReplayNotDispatchableReason;
  noWorkedExamples?: 'recorded' | 'slice-changed';
  examples?: 'recorded' | 'slice-changed' | 'unexecutable-recheck';
  recheckableExamples?: string[];
  citedScope?: CitedSliceScope;
  pending: boolean;
}

export interface VerifyExampleReplaySliceBreakdown {
  slicePath: string;
  verdictCounts: Record<ExampleReplayVerdict, number>;
}

export interface VerifyExampleReplayResult {
  projectDir: string;
  slices: VerifyExampleReplaySlice[];
  verdicts: ExampleReplayRecord[];
  counts: Record<ExampleReplayVerdict, number>;
  perGameBreakdown: VerifyExampleReplaySliceBreakdown[];
  unarchivedSources: readonly string[];
  unanchored: UnanchoredExample[];
}

function emptyExampleReplayVerdictCounts(): Record<ExampleReplayVerdict, number> {
  const counts = {} as Record<ExampleReplayVerdict, number>;
  for (const v of EXAMPLE_REPLAY_VERDICTS) counts[v] = 0;
  return counts;
}

const RECHECKABLE_UNEXECUTABLE_PREFIXES: readonly string[] = Object.freeze([
  'deferred-to-later-chunk:',
  'unmodeled-component-state:',
  'no-matching-symbol:',
  'missing-api-declaration:',
]);

const BUILT_OR_VERIFIED_CHUNK_STATUSES: ReadonlySet<string> = new Set([
  'built',
  'verified',
  'verified (user-waived)',
]);

function isDeferredUnexecutable(record: ExampleReplayRecord): boolean {
  return record.verdict === 'unexecutable' && record.reason.startsWith('deferred-to-later-chunk:');
}

function needsUnexecutableRecheck(
  record: ExampleReplayRecord,
  options: { chunk?: string; recheckUnexecutable?: boolean },
): boolean {
  if (record.verdict !== 'unexecutable') return false;
  if (options.recheckUnexecutable) return true;
  const buildDependent = RECHECKABLE_UNEXECUTABLE_PREFIXES.some((prefix) =>
    record.reason.startsWith(prefix),
  );
  if (!buildDependent) return false;
  if (options.chunk !== undefined) {
    return record.evaluatedForChunk !== options.chunk;
  }
  return record.evaluatedForChunk !== undefined || isDeferredUnexecutable(record);
}

async function readChunkFile(projectDir: string, chunkSlug: string): Promise<string> {
  // Check --chunk stays inside chunks/ before any read; an unchecked option path was a traversal bug.
  const chunksDir = designChunksDir(projectDir);
  const abs = resolve(chunksDir, chunkSlug);
  const rel = relative(chunksDir, abs);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(
      `--chunk "${chunkSlug}" resolves outside ${relative(projectDir, chunksDir)}.\n` +
        `Pass a chunk slug relative to the project's chunks directory.`,
    );
  }
  const chunkPath = join(chunksDir, chunkSlug, 'CHUNK.md');
  try {
    return await fs.readFile(chunkPath, 'utf-8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw new Error(
      `No chunk named "${chunkSlug}" under ${relative(projectDir, chunksDir)} in ` +
        `${projectDir} (${code ?? 'unknown error'}).\n` +
        `Pass a chunk slug matching a directory under chunks/ that contains a CHUNK.md.`,
    );
  }
}

function summarizeChunkInterpretation(chunkText: string): string | undefined {
  const section = stripHtmlComments(extractSection(chunkText, '## Interpretation') ?? '');
  const headings = section
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^\d+\.\s+/.test(line))
    .map((line) => {
      const bold = /^\d+\.\s+\*\*([^*]+)\*\*/.exec(line);
      if (bold) return bold[1].replace(/\.$/, '').trim();
      return line.replace(/^\d+\.\s+/, '').slice(0, 120).trim();
    });
  return headings.length > 0 ? headings.join('; ') : undefined;
}

function readDeferredVariants(sketchText: string): string[] {
  const body = stripHtmlComments(extractSection(sketchText, '## Variants (deferred)') ?? '');
  const items: string[] = [];
  for (const raw of body.split('\n')) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const bullet = /^[-*]\s+(.+)$/.exec(trimmed);
    const text = (bullet ? bullet[1] : trimmed).trim();
    if (!text || /^none(?:\s+yet|\s+recorded)?\.?$/i.test(text)) continue;
    items.push(text);
  }
  return items;
}

function chunkStatus(chunkMd: string | undefined, entry: SketchChunk | undefined): string {
  return ((chunkMd ? readStatus(chunkMd) : undefined) ?? entry?.status ?? 'proposed').trim();
}

function chunkBuilds(chunkMd: string | undefined, entry: SketchChunk | undefined): string {
  return entry?.whatItBuilds ?? (chunkMd ? summarizeChunkInterpretation(chunkMd) ?? '' : '');
}

// A chunk the sketch lists counts even with no chunk file; one only on disk counts once its file exists.
async function deferredChunk(projectDir: string, slug: string, entry: SketchChunk | undefined): Promise<DeferredChunkSummary | null> {
  const chunkMd = (await readChunkMdIfExists(projectDir, slug)) || undefined;
  if (entry === undefined && chunkMd === undefined) return null;
  const status = chunkStatus(chunkMd, entry);
  return BUILT_OR_VERIFIED_CHUNK_STATUSES.has(status.toLowerCase()) ? null : { slug, status, whatItBuilds: chunkBuilds(chunkMd, entry) };
}

// The chunk's own file and its sketch entry, both of which may cite the slices it covers.
async function readChunkCitations(projectDir: string, chunkSlug: string) {
  const chunkText = await readChunkFile(projectDir, chunkSlug);
  const sketchText = await readIfExists(designPath(projectDir, SKETCH_MD), (p) => fs.readFile(p, 'utf-8'));
  const sketchChunks = sketchText ? parseSketchChunks(sketchText) : [];
  const entry = sketchChunks.find((c) => c.slug === chunkSlug);
  return { chunkText, sketchText, sketchChunks, entry, citationSources: [withoutVerifiedAgainst(chunkText), entry?.citations ?? ''] };
}

async function readChunkTranslationScope(
  projectDir: string,
  chunkSlug: string,
  slicePath: string,
  sliceText: string,
): Promise<ExampleTranslationChunkScope> {
  const { chunkText, sketchText, sketchChunks, entry: currentEntry, citationSources } = await readChunkCitations(projectDir, chunkSlug);
  const citedScope = resolveCitedSliceScope(citationSources, slicePath, sliceText);

  const deferredChunks: DeferredChunkSummary[] = [];
  const seenSlugs = new Set<string>([chunkSlug]);
  const candidates: { slug: string; entry?: SketchChunk }[] = [
    ...sketchChunks.map((entry) => ({ slug: entry.slug, entry })),
    ...(await chunkSlugs(projectDir)).map((slug) => ({ slug })),
  ];
  for (const { slug, entry } of candidates) {
    if (seenSlugs.has(slug)) continue;
    seenSlugs.add(slug);
    const deferred = await deferredChunk(projectDir, slug, entry);
    if (deferred) deferredChunks.push(deferred);
  }

  return {
    chunkSlug,
    whatItBuilds: currentEntry?.whatItBuilds ?? summarizeChunkInterpretation(chunkText),
    citedScope,
    deferredChunks,
    deferredVariants: sketchText ? readDeferredVariants(sketchText) : [],
  };
}

interface SliceContext {
  readonly verdicts: readonly ExampleReplayRecord[];
  readonly withoutExamples: ReadonlyMap<string, SliceWithoutExamplesRecord>;
  readonly slicesWithLostExamples: ReadonlySet<string>;
  readonly chunkCitationSources: readonly string[] | undefined;
  readonly options: VerifyExampleReplayOptions;
}

function withRecordedExamples(
  slice: Pick<VerifyExampleReplaySlice, 'slicePath' | 'extractionPayload'>,
  citedScope: CitedSliceScope | undefined,
  sliceRecords: readonly ExampleReplayRecord[],
  hash: string,
  lost: boolean,
  options: VerifyExampleReplayOptions,
): VerifyExampleReplaySlice {
  const current = sliceRecords.every((r) => r.extractionHash === hash);
  const recheckable = sliceRecords
    .filter((r) => needsUnexecutableRecheck(r, options))
    .map((r) => r.exampleId)
    .sort();
  const examplesStatus: VerifyExampleReplaySlice['examples'] = !current ? 'slice-changed' : recheckable.length > 0 ? 'unexecutable-recheck' : 'recorded';
  return {
    ...slice,
    examples: examplesStatus,
    ...(recheckable.length > 0 ? { recheckableExamples: recheckable } : {}),
    ...(citedScope ? { citedScope } : {}),
    pending: lost || !current || recheckable.length > 0,
  };
}

function withoutRecordedExamples(
  slice: Pick<VerifyExampleReplaySlice, 'slicePath' | 'extractionPayload'>,
  citedScope: CitedSliceScope | undefined,
  none: SliceWithoutExamplesRecord | undefined,
  hash: string,
): VerifyExampleReplaySlice {
  if (none === undefined) return { ...slice, ...(citedScope ? { citedScope } : {}), pending: true };
  const current = none.extractionHash === hash;
  return { ...slice, noWorkedExamples: current ? 'recorded' : 'slice-changed', ...(citedScope ? { citedScope } : {}), pending: !current };
}

function describeSlice(s: { readonly path: string; readonly text: string }, context: SliceContext): VerifyExampleReplaySlice {
  const lost = context.slicesWithLostExamples.has(s.path);
  const sliceRecords = context.verdicts.filter((v) => v.slicePath === s.path);
  const citedScope = context.chunkCitationSources ? resolveCitedSliceScope(context.chunkCitationSources, s.path, s.text) : undefined;
  let extraction: ExampleExtractionPayload;
  try {
    extraction = buildExampleExtractionPayload({ path: s.path, text: s.text });
  } catch (err) {
    return { slicePath: s.path, extractionError: (err as Error).message, ...(citedScope ? { citedScope } : {}), pending: lost || sliceRecords.length === 0 };
  }
  if (extraction.lines.length === 0) {
    return { slicePath: s.path, notDispatchable: 'no-extractable-content', ...(citedScope ? { citedScope } : {}), pending: lost };
  }
  const hash = sliceExtractionHash({ path: s.path, text: s.text });
  const extracted = { slicePath: s.path, extractionPayload: extraction.payload };
  return sliceRecords.length > 0
    ? withRecordedExamples(extracted, citedScope, sliceRecords, hash, lost, context.options)
    : withoutRecordedExamples(extracted, citedScope, context.withoutExamples.get(s.path), hash);
}

// Advisory: never sets process.exitCode, even when every verdict disagrees; only a tool failure throws.
export async function verifyExampleReplayCommand(
  options: VerifyExampleReplayOptions = {},
): Promise<VerifyExampleReplayResult> {
  const projectDir = projectDirOption(options.project);

  const provenanceInstance = await QuoteVerifiedProvenance.obtain(projectDir);
  const unarchivedSources: readonly string[] = provenanceInstance?.unarchivedSources ?? [];

  let liveSlices = await readLiveSlices(projectDir);
  let chunkCitationSources: string[] | undefined;

  if (options.chunk !== undefined) {
    const { chunkText, citationSources } = await readChunkCitations(projectDir, options.chunk);
    chunkCitationSources = citationSources;
    const sliceFilenames = liveSlices.map((s) => s.path.slice('rulebook/'.length));
    const { resolved } = resolveCitedSlices(chunkText, sliceFilenames);
    const resolvedSet = new Set(resolved);
    liveSlices = liveSlices.filter((s) => resolvedSet.has(s.path));
  }

  const ledger = await readExampleReplayLedger(projectDir);
  const selectedPaths = new Set(liveSlices.map((s) => s.path));
  const verdicts = ledger.records.filter((v) => selectedPaths.has(v.slicePath));
  const withoutExamples = new Map(ledger.slicesWithoutExamples.map((r) => [r.slicePath, r]));
  const unanchored = findUnanchoredExamples(verdicts, liveSlices);
  const slicesWithLostExamples = new Set(unanchored.filter(isLost).map((u) => u.slicePath));

  const context: SliceContext = { verdicts, withoutExamples, slicesWithLostExamples, chunkCitationSources, options };
  const slices: VerifyExampleReplaySlice[] = liveSlices
    .map((s) => describeSlice(s, context))
    .sort((a, b) => a.slicePath.localeCompare(b.slicePath));

  const counts = emptyExampleReplayVerdictCounts();
  for (const v of verdicts) counts[v.verdict]++;

  const breakdownBySlice = new Map<string, Record<ExampleReplayVerdict, number>>();
  for (const s of liveSlices) breakdownBySlice.set(s.path, emptyExampleReplayVerdictCounts());
  for (const v of verdicts) {
    const c = breakdownBySlice.get(v.slicePath) ?? emptyExampleReplayVerdictCounts();
    c[v.verdict]++;
    breakdownBySlice.set(v.slicePath, c);
  }
  const perGameBreakdown: VerifyExampleReplaySliceBreakdown[] = [...breakdownBySlice.entries()]
    .map(([slicePath, verdictCounts]) => ({ slicePath, verdictCounts }))
    .sort((a, b) => a.slicePath.localeCompare(b.slicePath));

  const result: VerifyExampleReplayResult = {
    projectDir,
    slices,
    verdicts,
    counts,
    perGameBreakdown,
    unarchivedSources,
    unanchored,
  };

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  console.log(
    styleText('green',
      `✓ Example replay — ${slices.length} slice(s), ${verdicts.length} recorded verdict(s)`,
    ),
  );
  if (verdicts.length < 10) {
    console.log(
      styleText('yellow',
        `  n = ${verdicts.length} — too small to distinguish the mechanism working from luck; ` +
          `read the per-example rows, not the totals.`,
      ),
    );
  }
  for (const v of EXAMPLE_REPLAY_VERDICTS) {
    console.log(`  ${v}: ${counts[v]}`);
  }
  for (const breakdown of perGameBreakdown) {
    const total = Object.values(breakdown.verdictCounts).reduce((a, b) => a + b, 0);
    if (total === 0) continue;
    console.log(`  ${breakdown.slicePath}:`);
    for (const v of EXAMPLE_REPLAY_VERDICTS) {
      if (breakdown.verdictCounts[v] > 0) console.log(`    ${v}: ${breakdown.verdictCounts[v]}`);
    }
  }
  if (unarchivedSources.length > 0) {
    console.log(
      styleText('yellow',
        `  ⚠ ${unarchivedSources.length} unarchived source document(s) present: ` +
          `${unarchivedSources.join(', ')} — a "disagrees" finding against a slice these may ` +
          `cover is downgraded to quote-unverified rather than reported as a confident accusation.`,
      ),
    );
  }

  printUnanchoredExamples(unanchored);
  printSlicesWithoutExamples(slices);

  const disagreesVerified = verdicts.filter(
    (v) => v.verdict === 'disagrees' && v.provenance === 'quote-verified',
  );
  const disagreesUnverified = verdicts.filter(
    (v) => v.verdict === 'disagrees' && v.provenance === 'quote-unverified',
  );
  const notRun = verdicts.filter((v) => v.verdict === 'not-run');
  const otherFindings = verdicts.filter(
    (v) => v.verdict === 'unexecutable' || v.verdict === 'example-inconsistent',
  );

  if (disagreesVerified.length > 0) {
    console.log(styleText('yellow', `  mismatch, quotes source-verified:`));
    for (const finding of disagreesVerified) {
      console.log(`    ⚠ ${finding.slicePath}:${finding.lineNumber} — ${finding.reason}`);
    }
  }
  if (disagreesUnverified.length > 0) {
    console.log(
      styleText('yellow',
        `  mismatch, quotes NOT source-verified — read as a question about the quote, not an ` +
          `accusation against the code:`,
      ),
    );
    for (const finding of disagreesUnverified) {
      console.log(`    ⚠ ${finding.slicePath}:${finding.lineNumber} — ${finding.reason}`);
    }
  }
  if (notRun.length > 0) {
    console.log(
      styleText('yellow',
        `  translated but not run yet — run npx --no-install boardsmith-pipeline verify-example-emit and then ` +
          `npx --no-install boardsmith-pipeline verify-example-run for a chunk that cites each slice:`,
      ),
    );
    for (const record of notRun) console.log(`    ${record.slicePath}:${record.lineNumber}`);
  }
  for (const finding of otherFindings) {
    console.log(
      styleText('yellow',
        `  ⚠ ${finding.verdict} (worth a human glance, never a verdict) — ` +
          `${finding.slicePath}:${finding.lineNumber}`,
      ),
    );
    console.log(`    Reason: ${finding.reason}`);
  }

  return result;
}

interface RawExtractedExample {
  lineNumber: number;
  pageCitation?: string;
  kind: string;
  sourceText?: string;
  setup?: string;
  action?: string;
  expected?: string;
  supportingQuoteLines?: string[];
  reason?: string;
}

async function readSubagentJsonFile(
  filePath: string,
  flagLabel: string,
  command: string,
): Promise<SubagentJsonParseResult> {
  const text = await readIfExists(filePath, (p) => fs.readFile(p, 'utf-8'));
  if (text === undefined) throw new Error(`${command} found no ${flagLabel} at "${filePath}".`);
  return parseSubagentJsonInput(text, flagLabel, filePath);
}

async function readExtractorReturn(
  filePath: string,
  command: string,
): Promise<{ examples: RawExtractedExample[]; repairs: string[] }> {
  const parsed = await readSubagentJsonFile(filePath, '--extraction', command);
  const value = parsed.value;
  if (!isRecord(value) || !Array.isArray(value.examples)) {
    throw new Error(
      `--extraction at "${filePath}" is not the extractor's return.\n` +
        `verify/extract-example.md has the extractor return one object, { "examples": [ ... ] } ` +
        `(an empty list when the slice has no worked example). Save that return to the file ` +
        `unchanged — do not unwrap it or rebuild it.`,
    );
  }
  value.examples.forEach((entry, i) => {
    if (!isRecord(entry) || typeof entry.lineNumber !== 'number' || typeof entry.kind !== 'string') {
      throw new Error(
        `--extraction at "${filePath}": examples[${i}] needs a numeric lineNumber and a kind, as ` +
          `verify/extract-example.md describes. Re-dispatch the extractor; writing nothing.`,
      );
    }
  });
  return { examples: value.examples as RawExtractedExample[], repairs: parsed.repairs };
}

function shortEntryPreview(text: string, maxLen = 80): string {
  const trimmed = text.trim();
  return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen)}…` : trimmed;
}

interface InconsistentExample {
  id: string;
  lineNumber: number;
  reason: string;
  supportingQuoteLines: string[];
}

function readSliceExamples(
  slicePath: string,
  sliceText: string,
  examples: RawExtractedExample[],
): { specsById: Map<string, WorkedExampleSpec>; inconsistent: InconsistentExample[] } {
  assertValidExampleLineNumbers({ path: slicePath, text: sliceText }, examples, '--extraction');

  const seen = new Map<string, RawExtractedExample>();
  for (const entry of examples) {
    const id = workedExampleId({ slicePath, lineNumber: entry.lineNumber });
    const existing = seen.get(id);
    if (existing) {
      throw new Error(
        `--extraction contains two entries resolving to the same slicePath+lineNumber ("${id}").\n` +
          `Existing: ${shortEntryPreview(existing.sourceText ?? existing.reason ?? '')}\n` +
          `New:      ${shortEntryPreview(entry.sourceText ?? entry.reason ?? '')}\n` +
          `Entries are keyed by slicePath+lineNumber, never by returned prose — remove or merge ` +
          `the duplicate before recording. Writing nothing.`,
      );
    }
    seen.set(id, entry);
  }

  const inconsistent: InconsistentExample[] = [];
  const specs: WorkedExampleSpec[] = [];
  for (const entry of examples) {
    const id = workedExampleId({ slicePath, lineNumber: entry.lineNumber });
    if (entry.kind === 'example-inconsistent') {
      const reason = (entry.reason ?? '').trim();
      if (reason.length === 0) {
        throw new Error(
          `${slicePath}:${entry.lineNumber} is marked "example-inconsistent" but carries no ` +
            `reason.\nDeciding it is inconsistent already happened at extraction time; this ` +
            `command never re-judges it, so it cannot proceed without the reason the extractor ` +
            `recorded. Writing nothing.`,
        );
      }
      inconsistent.push({
        id,
        lineNumber: entry.lineNumber,
        reason,
        supportingQuoteLines: entry.supportingQuoteLines ?? [],
      });
      continue;
    }
    specs.push(
      createWorkedExampleSpec({
        id,
        sliceText,
        returned: {
          slicePath,
          lineNumber: entry.lineNumber,
          pageCitation: entry.pageCitation ?? '',
          kind: entry.kind,
          sourceText: entry.sourceText ?? '',
          setup: entry.setup ?? '',
          action: entry.action,
          expected: entry.expected ?? '',
          supportingQuoteLines: entry.supportingQuoteLines,
        },
      }),
    );
  }
  return { specsById: collectWorkedExampleSpecs(specs), inconsistent };
}

const UNEXECUTABLE_REASONS: Readonly<Record<string, string>> = Object.freeze({
  'no-matching-symbol': "no exported symbol expresses this example's action or predicate.",
  'unmodeled-component-state':
    'the example depends on component state the game does not model yet.',
  'deferred-to-later-chunk':
    'the example tests a rule or mechanic explicitly deferred to a later, unbuilt chunk.',
  'image-derived-indeterminate':
    'the example comes from an image and is not specific enough to assert an outcome from.',
  'missing-api-declaration':
    'the translation payload did not carry the declaration of an API symbol or type this example needs.',
});

const TRANSLATOR_VERDICT_HINTS: readonly string[] = ['agrees', 'disagrees', 'unexecutable'];

type TranslatorOutcome =
  | { kind: 'translated'; testCode: string; imports: string[] }
  | { kind: 'unexecutable'; reason: string };

// agrees and disagrees are only ever observed by verify-example-run, never taken from verdictHint.
function readTranslatorOutcome(exampleId: string, value: unknown): TranslatorOutcome {
  const where = `--translations entry "${exampleId}"`;
  if (!isTranslatorReturn(value)) {
    throw new Error(
      `${where} does not have the translator's return shape.\n` +
        'verify/translate-example.md has the translator return { "testCode": string, "imports": ' +
        'string[], "verdictHint": "agrees" | "disagrees" | "unexecutable", "unexecutableReason"?: ' +
        'string } — file that return unchanged under the exampleId it was dispatched for.',
    );
  }
  if (value.verdictHint === 'unexecutable') return readUnexecutableOutcome(where, value);
  if (value.unexecutableReason !== undefined) {
    throw new Error(
      `${where} names an unexecutableReason but its verdictHint is "${value.verdictHint}".\n` +
        `Only an "unexecutable" return names a reason. Re-dispatch the translator; writing nothing.`,
    );
  }
  if (value.testCode.trim().length === 0) {
    throw new Error(
      `${where} has verdictHint "${value.verdictHint}" but no testCode.\n` +
        `A translated example must carry its it(...) block. Re-dispatch the translator; writing ` +
        `nothing.`,
    );
  }
  return { kind: 'translated', testCode: value.testCode, imports: value.imports };
}

interface TranslatorReturn {
  testCode: string;
  imports: string[];
  verdictHint: string;
  unexecutableReason?: unknown;
}

function isTranslatorReturn(value: unknown): value is TranslatorReturn {
  return (
    isRecord(value) &&
    typeof value.testCode === 'string' &&
    Array.isArray(value.imports) &&
    value.imports.every((imp) => typeof imp === 'string') &&
    typeof value.verdictHint === 'string' &&
    TRANSLATOR_VERDICT_HINTS.includes(value.verdictHint)
  );
}

function readUnexecutableOutcome(where: string, value: TranslatorReturn): TranslatorOutcome {
  const reason = value.unexecutableReason;
  const sentence = typeof reason === 'string' ? UNEXECUTABLE_REASONS[reason] : undefined;
  if (sentence === undefined) {
    throw new Error(
      `${where} is "unexecutable" without a named reason.\n` +
        `unexecutableReason must be one of: ${Object.keys(UNEXECUTABLE_REASONS).join(', ')}. ` +
        `Re-dispatch the translator; writing nothing.`,
    );
  }
  if (value.testCode !== '') {
    throw new Error(
      `${where} is "unexecutable" but carries testCode.\n` +
        `An unexecutable example has no test: testCode must be "". Re-dispatch the ` +
        `translator; writing nothing.`,
    );
  }
  return { kind: 'unexecutable', reason: `${reason}: ${sentence}` };
}

async function readTranslatorReturns(
  filePath: string,
): Promise<{ byId: Map<string, unknown>; repairs: string[] }> {
  const parsed = await readSubagentJsonFile(filePath, '--translations', 'verify-example-record');
  if (!isRecord(parsed.value)) {
    throw new Error(
      `--translations at "${filePath}" must be one JSON object keyed by exampleId: ` +
        `{ "<exampleId>": <that example's translator return, unchanged>, ... }, using the ` +
        `exampleIds verify-example-translate printed.`,
    );
  }
  return { byId: new Map(Object.entries(parsed.value)), repairs: parsed.repairs };
}

export interface VerifyExampleRecordOptions {
  project?: string;
  slicePath?: string;
  extraction?: string;
  translations?: string;
  chunk?: string;
  json?: boolean;
}

export interface VerifyExampleRecordResult {
  records: ExampleReplayRecord[];
  ledgerPath: string;
  provenance: ExampleReplayProvenance;
  repairs: string[];
}

export async function verifyExampleRecordCommand(
  options: VerifyExampleRecordOptions = {},
): Promise<VerifyExampleRecordResult> {
  const projectDir = projectDirOption(options.project);

  if (!options.slicePath) {
    throw new Error('verify-example-record requires --slice-path <path>.');
  }
  if (!options.extraction) {
    throw new Error('verify-example-record requires --extraction <file>.');
  }
  if (!options.translations) {
    throw new Error('verify-example-record requires --translations <file>.');
  }
  if (options.chunk !== undefined) {
    await readChunkFile(projectDir, options.chunk);
  }

  const { slicePath, text: sliceText } = await readSliceArgument(projectDir, options.slicePath, 'verify-example-record');
  const extraction = await readExtractorReturn(options.extraction, 'verify-example-record');
  const translations = await readTranslatorReturns(options.translations);
  const repairs = [...extraction.repairs, ...translations.repairs];

  const { specsById, inconsistent } = readSliceExamples(slicePath, sliceText, extraction.examples);

  for (const [id, spec] of specsById) {
    if (!translations.byId.has(id)) {
      throw new Error(
        `No --translations entry for the worked example at ${spec.slicePath}:${spec.lineNumber} ` +
          `(id "${id}").\nEvery extracted example must have its translator return filed under ` +
          `its exampleId before recording. Writing nothing.`,
      );
    }
  }
  for (const id of translations.byId.keys()) {
    if (!specsById.has(id)) {
      throw new Error(
        `--translations contains an entry for "${id}" with no matching translatable --extraction ` +
          `entry.\nKey each translator return by an exampleId verify-example-translate printed ` +
          `for this slice. Writing nothing.`,
      );
    }
  }

  const provenanceInstance = await QuoteVerifiedProvenance.obtain(projectDir);
  const provenance: ExampleReplayProvenance =
    provenanceInstance && provenanceInstance.covers(slicePath) ? 'quote-verified' : 'quote-unverified';

  const lineTextAt = new Map(
    buildExampleExtractionPayload({ path: slicePath, text: sliceText }).lines.map((l) => [l.lineNumber, l.text]),
  );
  const lineText = (lineNumber: number): string => lineTextAt.get(lineNumber) ?? '';
  const extractionHash = sliceExtractionHash({ path: slicePath, text: sliceText });

  const translatedRecords: ExampleReplayRecord[] = [...specsById.values()].map((spec) => {
    const outcome = readTranslatorOutcome(spec.id, translations.byId.get(spec.id));
    const common = {
      exampleId: spec.id,
      slicePath: spec.slicePath,
      lineNumber: spec.lineNumber,
      lineText: lineText(spec.lineNumber),
      kind: spec.kind,
      supportingQuoteLines: [...spec.supportingQuoteLines],
      provenance,
      extractionHash,
      ...(options.chunk !== undefined ? { evaluatedForChunk: options.chunk } : {}),
    };
    if (outcome.kind === 'unexecutable') {
      return createExampleReplayRecord({ ...common, verdict: 'unexecutable', reason: outcome.reason });
    }
    return createExampleReplayRecord({
      ...common,
      verdict: 'not-run',
      reason: 'Translated into a test that has not been run yet.',
      expected: spec.expected,
      translation: {
        pageCitation: spec.pageCitation,
        sourceText: spec.sourceText,
        testCode: outcome.testCode,
        imports: outcome.imports,
      },
    });
  });

  const inconsistentRecords: ExampleReplayRecord[] = inconsistent.map((entry) =>
    createExampleReplayRecord({
      exampleId: entry.id,
      slicePath,
      lineNumber: entry.lineNumber,
      lineText: lineText(entry.lineNumber),
      kind: 'example-inconsistent',
      verdict: 'example-inconsistent',
      reason: entry.reason,
      contradictionA: entry.supportingQuoteLines[0] ?? '',
      contradictionB: entry.supportingQuoteLines[1] ?? '',
      supportingQuoteLines: entry.supportingQuoteLines,
      provenance,
      extractionHash,
      ...(options.chunk !== undefined ? { evaluatedForChunk: options.chunk } : {}),
    }),
  );

  const records: ExampleReplayRecord[] = [...translatedRecords, ...inconsistentRecords].sort(
    (a, b) => a.lineNumber - b.lineNumber,
  );

  const { ledgerPath } = await replaceSliceExampleReplayVerdicts(
    projectDir,
    slicePath,
    records.length > 0
      ? { records }
      : {
          noExamples: createSliceWithoutExamplesRecord({
            slicePath,
            extractionHash,
          }),
        },
  );

  const result: VerifyExampleRecordResult = { records, ledgerPath, provenance, repairs };
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }
  console.log(
    styleText('green',
      records.length > 0
        ? `✓ Recorded ${records.length} worked example(s) for ${slicePath} (provenance: ${provenance}).`
        : `✓ Recorded ${slicePath} as having no worked examples; it stays checked until the lines ` +
            `the extractor reads change.`,
    ),
  );
  console.log(`  Ledger: ${ledgerPath}`);
  const notRun = records.filter((r) => r.verdict === 'not-run').length;
  if (notRun > 0) {
    console.log(
      `  ${notRun} translated test(s) not run yet: run npx --no-install boardsmith-pipeline verify-example-emit, then ` +
        `npx --no-install boardsmith-pipeline verify-example-run, for the chunk that cites this slice.`,
    );
  }
  for (const repair of repairs) {
    console.log(styleText('yellow', `  ⚠ JSON transport repair — ${repair}`));
  }
  return result;
}

export interface VerifyExampleTranslateOptions {
  project?: string;
  slicePath?: string;
  extraction?: string;
  chunk?: string;
  json?: boolean;
}

export interface VerifyExampleTranslatePayloadEntry {
  exampleId: string;
  lineNumber: number;
  kind: WorkedExampleKind;
  translationPayload: string;
}

export interface VerifyExampleTranslateNotTranslatedEntry {
  lineNumber: number;
  reason: string;
}

export interface VerifyExampleTranslateResult {
  slicePath: string;
  chunk?: string;
  apiSurfaceSymbolCount: number;
  payloads: VerifyExampleTranslatePayloadEntry[];
  notTranslated: VerifyExampleTranslateNotTranslatedEntry[];
  repairs: string[];
}

export async function verifyExampleTranslateCommand(
  options: VerifyExampleTranslateOptions = {},
): Promise<VerifyExampleTranslateResult> {
  const projectDir = projectDirOption(options.project);

  if (!options.slicePath) {
    throw new Error('verify-example-translate requires --slice-path <path>.');
  }
  if (!options.extraction) {
    throw new Error('verify-example-translate requires --extraction <file>.');
  }

  const { slicePath, text: sliceText } = await readSliceArgument(projectDir, options.slicePath, 'verify-example-translate');
  const chunkScope =
    options.chunk !== undefined
      ? await readChunkTranslationScope(projectDir, options.chunk, slicePath, sliceText)
      : undefined;
  const extraction = await readExtractorReturn(options.extraction, 'verify-example-translate');
  const { specsById, inconsistent } = readSliceExamples(slicePath, sliceText, extraction.examples);

  const api = await collectGameApiSurface(projectDir);

  const payloads: VerifyExampleTranslatePayloadEntry[] = [...specsById.values()]
    .sort((a, b) => a.lineNumber - b.lineNumber)
    .map((spec) => ({
      exampleId: spec.id,
      lineNumber: spec.lineNumber,
      kind: spec.kind,
      translationPayload: buildExampleTranslationPayload(spec, api, chunkScope),
    }));

  const result: VerifyExampleTranslateResult = {
    slicePath,
    ...(options.chunk !== undefined ? { chunk: options.chunk } : {}),
    apiSurfaceSymbolCount: api.exportedSymbols.length,
    payloads,
    notTranslated: inconsistent
      .map((entry) => ({ lineNumber: entry.lineNumber, reason: entry.reason }))
      .sort((a, b) => a.lineNumber - b.lineNumber),
    repairs: extraction.repairs,
  };

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  console.log(
    styleText('green',
      `✓ Example translate — ${slicePath}: ${payloads.length} payload(s), ` +
        `${result.notTranslated.length} not translated.`,
    ),
  );
  for (const p of payloads) {
    console.log(`  --- ${p.exampleId} (${p.kind}) ---`);
    console.log(p.translationPayload);
  }
  for (const nt of result.notTranslated) {
    console.log(`  ⚠ ${slicePath}:${nt.lineNumber} — not translated: ${nt.reason}`);
  }
  for (const repair of result.repairs) {
    console.log(styleText('yellow', `  ⚠ JSON transport repair — ${repair}`));
  }

  return result;
}
