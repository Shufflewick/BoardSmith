import {
  DESIGN_DIR,
  RULEBOOK_DIR,
  chunkSlugs,
  designDir,
  designRulebookDir,
  readChunkMdIfExists,
} from '../lib/project-paths.js';
import { promises as fs } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { styleText } from 'node:util';
import { withLedgerLock } from '../lib/ledger-lock.js';
import { pathExists, readIfExists } from '../lib/read-if-exists.js';
import {
  type VerificationScope,
  computeVerificationScope,
  documentFailure,
  parseVerifiedAgainst,
  resolveCitedSlices,
  scopeForDocuments,
  SCOPE_FULL,
} from './chunk-provenance.js';
import {
  NON_SLICE_FILES,
  parseSliceSource,
  readLiveSlices,
  readRecordedSourcePaths,
  sliceDocuments,
} from './rulebook-sources.js';
import { type InterpretationLine, interpretationLines, parseSupersededClaims } from './build-manifest.js';
import {
  type ClassificationRecord,
  type VerifyRunOptions,
  RUN_ID_RE,
  appendLedgerLine,
  ledgerFilePath,
  latestRunId,
  missingRunMessage,
  readLedgerOrThrow,
  readRunLedgerState,
  checkRecordedSlices,
  stagingSlicesDir,
} from './verify-run.js';
import { atomicWriteFile } from '../lib/atomic-write-file.js';
import { projectDirOption } from '../lib/user-path.js';

// unknown is the normal result before any chunk records a Source hash, and is never collapsed into changed or unchanged.
const PROVENANCE_KINDS = Object.freeze([
  'source-changed',
  'source-unchanged',
  'unknown',
] as const);

export type Provenance = (typeof PROVENANCE_KINDS)[number];

export const RULE_DELTA_KINDS = Object.freeze([
  'cosmetic',
  'sharper',
  'contradictory',
  'unclassified',
] as const);

export type RuleDelta = (typeof RULE_DELTA_KINDS)[number];

const VISUAL_NOTE_RE = /^Visual \(p\.\d+\)(?: \([^:]*\))?:/i;

export function isPresentationLine(line: string): boolean {
  return VISUAL_NOTE_RE.test(line.trim());
}

const CITATION_HEADER_RE = /^p\.\d+,.*:$/;

export function ruleBearingLines(sliceText: string): string[] {
  return sliceText
    .split('\n')
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        !line.startsWith('#') &&
        !CITATION_HEADER_RE.test(line) &&
        !isPresentationLine(line),
    );
}

// Staleness comes from the rule delta alone; provenance is never an input, which deriveStale's single parameter enforces.
const STALE_BY_RULE_DELTA: Record<RuleDelta, boolean> = {
  cosmetic: false,
  sharper: true,
  contradictory: true,
  unclassified: true,
};

export function deriveStale(ruleDelta: RuleDelta): boolean {
  return STALE_BY_RULE_DELTA[ruleDelta];
}

export interface PageSpan {
  first: number;
  last: number;
}

function spansOverlap(a: PageSpan, b: PageSpan): boolean {
  return a.first <= b.last && b.first <= a.last;
}

// Spans come from the slice's own p.N citations, never INDEX.md or the ledger's rangeId, which every unit of a small book shares.
export function livePageSpan(sliceText: string): PageSpan | undefined {
  const pages: number[] = [];
  const citationRe = /\bp\.(\d+)/g;
  let match: RegExpExecArray | null;
  while ((match = citationRe.exec(sliceText)) !== null) {
    pages.push(Number(match[1]));
  }
  if (pages.length === 0) return undefined;
  return { first: Math.min(...pages), last: Math.max(...pages) };
}

const PAIR_KINDS = Object.freeze(['paired', 'presentation-only', 'unpaired-slice'] as const);

export type PairKind = (typeof PAIR_KINDS)[number];

export interface SlicePair {
  pairId: string;
  kind: PairKind;
  span: PageSpan;
  liveSlices: string[];
  stagedSlices: string[];
  stagedUnits: string[];
  liveRuleBearingLines: number;
  stagedRuleBearingLines: number;
  missingSide?: 'live-missing' | 'staged-missing';
}

interface PairSlicesInput {
  liveSlices: { path: string; text: string }[];
  stagedUnits: { unit: string; slicePath: string; rangeId?: string; text: string }[];
  sources: readonly string[];
}

// In a project with several documents the document name leads, since each document has its own page 1.
function derivePairId(span: PageSpan | undefined, fallback: string, document: string | undefined): string {
  const id = span ? `pages-${span.first}-${span.last}` : `unspanned-${fallback}`;
  return document ? `${basename(document)}:${id}` : id;
}

// A slice naming no document in a project with several cannot be placed, so it is refused rather than paired by a guess.
function slicePageDocument(path: string, text: string, sources: readonly string[]): string {
  const documents = sliceDocuments(parseSliceSource(text), sources);
  if (documents.length <= 1) return documents[0] ?? '';
  throw new Error(
    `${path} does not say which document it was transcribed from, and this project has ${documents.length}: ` +
      `${documents.join(', ')}.\n` +
      `Its p.N citations could be pages of any of them, so it cannot be paired. Record its document with\n` +
      `\`npx --no-install boardsmith-pipeline ingest-slice-source <document> ${basename(path)}\` and re-run.`,
  );
}

export function pairSlices(input: PairSlicesInput): SlicePair[] {
  const liveCount = input.liveSlices.length;
  const stagedCount = input.stagedUnits.length;
  const total = liveCount + stagedCount;

  const spans: (PageSpan | undefined)[] = [
    ...input.liveSlices.map((s) => livePageSpan(s.text)),
    ...input.stagedUnits.map((u) => livePageSpan(u.text)),
  ];
  const documents: string[] = [
    ...input.liveSlices.map((s) => slicePageDocument(s.path, s.text, input.sources)),
    ...input.stagedUnits.map((u) => slicePageDocument(u.slicePath, u.text, input.sources)),
  ];

  const parent = Array.from({ length: total }, (_, i) => i);
  function find(x: number): number {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  }
  function union(a: number, b: number): void {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  }

  for (let i = 0; i < total; i++) {
    const spanI = spans[i];
    if (!spanI) continue;
    for (let j = i + 1; j < total; j++) {
      const spanJ = spans[j];
      if (!spanJ) continue;
      if (documents[i] === documents[j] && spansOverlap(spanI, spanJ)) union(i, j);
    }
  }

  const groups = new Map<number, number[]>();
  for (let i = 0; i < total; i++) {
    const root = find(i);
    const members = groups.get(root) ?? [];
    members.push(i);
    groups.set(root, members);
  }

  const results: SlicePair[] = [];
  for (const members of groups.values()) {
    const liveIdx = members.filter((i) => i < liveCount);
    const stagedIdx = members.filter((i) => i >= liveCount).map((i) => i - liveCount);

    const memberSpans = members.map((i) => spans[i]).filter((s): s is PageSpan => Boolean(s));
    const span: PageSpan | undefined =
      memberSpans.length > 0
        ? {
            first: Math.min(...memberSpans.map((s) => s.first)),
            last: Math.max(...memberSpans.map((s) => s.last)),
          }
        : undefined;

    const liveSlices = liveIdx.map((i) => input.liveSlices[i].path);
    const stagedSlices = stagedIdx.map((i) => input.stagedUnits[i].slicePath);
    const stagedUnits = stagedIdx.map((i) => input.stagedUnits[i].unit);

    const liveRuleBearingLines = liveIdx.reduce(
      (sum, i) => sum + ruleBearingLines(input.liveSlices[i].text).length,
      0,
    );
    const stagedRuleBearingLines = stagedIdx.reduce(
      (sum, i) => sum + ruleBearingLines(input.stagedUnits[i].text).length,
      0,
    );

    let kind: PairKind;
    let missingSide: 'live-missing' | 'staged-missing' | undefined;
    if (liveIdx.length === 0 && stagedIdx.length > 0) {
      kind = 'unpaired-slice';
      missingSide = 'live-missing';
    } else if (liveIdx.length > 0 && stagedIdx.length === 0) {
      kind = 'unpaired-slice';
      missingSide = 'staged-missing';
    } else if (liveRuleBearingLines === 0 && stagedRuleBearingLines === 0) {
      kind = 'presentation-only';
    } else {
      kind = 'paired';
    }

    const fallbackId =
      liveSlices[0] ?? stagedUnits[0] ?? `group-${results.length}`;
    results.push({
      pairId: derivePairId(span, fallbackId, input.sources.length > 1 ? documents[members[0]] : undefined),
      kind,
      span: span ?? { first: 0, last: 0 },
      liveSlices,
      stagedSlices,
      stagedUnits,
      liveRuleBearingLines,
      stagedRuleBearingLines,
      ...(missingSide ? { missingSide } : {}),
    });
  }

  results.sort((a, b) => a.pairId.localeCompare(b.pairId));
  return results;
}

export interface ProvenanceResult {
  provenance: Provenance;
  sources: string[];
  recordedHashes: string[];
  changedSources: string[];
  reason: string;
}

async function rulebookSliceFilenames(projectDir: string): Promise<string[]> {
  const entries = await readIfExists(designRulebookDir(projectDir), (p) => fs.readdir(p, { withFileTypes: true }));
  return (entries ?? []).filter((e) => e.isFile() && e.name.endsWith('.md')).map((e) => e.name);
}

async function readChunkTexts(projectDir: string): Promise<Array<{ slug: string; chunkText: string }>> {
  const chunks: Array<{ slug: string; chunkText: string }> = [];
  for (const slug of await chunkSlugs(projectDir)) {
    const chunkText = await readChunkMdIfExists(projectDir, slug);
    if (chunkText !== undefined) chunks.push({ slug, chunkText });
  }
  return chunks;
}

function bareSliceName(path: string): string {
  return path.startsWith('rulebook/') ? path.slice('rulebook/'.length) : path;
}

async function documentsOfLiveSlices(dir: string, liveSlices: string[]): Promise<string[]> {
  const recorded = await readRecordedSourcePaths(dir);
  if (recorded.length === 0) return [];
  const sources = new Set<string>();
  for (const slice of liveSlices) {
    const name = bareSliceName(slice);
    const sliceSource = NON_SLICE_FILES.includes(name)
      ? undefined
      : parseSliceSource(await fs.readFile(join(designRulebookDir(dir), name), 'utf-8'));
    for (const d of sliceDocuments(sliceSource, recorded)) sources.add(d);
  }
  return [...sources].sort();
}

async function compareCitingChunks(
  dir: string,
  liveSlices: string[],
  sources: string[],
  scope: VerificationScope,
): Promise<{ recordedHashes: Set<string>; changedSources: Set<string> }> {
  const currentHashes = new Map<string, string>();
  if (scope.sourcePath && scope.sourceHash) currentHashes.set(scope.sourcePath, scope.sourceHash);
  for (const a of scope.additionalSources ?? []) currentHashes.set(a.sourcePath, a.sourceHash);

  const wantedNames = new Set(liveSlices.map((s) => bareSliceName(s)));
  const sliceFilenames = await rulebookSliceFilenames(dir);
  const recordedHashes = new Set<string>();
  const changedSources = new Set<string>();
  for (const { chunkText } of await readChunkTexts(dir)) {
    const { resolved } = resolveCitedSlices(chunkText, sliceFilenames);
    if (!resolved.some((r) => wantedNames.has(bareSliceName(r)))) continue;
    const parsed = parseVerifiedAgainst(chunkText);
    if (!parsed.sourceHash) continue;
    for (const document of sources) {
      const recordedHash =
        document === scope.sourcePath
          ? parsed.sourceHash
          : parsed.additionalSources.find((a) => a.sourcePath === document)?.sourceHash;
      if (recordedHash) recordedHashes.add(recordedHash);
      if (recordedHash !== currentHashes.get(document)) changedSources.add(document);
    }
  }
  return { recordedHashes, changedSources };
}

export async function resolveProvenance(
  projectDir: string,
  liveSlices: string[],
): Promise<ProvenanceResult> {
  const dir = resolve(projectDir);
  const projectScope = await computeVerificationScope(dir);
  const sourcesArr = await documentsOfLiveSlices(dir, liveSlices);

  const scope = scopeForDocuments(projectScope, sourcesArr);
  if (scope.scope !== SCOPE_FULL) {
    const failed = sourcesArr.filter((d) => documentFailure(projectScope, d) === scope.reason);
    return {
      provenance: 'unknown',
      sources: sourcesArr,
      recordedHashes: [],
      changedSources: [],
      reason:
        `no archived source available to compare against ` +
        `(${scope.reason ?? 'verification scope is not full'}${failed.length > 0 ? `: ${failed.join(', ')}` : ''}) — ` +
        `cannot compute a provenance verdict`,
    };
  }

  const { recordedHashes, changedSources } = await compareCitingChunks(dir, liveSlices, sourcesArr, projectScope);

  if (recordedHashes.size === 0) {
    return {
      provenance: 'unknown',
      sources: sourcesArr,
      recordedHashes: [],
      changedSources: [],
      reason:
        'no chunk citing these live slices records a Source hash — a first-ever verify pass, ' +
        'not a claim this tool can support',
    };
  }

  const changedArr = [...changedSources].sort();
  if (changedArr.length === 0) {
    return {
      provenance: 'source-unchanged',
      sources: sourcesArr,
      recordedHashes: [...recordedHashes].sort(),
      changedSources: [],
      reason: 'every citing chunk was verified against the current version of every document these slices came from',
    };
  }

  return {
    provenance: 'source-changed',
    sources: sourcesArr,
    recordedHashes: [...recordedHashes].sort(),
    changedSources: changedArr,
    reason:
      `at least one citing chunk was not verified against the current version of ${changedArr.join(', ')} ` +
      '— any disagreement is a change the designer must see',
  };
}

async function resolveRunId(projectDir: string, runId?: string): Promise<string> {
  if (runId) {
    if (!RUN_ID_RE.test(runId)) {
      throw new Error(
        `Invalid --run-id "${runId}".\n` +
          `Expected the shape YYYY-MM-DDTHH-MM-SSZ (UTC, colons replaced by "-"), e.g.\n` +
          `2026-07-28T22-18-00Z — the exact value \`npx --no-install boardsmith-pipeline verify-run-init\` printed.`,
      );
    }
    if (!(await pathExists(ledgerFilePath(projectDir, runId)))) throw new Error(await missingRunMessage(projectDir, runId));
    return runId;
  }
  const latest = await latestRunId(projectDir);
  if (latest === undefined) {
    throw new Error(
      `No verify runs found under rulebook/.verify/ in ${projectDir}.\n` +
        `Run \`npx --no-install boardsmith-pipeline verify-run-init\` first.`,
    );
  }
  return latest;
}

async function computeRunPairs(
  projectDir: string,
  runId: string,
): Promise<{
  pairs: SlicePair[];
  provenance: Record<string, ProvenanceResult>;
  classifications: ClassificationRecord[];
  recordedSinceClassified: Set<string>;
  warnings: string[];
}> {
  const warnings: string[] = [];

  const liveSlices = await readLiveSlices(projectDir);

  const stagingDir = stagingSlicesDir(projectDir, runId);
  const { recorded, classifications, recordedSinceClassified, completeRanges } = await readRunLedgerState(projectDir, runId);
  const { intact, missing, warnings: sliceWarnings } = await checkRecordedSlices(stagingDir, recorded, completeRanges);
  warnings.push(...sliceWarnings);

  for (const record of missing) {
    warnings.push(
      `unit "${record.unitId}"'s recorded slice ${record.slicePath} was not found on disk — ` +
        `reporting it as an unpaired finding rather than silently dropping it`,
    );
  }
  // A missing slice keeps empty text so pairSlices reports it as its own unpaired group instead of dropping it.
  const stagedUnits = [
    ...intact.map(({ record, bytes }) => ({ record, text: bytes.toString('utf-8') })),
    ...missing.map((record) => ({ record, text: '' })),
  ].map(({ record, text }) => ({
    unit: record.unitId,
    slicePath: record.slicePath,
    ...(record.rangeId ? { rangeId: record.rangeId } : {}),
    text,
  }));

  const pairs = pairSlices({ liveSlices, stagedUnits, sources: await readRecordedSourcePaths(projectDir) });

  const provenanceEntries = await Promise.all(
    pairs.map(async (p) => [p.pairId, await resolveProvenance(projectDir, p.liveSlices)] as const),
  );
  const provenance: Record<string, ProvenanceResult> = Object.fromEntries(provenanceEntries);

  return { pairs, provenance, classifications, recordedSinceClassified, warnings };
}

export interface VerifyClassifyPairsResult {
  runId: string;
  pairs: SlicePair[];
  provenance: Record<string, ProvenanceResult>;
  warnings: string[];
  summary: { paired: number; presentationOnly: number; unpaired: number; ruleBearingPairs: number };
}

export async function verifyClassifyPairsCommand(
  options: VerifyRunOptions & { runId?: string; liveSlice?: string } = {},
): Promise<VerifyClassifyPairsResult> {
  const projectDir = projectDirOption(options.project);

  if (options.liveSlice !== undefined) {
    const rulebookDir = designRulebookDir(projectDir);
    const abs = resolve(rulebookDir, options.liveSlice);
    const rel = relative(rulebookDir, abs);
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
      throw new Error(
        `--live-slice "${options.liveSlice}" resolves outside ${relative(projectDir, rulebookDir)}.\n` +
          `Pass a path relative to the project's rulebook directory.`,
      );
    }
  }

  const runId = await resolveRunId(projectDir, options.runId);
  const { pairs: allPairs, provenance: allProvenance, warnings } = await computeRunPairs(projectDir, runId);

  const pairs = options.liveSlice
    ? allPairs.filter((p) =>
        p.liveSlices.some((s) => s === `rulebook/${options.liveSlice}` || s === options.liveSlice),
      )
    : allPairs;
  const provenance: Record<string, ProvenanceResult> = Object.fromEntries(
    pairs.map((p) => [p.pairId, allProvenance[p.pairId]]),
  );

  const summary = {
    paired: pairs.filter((p) => p.kind === 'paired').length,
    presentationOnly: pairs.filter((p) => p.kind === 'presentation-only').length,
    unpaired: pairs.filter((p) => p.kind === 'unpaired-slice').length,
    ruleBearingPairs: pairs.filter(
      (p) => p.kind === 'paired' && (p.liveRuleBearingLines > 0 || p.stagedRuleBearingLines > 0),
    ).length,
  };

  const result: VerifyClassifyPairsResult = { runId, pairs, provenance, warnings, summary };

  for (const w of warnings) console.error(styleText('yellow', `⚠ ${w}`));

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  console.log(styleText('green', `✓ Verify-classify pairs — run ${runId}`));
  console.log(
    `  ${styleText('gray', 'paired:')} ${summary.paired}  ${styleText('gray', 'presentation-only:')} ` +
      `${summary.presentationOnly}  ${styleText('gray', 'unpaired:')} ${summary.unpaired}`,
  );
  for (const kind of PAIR_KINDS) {
    const group = pairs.filter((p) => p.kind === kind);
    if (group.length === 0) continue;
    console.log(`  ${styleText('gray', `${kind}:`)} ${group.length} group(s)`);
    for (const p of group) {
      console.log(
        `    - ${p.pairId} (live:${p.liveSlices.length} staged:${p.stagedSlices.length}` +
          `${p.missingSide ? `, missing:${p.missingSide}` : ''})`,
      );
    }
  }
  return result;
}

export interface VerifyClassifyRecordResult {
  runId: string;
  record: ClassificationRecord;
  warnings: string[];
}

const RULE_DELTA_SET: ReadonlySet<string> = new Set(RULE_DELTA_KINDS);

// stale and provenance are derived here, never accepted from a caller; a bad or unquoted label demotes to unclassified instead of throwing.
export async function verifyClassifyRecordCommand(
  options: VerifyRunOptions & {
    runId?: string;
    pairId?: string;
    label?: string;
    evidence?: string;
    quotedPass1?: string;
    quotedPass2?: string;
  } = {},
): Promise<VerifyClassifyRecordResult> {
  const projectDir = projectDirOption(options.project);
  if (!options.runId) throw new Error('verify-classify-record requires --run-id <id>.');
  const runId = await resolveRunId(projectDir, options.runId);
  if (!options.pairId) throw new Error('verify-classify-record requires --pair-id <id>.');

  const { pairs } = await computeRunPairs(projectDir, runId);
  const pair = pairs.find((p) => p.pairId === options.pairId);
  if (!pair) {
    throw new Error(
      `Unknown --pair-id "${options.pairId}" for run "${runId}".\n` +
        `Valid pair ids: ${pairs.map((p) => p.pairId).join(', ') || '(none)'}.\n` +
        `Run \`npx --no-install boardsmith-pipeline verify-classify-pairs --run-id ${runId}\` to list them.`,
    );
  }

  const warnings: string[] = [];
  let ruleDelta: RuleDelta;
  if (options.label !== undefined && RULE_DELTA_SET.has(options.label)) {
    ruleDelta = options.label as RuleDelta;
  } else {
    ruleDelta = 'unclassified';
    const received = options.label === undefined ? '(missing)' : `"${options.label}"`;
    const warning =
      `--label ${received} is not one of ${RULE_DELTA_KINDS.join(', ')} — recording ` +
      `"unclassified" rather than guessing (decision 8: a malformed subagent return is never ` +
      `silently "cosmetic").`;
    warnings.push(warning);
    console.error(styleText('yellow', `⚠ ${warning}`));
  }

  const quotedPass1 = (options.quotedPass1 ?? '').trim();
  const quotedPass2 = (options.quotedPass2 ?? '').trim();
  if (ruleDelta === 'sharper' || ruleDelta === 'contradictory') {
    const missing: string[] = [];
    if (quotedPass1.length === 0) missing.push('quotedPass1');
    if (quotedPass2.length === 0) missing.push('quotedPass2');
    if (missing.length > 0) {
      const warning =
        `--label "${ruleDelta}" requires both --quoted-pass1 and --quoted-pass2 non-empty ` +
        `(decision 9) — ${missing.join(' and ')} was empty/whitespace-only. Recording ` +
        `"unclassified" rather than an evidence-free "${ruleDelta}".`;
      warnings.push(warning);
      console.error(styleText('yellow', `⚠ ${warning}`));
      ruleDelta = 'unclassified';
    }
  }

  const stale = deriveStale(ruleDelta);
  const provenanceResult = await resolveProvenance(projectDir, pair.liveSlices);

  const evidenceParts: string[] = [];
  if (options.evidence && options.evidence.trim().length > 0) evidenceParts.push(options.evidence.trim());
  if (quotedPass1.length > 0) evidenceParts.push(`Pass 1 quote: "${quotedPass1}"`);
  if (quotedPass2.length > 0) evidenceParts.push(`Pass 2 quote: "${quotedPass2}"`);

  const record: ClassificationRecord = {
    kind: 'classification',
    pairId: pair.pairId,
    units: pair.stagedUnits,
    liveSlices: pair.liveSlices,
    stagedSlices: pair.stagedSlices,
    provenance: provenanceResult.provenance,
    ruleDelta,
    stale,
    evidence: evidenceParts.join(' | '),
    recordedAt: new Date().toISOString(),
    ...(quotedPass1.length > 0 ? { quotedPass1 } : {}),
    ...(quotedPass2.length > 0 ? { quotedPass2 } : {}),
  };

  const ledgerFile = ledgerFilePath(projectDir, runId);
  const relLedgerPath = relative(projectDir, ledgerFile);
  await withLedgerLock(ledgerFile, async () => {
    const ledgerText = await readLedgerOrThrow(ledgerFile, runId, projectDir);
    await atomicWriteFile(ledgerFile, appendLedgerLine(ledgerText, relLedgerPath, JSON.stringify(record)));
  });

  const result: VerifyClassifyRecordResult = { runId, record, warnings };
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }
  console.log(
    styleText('green', `✓ Recorded classification for pair "${pair.pairId}": ${ruleDelta} (stale: ${stale})`),
  );
  return result;
}

// unclassified ranks above cosmetic so a pair the tool could not classify is never reported clean.
export const RULE_DELTA_SEVERITY: Record<RuleDelta, number> = Object.freeze({
  cosmetic: 0,
  unclassified: 1,
  sharper: 2,
  contradictory: 3,
});

export interface ChunkVerdict {
  slug: string;
  citedLiveSlices: string[];
  pairIds: string[];
  ruleDelta: RuleDelta;
  stale: boolean;
  attributions: Array<{
    pairId: string;
    liveSlice: string;
    rung: CitationAnchorRung;
    attributed: boolean;
    reason: string;
  }>;
}

export const CITATION_ANCHOR_RUNGS = Object.freeze([
  'quoted-fragment',
  'cited-page',
  'slice-fallback',
] as const);

export type CitationAnchorRung = (typeof CITATION_ANCHOR_RUNGS)[number];

export const MIN_FRAGMENT_CHARS = 12;

function normalizeWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function splitInterpretationClaims(lines: InterpretationLine[], superseded: ReadonlySet<number>): string[] {
  const claims: string[][] = [];
  let current: string[] | undefined;
  for (const line of lines) {
    if (line.claim !== undefined) {
      current = superseded.has(line.claim) ? undefined : [];
      if (current) claims.push(current);
    } else if (line.placeholder) {
      current = undefined;
    }
    current?.push(line.text);
  }
  return claims.map((claim) => claim.join('\n'));
}

export interface ClaimCitationAnchors {
  slices: string[];
  pages: number[];
  fragments: string[];
}

// HTML comments are skipped because the template's guidance comment names example rulebook tokens that must not become anchors.
export function parseClaimCitationAnchors(
  chunkText: string,
  sliceFilenames: string[],
): ClaimCitationAnchors {
  const lines = interpretationLines(chunkText);
  if (lines === undefined) return { slices: [], pages: [], fragments: [] };
  const claims = splitInterpretationClaims(lines, new Set(parseSupersededClaims(chunkText)));

  const slices = new Set<string>();
  const pages = new Set<number>();
  const fragments = new Set<string>();

  const PAGE_RE = /\(p\.(\d+)\)/g;
  const STRAIGHT_QUOTE_RE = /"([^"]+)"/g;
  const CURLY_QUOTE_RE = /“([^”]+)”/g;

  for (const claimText of claims) {
    const { resolved } = resolveCitedSlices(claimText, sliceFilenames);
    for (const s of resolved) slices.add(s);

    let pm: RegExpExecArray | null;
    while ((pm = PAGE_RE.exec(claimText)) !== null) pages.add(Number(pm[1]));

    for (const re of [STRAIGHT_QUOTE_RE, CURLY_QUOTE_RE]) {
      let fm: RegExpExecArray | null;
      while ((fm = re.exec(claimText)) !== null) {
        const frag = fm[1].trim();
        if (frag.length >= MIN_FRAGMENT_CHARS) fragments.add(frag);
      }
    }
  }

  return {
    slices: [...slices].sort(),
    pages: [...pages].sort((a, b) => a - b),
    fragments: [...fragments],
  };
}

export function matchedLiveLine(sliceText: string, quote: string): string | undefined {
  const normalizedQuote = normalizeWhitespace(quote);
  if (!normalizedQuote) return undefined;
  for (const line of sliceText.split('\n')) {
    if (normalizeWhitespace(line).includes(normalizedQuote)) return line;
  }
  return undefined;
}

export function citedPageForLine(sliceText: string, line: string): number | undefined {
  const inline = /p\.(\d+)/.exec(line);
  if (inline) return Number(inline[1]);

  const lines = sliceText.split('\n');
  const idx = lines.findIndex((l) => l === line);
  const start = (idx === -1 ? lines.length : idx) - 1;
  for (let i = start; i >= 0; i--) {
    const trimmed = lines[i].trim();
    const m = /^p\.(\d+),.*:$/.exec(trimmed);
    if (m) return Number(m[1]);
  }
  return undefined;
}

export interface CitationAttribution {
  attributed: boolean;
  rung: CitationAnchorRung;
  reason: string;
}

export function resolveCitationAttribution(input: {
  liveSlice: string;
  liveSliceText: string;
  deltaLine: string;
  deltaLinePage: number | undefined;
  anchors: ClaimCitationAnchors;
}): CitationAttribution {
  const { liveSliceText, deltaLine, deltaLinePage, anchors } = input;
  const normalizedDeltaLine = normalizeWhitespace(deltaLine);

  const sliceFragments = anchors.fragments.filter((f) => liveSliceText.includes(f));

  if (sliceFragments.length > 0) {
    const overlapping = sliceFragments.filter((f) => {
      const nf = normalizeWhitespace(f);
      return normalizedDeltaLine.includes(nf) || nf.includes(normalizedDeltaLine);
    });
    if (overlapping.length > 0) {
      return {
        attributed: true,
        rung: 'quoted-fragment',
        reason:
          `Attributed: this chunk's cited quoted fragment ("${overlapping[0]}") overlaps the ` +
          `changed line.`,
      };
    }
    return {
      attributed: false,
      rung: 'quoted-fragment',
      reason:
        `Not attributed: this chunk cites ${sliceFragments.length} quoted fragment(s) found in ` +
        `this live slice, but none overlaps the changed line ("${normalizedDeltaLine}").`,
    };
  }

  if (anchors.pages.length > 0 && deltaLinePage !== undefined) {
    const attributed = anchors.pages.includes(deltaLinePage);
    return {
      attributed,
      rung: 'cited-page',
      reason: attributed
        ? `Attributed: this chunk cites page ${deltaLinePage}, which matches the changed line's page.`
        : `Not attributed: this chunk cites page(s) ${anchors.pages.join(', ')}, which do not ` +
          `include the changed line's page (${deltaLinePage}).`,
    };
  }

  return {
    attributed: true,
    rung: 'slice-fallback',
    reason:
      'Attributed: no claim-level citation anchor (quoted fragment or page) could be resolved ' +
      'for this slice — decision 18\'s slice-level attribution stands (conservative fallback).',
  };
}

// Staleness follows line deltas in the chunk's own cited slices: real rulebooks pair into one group, so a group verdict would stale every chunk.
async function computeChunkVerdicts(
  projectDir: string,
  pairs: SlicePair[],
  classifications: ClassificationRecord[],
): Promise<{ verdicts: ChunkVerdict[]; warnings: string[] }> {
  const rulebookDir = designRulebookDir(projectDir);
  const sliceFilenames = await rulebookSliceFilenames(projectDir);

  // null means unreadable; caching '' would match no quote and silently report the chunk clean.
  const liveTextCache = new Map<string, string | null>();
  async function liveText(bareName: string): Promise<string | null> {
    if (!liveTextCache.has(bareName)) {
      try {
        liveTextCache.set(bareName, await fs.readFile(join(rulebookDir, bareName), 'utf-8'));
      } catch {
        liveTextCache.set(bareName, null);
      }
    }
    return liveTextCache.get(bareName)!;
  }

  const classificationsByPairId = new Map(classifications.map((c) => [c.pairId, c]));
  const warningSet = new Set<string>();

  const results: ChunkVerdict[] = [];
  for (const { slug, chunkText } of await readChunkTexts(projectDir)) {
    const { resolved } = resolveCitedSlices(chunkText, sliceFilenames);
    if (resolved.length === 0) continue;
    const citedBare = new Set(resolved.map((r) => bareSliceName(r)));
    const anchors = parseClaimCitationAnchors(chunkText, sliceFilenames);

    let ruleDelta: RuleDelta = 'cosmetic';
    const pairIds = new Set<string>();
    const attributions: ChunkVerdict['attributions'] = [];

    for (const pair of pairs) {
      const pairCitedLiveSlices = pair.liveSlices.filter((s) => citedBare.has(bareSliceName(s)));
      if (pairCitedLiveSlices.length === 0) continue;

      if (pair.kind === 'presentation-only') continue;

      const record = classificationsByPairId.get(pair.pairId);
      if (pair.kind === 'unpaired-slice' || !record) {
        pairIds.add(pair.pairId);
        if (RULE_DELTA_SEVERITY.unclassified > RULE_DELTA_SEVERITY[ruleDelta]) {
          ruleDelta = 'unclassified';
        }
        continue;
      }

      if (record.ruleDelta === 'cosmetic') {
        pairIds.add(pair.pairId);
        continue;
      }

      const quote = record.quotedPass1?.trim();
      let affected: string[];
      if (quote && quote.length > 0) {
        let matchedAnywhereInPair = false;
        const unreadableInPair: string[] = [];
        for (const liveSlice of pair.liveSlices) {
          const text = await liveText(bareSliceName(liveSlice));
          if (text === null) {
            unreadableInPair.push(liveSlice);
            continue;
          }
          if (text.includes(quote)) matchedAnywhereInPair = true;
        }

        if (unreadableInPair.length > 0) {
          affected = pairCitedLiveSlices;
          warningSet.add(
            `[unreadable-live-slice] Pair "${pair.pairId}": ${unreadableInPair.length} live ` +
              `slice(s) could not be read (${unreadableInPair.join(', ')}) while attributing a ` +
              `"${record.ruleDelta}" delta — broadened to every cited live slice for chunk ` +
              `"${slug}" rather than reported clean.`,
          );
        } else if (!matchedAnywhereInPair) {
          // The quote matches no live slice in this pair, so a citation-level 'not attributed' would be a fabricated exemption; broaden instead.
          affected = pairCitedLiveSlices;
          warningSet.add(
            `[unattributable-quote] Pair "${pair.pairId}": the recorded quote for a ` +
              `"${record.ruleDelta}" delta does not match verbatim in any live slice of this pair ` +
              `(paraphrase or drift) — broadened to every cited live slice for chunk "${slug}" ` +
              `rather than reported clean.`,
          );
        } else {
          affected = [];
          for (const liveSlice of pairCitedLiveSlices) {
            const text = await liveText(bareSliceName(liveSlice));
            if (text === null || !text.includes(quote)) continue;

            const line = matchedLiveLine(text, quote) ?? quote;
            const page = citedPageForLine(text, line);
            const attribution = resolveCitationAttribution({
              liveSlice,
              liveSliceText: text,
              deltaLine: line,
              deltaLinePage: page,
              anchors,
            });
            attributions.push({
              pairId: pair.pairId,
              liveSlice,
              rung: attribution.rung,
              attributed: attribution.attributed,
              reason: attribution.reason,
            });
            if (attribution.rung === 'slice-fallback') {
              warningSet.add(
                `[unresolved-citation] Chunk "${slug}" cites live slice "${liveSlice}" in pair ` +
                  `"${pair.pairId}", but no claim-level citation anchor (quoted fragment or page) ` +
                  `could be resolved — broadened to decision 18's slice-level attribution rather ` +
                  `than reported clean.`,
              );
            }
            if (attribution.attributed) affected.push(liveSlice);
          }
        }
      } else {
        affected = pairCitedLiveSlices;
      }
      if (affected.length === 0) continue;

      pairIds.add(pair.pairId);
      if (RULE_DELTA_SEVERITY[record.ruleDelta] > RULE_DELTA_SEVERITY[ruleDelta]) {
        ruleDelta = record.ruleDelta;
      }
    }

    results.push({
      slug,
      citedLiveSlices: resolved,
      pairIds: [...pairIds].sort(),
      ruleDelta,
      stale: ruleDelta !== 'cosmetic',
      attributions,
    });
  }
  return { verdicts: results, warnings: [...warningSet] };
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

// A verdict counts only for the staged content it was made on, so a changed or re-recorded pair must be classified again (#837).
function splitCurrentClassifications(
  recorded: ClassificationRecord[],
  pairsById: Map<string, SlicePair>,
  recordedSinceClassified: Set<string>,
): { classifications: ClassificationRecord[]; outOfDatePairs: string[] } {
  const classifications: ClassificationRecord[] = [];
  const outOfDatePairs: string[] = [];
  for (const c of recorded) {
    const pair = pairsById.get(c.pairId);
    if (pair === undefined) continue;
    const current =
      !recordedSinceClassified.has(c.pairId) &&
      sameList(c.units, pair.stagedUnits) &&
      sameList(c.stagedSlices, pair.stagedSlices);
    if (current) classifications.push(c);
    else if (pair.kind === 'paired') outOfDatePairs.push(c.pairId);
  }
  return { classifications, outOfDatePairs };
}

export interface VerifyClassifyStatusResult {
  runId: string;
  pendingPairs: string[];
  outOfDatePairs: string[];
  classified: ClassificationRecord[];
  warnings: string[];
  summary: {
    pairs: number;
    paired: number;
    presentationOnly: number;
    unpaired: number;
    classified: number;
    cosmetic: number;
    sharper: number;
    contradictory: number;
    unclassified: number;
    stale: number;
    cosmeticPct: number;
  };
  chunkVerdicts: ChunkVerdict[];
}

export async function verifyClassifyStatusCommand(
  options: VerifyRunOptions & { runId?: string } = {},
): Promise<VerifyClassifyStatusResult> {
  const projectDir = projectDirOption(options.project);
  const runId = await resolveRunId(projectDir, options.runId);
  const {
    pairs,
    classifications: recordedClassifications,
    recordedSinceClassified,
    warnings: pairingWarnings,
  } = await computeRunPairs(projectDir, runId);

  const pairsById = new Map(pairs.map((p) => [p.pairId, p]));
  const { classifications, outOfDatePairs } = splitCurrentClassifications(
    recordedClassifications,
    pairsById,
    recordedSinceClassified,
  );
  const classifiedByPairId = new Map(classifications.map((c) => [c.pairId, c]));

  const pairedPairs = pairs.filter((p) => p.kind === 'paired');
  const pendingPairs = pairedPairs
    .filter((p) => !classifiedByPairId.has(p.pairId))
    .map((p) => p.pairId);

  const cosmetic = classifications.filter((c) => c.ruleDelta === 'cosmetic').length;
  const sharper = classifications.filter((c) => c.ruleDelta === 'sharper').length;
  const contradictory = classifications.filter((c) => c.ruleDelta === 'contradictory').length;
  const unclassified = classifications.filter((c) => c.ruleDelta === 'unclassified').length;
  const stale = classifications.filter((c) => c.stale).length;

  const pairedRuleBearingClassified = classifications.filter(
    (c) => pairsById.get(c.pairId)?.kind === 'paired',
  );
  const cosmeticOverRuleBearing = pairedRuleBearingClassified.filter(
    (c) => c.ruleDelta === 'cosmetic',
  ).length;
  const cosmeticPct =
    pairedRuleBearingClassified.length > 0
      ? Math.round((cosmeticOverRuleBearing / pairedRuleBearingClassified.length) * 1000) / 10
      : 0;

  const summary = {
    pairs: pairs.length,
    paired: pairedPairs.length,
    presentationOnly: pairs.filter((p) => p.kind === 'presentation-only').length,
    unpaired: pairs.filter((p) => p.kind === 'unpaired-slice').length,
    classified: classifications.length,
    cosmetic,
    sharper,
    contradictory,
    unclassified,
    stale,
    cosmeticPct,
  };

  const { verdicts: chunkVerdicts, warnings: chunkWarnings } = await computeChunkVerdicts(
    projectDir,
    pairs,
    classifications,
  );
  const warnings = [...pairingWarnings, ...chunkWarnings];

  const result: VerifyClassifyStatusResult = {
    runId,
    pendingPairs,
    outOfDatePairs,
    classified: classifications,
    warnings,
    summary,
    chunkVerdicts,
  };

  for (const w of warnings) console.error(styleText('yellow', `⚠ ${w}`));

  if (options.quiet) return result;

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  console.log(styleText('green', `✓ Verify-classify status — run ${runId}`));
  console.log(
    `  ${styleText('gray', 'classified:')} ${summary.classified}/${summary.paired} paired group(s) — ` +
      `${summary.cosmetic} cosmetic, ${summary.sharper} sharper, ${summary.contradictory} contradictory, ` +
      `${summary.unclassified} unclassified (cosmeticPct: ${summary.cosmeticPct}%)`,
  );
  if (pendingPairs.length > 0) {
    console.log(`  ${styleText('yellow', 'pending:')} ${pendingPairs.join(', ')}`);
  }
  const staleChunks = chunkVerdicts.filter((c) => c.stale);
  if (staleChunks.length > 0) {
    console.log(`  ${styleText('yellow', 'stale chunks:')} ${staleChunks.map((c) => c.slug).join(', ')}`);
  }
  return result;
}
