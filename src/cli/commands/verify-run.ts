import {
  designRulebookDir,
} from '../lib/project-paths.js';
import { sha256Hex } from '../lib/hash.js';
import { pathExists, readIfExists } from '../lib/read-if-exists.js';
import { withLedgerLock } from '../lib/ledger-lock.js';
import { atomicWriteFile } from '../lib/atomic-write-file.js';
import { promises as fs } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { posixRelative } from '../lib/posix-path.js';
import { styleText } from 'node:util';
import { parseSliceSource, readRecordedSourcePaths, sliceDocuments } from './rulebook-sources.js';
import { projectDirOption } from '../lib/user-path.js';

export interface VerifyRunOptions {
  project?: string;
  json?: boolean;
  // json: false alone is not enough: it still prints the human report into a composing caller's --json output.
  quiet?: boolean;
}

// Fixed-width UTC, so the latest run is a plain string sort; colons are replaced because the id becomes a folder name.
export const RUN_ID_RE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z$/;

// Checked on every read too: the persisted manifest is untrusted, and a range id must never compose into a path.
const RANGE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

interface ManifestRange {
  rangeId: string;
  source: string;
  pages: string;
}

export const RUN_LEDGER_BEGIN = '<!-- boardsmith:verify-run:begin -->';
export const RUN_LEDGER_END = '<!-- boardsmith:verify-run:end -->';

const RUN_MANIFEST_BEGIN = '<!-- boardsmith:verify-run:manifest:begin -->';
const RUN_MANIFEST_END = '<!-- boardsmith:verify-run:manifest:end -->';

export interface LedgerRecord {
  kind?: 'unit';
  unitId: string;
  slicePath: string;
  sha256: string;
  recordedAt: string;
  rangeId?: string;
}

export interface RangeMarkerRecord {
  kind: 'range-complete' | 'range-reset';
  rangeId: string;
  recordedAt: string;
}

export interface ClassificationRecord {
  kind: 'classification';
  pairId: string;
  units: string[];
  liveSlices: string[];
  stagedSlices: string[];
  provenance: 'source-changed' | 'source-unchanged' | 'unknown';
  ruleDelta: 'cosmetic' | 'sharper' | 'contradictory' | 'unclassified';
  stale: boolean;
  evidence: string;
  recordedAt: string;
  quotedPass1?: string;
  quotedPass2?: string;
}

export interface ImpactRecord {
  kind: 'impact';
  slug: string;
  ruleDelta: string;
  stale: boolean;
  attributions: Array<{
    pairId: string;
    liveSlice: string;
    rung: string;
    attributed: boolean;
    reason: string;
  }>;
  chunkStatus: string;
  driftState: 'clean' | 'drifted' | 'unknown';
  markerWritten: boolean;
  recordedAt: string;
}

export interface AdjudicationRecord {
  kind: 'adjudication';
  pairId: string;
  outcome: 'resolved' | 'UNADJUDICATED';
  rulingNumber?: number;
  quotedPass1: string;
  quotedPass2: string;
  recordedAt: string;
}

function mintRunId(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}T` +
    `${pad(now.getUTCHours())}-${pad(now.getUTCMinutes())}-${pad(now.getUTCSeconds())}Z`
  );
}

function assertValidRunId(runId: string): void {
  if (!RUN_ID_RE.test(runId)) {
    throw new Error(
      `Invalid --run-id "${runId}".\n` +
        `Expected the shape YYYY-MM-DDTHH-MM-SSZ (UTC, colons replaced by "-"), e.g.\n` +
        `2026-07-28T22-18-00Z. Omit --run-id to mint a fresh one, or pass the exact value\n` +
        `\`npx --no-install boardsmith-pipeline verify-run-init\` printed for the run you want to resume.`,
    );
  }
}

function assertValidRangeId(rangeId: string): void {
  if (!RANGE_ID_RE.test(rangeId)) {
    throw new Error(
      `Invalid range id "${rangeId}".\n` +
        `Expected letters, digits, ".", "_", or "-" only (no path separators) — e.g. "1-1" or\n` +
        `"9-16".`,
    );
  }
}

function runRootDir(projectDir: string, runId: string): string {
  assertValidRunId(runId);
  const verifyRoot = join(designRulebookDir(projectDir), '.verify');
  const dir = resolve(verifyRoot, runId);
  const rel = relative(verifyRoot, dir);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(
      `Resolved staging path for run-id "${runId}" escapes ${verifyRoot}. Refusing to create it.`,
    );
  }
  return dir;
}

async function runIdFolders(projectDir: string): Promise<string[]> {
  const entries = await readIfExists(join(designRulebookDir(projectDir), '.verify'), (p) => fs.readdir(p, { withFileTypes: true }));
  return (entries ?? [])
    .filter((e) => e.isDirectory() && RUN_ID_RE.test(e.name))
    .map((e) => e.name)
    .sort();
}

export async function listRunIds(projectDir: string): Promise<string[]> {
  const runs: string[] = [];
  for (const id of await runIdFolders(projectDir)) {
    if (await pathExists(ledgerFilePath(projectDir, id))) runs.push(id);
  }
  return runs;
}

export async function latestRunId(projectDir: string): Promise<string | undefined> {
  const runs = await listRunIds(projectDir);
  for (const id of await runIdFolders(projectDir)) {
    if (!runs.includes(id)) console.error(styleText('yellow', `⚠ ${await missingRunMessage(projectDir, id)}`));
  }
  return runs.at(-1);
}

export function stagingSlicesDir(projectDir: string, runId: string): string {
  return resolve(runRootDir(projectDir, runId), 'slices');
}

export function rulingVerdictsLedgerPath(projectDir: string, runId: string): string {
  return join(runRootDir(projectDir, runId), 'RULING-VERDICTS.md');
}

export function ledgerFilePath(projectDir: string, runId: string): string {
  return join(runRootDir(projectDir, runId), 'RUN.md');
}

function renderEmptyRunMd(runId: string, ranges: ManifestRange[]): string {
  const manifestBody = ranges.map((r) => JSON.stringify(r)).join('\n');
  return (
    `# Verify Run Ledger — ${runId}\n\n` +
    `<!-- MACHINE-OWNED. Do not write between the fences below by hand, and do not move or\n` +
    `     delete them. This file is written by \`npx --no-install boardsmith-pipeline verify-run-init\`/\`verify-run-record\`\n` +
    `     and read by \`npx --no-install boardsmith-pipeline verify-run-status\`. -->\n\n` +
    `<!-- The manifest below is the page-range dispatch plan, decided ONCE at verify-run-init\n` +
    `     time and never rewritten — resume reads it rather than re-deriving the range\n` +
    `     decomposition. -->\n\n` +
    `${RUN_MANIFEST_BEGIN}\n${manifestBody}${manifestBody ? '\n' : ''}${RUN_MANIFEST_END}\n\n` +
    `<!-- The ledger below is append-only. Each line between the fences is one self-delimiting\n` +
    `     JSON record for one completed slice-unit, or one range-level marker\n` +
    `     (range-complete/range-reset). -->\n\n` +
    `${RUN_LEDGER_BEGIN}\n${RUN_LEDGER_END}\n`
  );
}

export function locateFences(
  ledgerText: string,
  relLedgerPath: string,
): { beginIdx: number; endIdx: number } {
  const beginIdx = ledgerText.indexOf(RUN_LEDGER_BEGIN);
  const endIdx = ledgerText.indexOf(RUN_LEDGER_END);
  if (beginIdx === -1 || endIdx === -1 || endIdx < beginIdx) {
    throw new Error(
      `${relLedgerPath} is missing its machine-owned fences.\n` +
        `Expected ${RUN_LEDGER_BEGIN} ... ${RUN_LEDGER_END}.\n` +
        `This file is written by \`npx --no-install boardsmith-pipeline verify-run-init\`/\`verify-run-record\`, never by\n` +
        `hand, and re-running verify-run-init with this run's id leaves it as it is.\n` +
        `From the project directory, restore the committed copy with \`git restore ${relLedgerPath}\`,\n` +
        `then re-run this command. The restore drops every slice recorded since that commit:\n` +
        `\`npx --no-install boardsmith-pipeline verify-run-status\` no longer lists those units as recorded, and lists any range\n` +
        `completed since then as pending, so record them again with \`npx --no-install boardsmith-pipeline verify-run-record\`.\n` +
        `If it was never committed, start a new run with \`npx --no-install boardsmith-pipeline verify-run-init\` (no --run-id)\n` +
        `and stage its slices again.`,
    );
  }
  return { beginIdx, endIdx };
}

function locateManifestFences(ledgerText: string): { beginIdx: number; endIdx: number } | undefined {
  const beginIdx = ledgerText.indexOf(RUN_MANIFEST_BEGIN);
  const endIdx = ledgerText.indexOf(RUN_MANIFEST_END);
  if (beginIdx === -1 || endIdx === -1 || endIdx < beginIdx) return undefined;
  return { beginIdx, endIdx };
}

function parseManifest(ledgerText: string): ManifestRange[] {
  const fences = locateManifestFences(ledgerText);
  if (!fences) return [];
  const body = ledgerText.slice(fences.beginIdx + RUN_MANIFEST_BEGIN.length, fences.endIdx);
  const ranges: ManifestRange[] = [];
  for (const raw of body.split('\n').map((l) => l.trim()).filter((l) => l.length > 0)) {
    try {
      const obj = JSON.parse(raw);
      if (
        obj &&
        typeof obj === 'object' &&
        typeof obj.rangeId === 'string' &&
        RANGE_ID_RE.test(obj.rangeId) &&
        typeof obj.source === 'string' &&
        typeof obj.pages === 'string'
      ) {
        ranges.push({ rangeId: obj.rangeId, source: obj.source, pages: obj.pages });
      }
    } catch {
      // Skipped, not thrown: the manifest only advises resume's dispatch and is not needed for crash safety.
    }
  }
  return ranges;
}

async function buildManifest(projectDir: string, requested: Record<string, string[]>): Promise<ManifestRange[]> {
  const recorded = await readRecordedSourcePaths(projectDir);
  const listed = recorded.length > 0 ? recorded.join(', ') : '(none — archive the rulebook first)';
  for (const source of Object.keys(requested)) {
    if (!recorded.includes(source)) {
      throw new Error(
        `--ranges names ${source}, which is not a document rulebook/INDEX.md records.\n` +
          `Recorded documents: ${listed}. Key each document's page ranges by its path exactly as recorded.`,
      );
    }
  }
  const ranges: ManifestRange[] = [];
  for (const source of recorded) {
    const pages = (requested[source] ?? []).map((p) => p.trim()).filter((p) => p.length > 0);
    if (pages.length === 0) {
      throw new Error(
        `--ranges gives no page range for ${source}.\n` +
          `A verify pass re-transcribes every archived document the rules come from, so the manifest must\n` +
          `cover each one: ${listed}.`,
      );
    }
    for (const p of pages) {
      const rangeId = recorded.length > 1 ? `${basename(source)}:${p}` : p;
      assertValidRangeId(rangeId);
      ranges.push({ rangeId, source, pages: p });
    }
  }
  return ranges;
}

export function appendLedgerLine(ledgerText: string, relLedgerPath: string, newLine: string): string {
  const { beginIdx, endIdx } = locateFences(ledgerText, relLedgerPath);
  const bodyStart = beginIdx + RUN_LEDGER_BEGIN.length;
  let body = ledgerText.slice(bodyStart, endIdx);
  if (body.length > 0 && !body.endsWith('\n')) body += '\n';
  body += `${newLine}\n`;
  return ledgerText.slice(0, bodyStart) + body + ledgerText.slice(endIdx);
}

export interface ParsedUnitLine {
  type: 'unit';
  index: number;
  record: LedgerRecord;
}
export interface ParsedMarkerLine {
  type: 'marker';
  index: number;
  record: RangeMarkerRecord;
}
export interface ParsedClassificationLine {
  type: 'classification';
  index: number;
  record: ClassificationRecord;
}
export interface ParsedImpactLine {
  type: 'impact';
  index: number;
  record: ImpactRecord;
}
export interface ParsedAdjudicationLine {
  type: 'adjudication';
  index: number;
  record: AdjudicationRecord;
}
export type ParsedLine =
  | ParsedUnitLine
  | ParsedMarkerLine
  | ParsedClassificationLine
  | ParsedImpactLine
  | ParsedAdjudicationLine;

// File order matters: a range-reset supersedes only earlier units; an unparseable line reads as not recorded so resume re-dispatches it.
export function parseLedgerBody(
  ledgerText: string,
  relLedgerPath: string,
): { lines: ParsedLine[]; malformedLines: string[] } {
  const { beginIdx, endIdx } = locateFences(ledgerText, relLedgerPath);
  const body = ledgerText.slice(beginIdx + RUN_LEDGER_BEGIN.length, endIdx);
  const rawLines = body
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const lines: ParsedLine[] = [];
  const malformedLines: string[] = [];
  rawLines.forEach((line, index) => {
    try {
      const obj: unknown = JSON.parse(line);
      if (!obj || typeof obj !== 'object') {
        malformedLines.push(line);
        return;
      }
      const rec = obj as Record<string, unknown>;
      if (rec.kind === 'range-complete' || rec.kind === 'range-reset') {
        if (typeof rec.rangeId === 'string' && typeof rec.recordedAt === 'string') {
          lines.push({
            type: 'marker',
            index,
            record: { kind: rec.kind, rangeId: rec.rangeId, recordedAt: rec.recordedAt },
          });
        } else {
          malformedLines.push(line);
        }
        return;
      }
      if (rec.kind === 'classification') {
        // A malformed line goes to malformedLines, never thrown; enum membership is the record command's job, not this parser's.
        const isStringArray = (v: unknown): v is string[] =>
          Array.isArray(v) && v.every((x) => typeof x === 'string');
        if (
          typeof rec.pairId === 'string' &&
          isStringArray(rec.units) &&
          isStringArray(rec.liveSlices) &&
          isStringArray(rec.stagedSlices) &&
          typeof rec.provenance === 'string' &&
          typeof rec.ruleDelta === 'string' &&
          typeof rec.stale === 'boolean' &&
          typeof rec.evidence === 'string' &&
          typeof rec.recordedAt === 'string' &&
          (rec.quotedPass1 === undefined || typeof rec.quotedPass1 === 'string') &&
          (rec.quotedPass2 === undefined || typeof rec.quotedPass2 === 'string')
        ) {
          lines.push({
            type: 'classification',
            index,
            record: {
              kind: 'classification',
              pairId: rec.pairId,
              units: rec.units,
              liveSlices: rec.liveSlices,
              stagedSlices: rec.stagedSlices,
              provenance: rec.provenance as ClassificationRecord['provenance'],
              ruleDelta: rec.ruleDelta as ClassificationRecord['ruleDelta'],
              stale: rec.stale,
              evidence: rec.evidence,
              recordedAt: rec.recordedAt,
              ...(typeof rec.quotedPass1 === 'string' ? { quotedPass1: rec.quotedPass1 } : {}),
              ...(typeof rec.quotedPass2 === 'string' ? { quotedPass2: rec.quotedPass2 } : {}),
            },
          });
        } else {
          malformedLines.push(line);
        }
        return;
      }
      if (rec.kind === 'impact') {
        const isAttributionArray = (
          v: unknown,
        ): v is ImpactRecord['attributions'] =>
          Array.isArray(v) &&
          v.every(
            (a) =>
              a &&
              typeof a === 'object' &&
              typeof (a as Record<string, unknown>).pairId === 'string' &&
              typeof (a as Record<string, unknown>).liveSlice === 'string' &&
              typeof (a as Record<string, unknown>).rung === 'string' &&
              typeof (a as Record<string, unknown>).attributed === 'boolean' &&
              typeof (a as Record<string, unknown>).reason === 'string',
          );
        if (
          typeof rec.slug === 'string' &&
          typeof rec.ruleDelta === 'string' &&
          typeof rec.stale === 'boolean' &&
          isAttributionArray(rec.attributions) &&
          typeof rec.chunkStatus === 'string' &&
          typeof rec.driftState === 'string' &&
          typeof rec.markerWritten === 'boolean' &&
          typeof rec.recordedAt === 'string'
        ) {
          lines.push({
            type: 'impact',
            index,
            record: {
              kind: 'impact',
              slug: rec.slug,
              ruleDelta: rec.ruleDelta,
              stale: rec.stale,
              attributions: rec.attributions,
              chunkStatus: rec.chunkStatus,
              driftState: rec.driftState as ImpactRecord['driftState'],
              markerWritten: rec.markerWritten,
              recordedAt: rec.recordedAt,
            },
          });
        } else {
          malformedLines.push(line);
        }
        return;
      }
      if (rec.kind === 'adjudication') {
        if (
          typeof rec.pairId === 'string' &&
          typeof rec.outcome === 'string' &&
          (rec.rulingNumber === undefined || typeof rec.rulingNumber === 'number') &&
          typeof rec.quotedPass1 === 'string' &&
          typeof rec.quotedPass2 === 'string' &&
          typeof rec.recordedAt === 'string'
        ) {
          lines.push({
            type: 'adjudication',
            index,
            record: {
              kind: 'adjudication',
              pairId: rec.pairId,
              outcome: rec.outcome as AdjudicationRecord['outcome'],
              ...(typeof rec.rulingNumber === 'number' ? { rulingNumber: rec.rulingNumber } : {}),
              quotedPass1: rec.quotedPass1,
              quotedPass2: rec.quotedPass2,
              recordedAt: rec.recordedAt,
            },
          });
        } else {
          malformedLines.push(line);
        }
        return;
      }
      if (
        (rec.kind === undefined || rec.kind === 'unit') &&
        typeof rec.unitId === 'string' &&
        typeof rec.slicePath === 'string' &&
        typeof rec.sha256 === 'string' &&
        typeof rec.recordedAt === 'string' &&
        (rec.rangeId === undefined || typeof rec.rangeId === 'string')
      ) {
        lines.push({
          type: 'unit',
          index,
          record: {
            unitId: rec.unitId,
            slicePath: rec.slicePath,
            sha256: rec.sha256,
            recordedAt: rec.recordedAt,
            ...(typeof rec.rangeId === 'string' ? { rangeId: rec.rangeId } : {}),
          },
        });
      } else {
        malformedLines.push(line);
      }
    } catch {
      malformedLines.push(line);
    }
  });
  return { lines, malformedLines };
}

export function resolveLedgerState(lines: ParsedLine[]): {
  recorded: LedgerRecord[];
  completeRanges: Set<string>;
  classifications: ClassificationRecord[];
  recordedSinceClassified: Set<string>;
  impacts: ImpactRecord[];
  adjudications: AdjudicationRecord[];
} {
  const lastResetIndex = new Map<string, number>();
  const lastCompleteIndex = new Map<string, number>();
  for (const line of lines) {
    if (line.type !== 'marker') continue;
    if (line.record.kind === 'range-reset') {
      lastResetIndex.set(line.record.rangeId, line.index);
    } else {
      lastCompleteIndex.set(line.record.rangeId, line.index);
    }
  }

  const recorded: LedgerRecord[] = [];
  for (const line of lines) {
    if (line.type !== 'unit') continue;
    const { rangeId } = line.record;
    if (rangeId) {
      const resetAt = lastResetIndex.get(rangeId);
      if (resetAt !== undefined && line.index < resetAt) continue;
    }
    recorded.push(line.record);
  }

  const completeRanges = new Set<string>();
  for (const [rangeId, completeIdx] of lastCompleteIndex) {
    const resetIdx = lastResetIndex.get(rangeId) ?? -1;
    if (completeIdx > resetIdx) completeRanges.add(rangeId);
  }

  const classificationsByPairId = new Map<string, ParsedClassificationLine>();
  for (const line of lines) {
    if (line.type !== 'classification') continue;
    classificationsByPairId.set(line.record.pairId, line);
  }

  // Ledger order, not recordedAt: two records can share a millisecond, file order cannot.
  const lastUnitIndex = new Map<string, number>();
  for (const line of lines) {
    if (line.type === 'unit') lastUnitIndex.set(line.record.unitId, line.index);
  }
  const recordedSinceClassified = new Set<string>();
  for (const { record, index } of classificationsByPairId.values()) {
    if (record.units.some((u) => (lastUnitIndex.get(u) ?? -1) > index)) recordedSinceClassified.add(record.pairId);
  }

  const impactsBySlug = new Map<string, ImpactRecord>();
  for (const line of lines) {
    if (line.type !== 'impact') continue;
    impactsBySlug.set(line.record.slug, line.record);
  }

  const adjudicationsByPairId = new Map<string, AdjudicationRecord>();
  for (const line of lines) {
    if (line.type !== 'adjudication') continue;
    adjudicationsByPairId.set(line.record.pairId, line.record);
  }

  return {
    recorded,
    completeRanges,
    classifications: [...classificationsByPairId.values()].map((l) => l.record),
    recordedSinceClassified,
    impacts: [...impactsBySlug.values()],
    adjudications: [...adjudicationsByPairId.values()],
  };
}

export async function readRunLedgerState(
  projectDir: string,
  runId: string,
): Promise<ReturnType<typeof resolveLedgerState>> {
  const ledgerFile = ledgerFilePath(projectDir, runId);
  const ledgerText = await readLedgerOrThrow(ledgerFile, runId, projectDir);
  return resolveLedgerState(parseLedgerBody(ledgerText, posixRelative(projectDir, ledgerFile)).lines);
}

function sliceMismatchWarning(record: LedgerRecord, completeRanges: Set<string>): string {
  const mismatch = `unit "${record.unitId}"'s recorded sha256 no longer matches ${record.slicePath} on disk (hand-edit or tamper detected)`;
  if (record.rangeId && !completeRanges.has(record.rangeId)) {
    return (
      `${mismatch} — treating as NOT recorded. Restore the slice's recorded text, or reset its range ` +
      `with \`verify-run-record --reset-range ${record.rangeId}\` and record it again.`
    );
  }
  // A complete range cannot be reset, so its unit is as final as one recorded without a range.
  const final = record.rangeId ? `Its range "${record.rangeId}" is complete` : 'It was recorded without a range';
  return (
    `${mismatch} — leaving its slice out. ${final}, so it cannot be recorded ` +
    `again in this run. Restore the slice's recorded text, or, if that text is lost, start a new run ` +
    `with \`npx --no-install boardsmith-pipeline verify-run-init\` (no \`--run-id\`).`
  );
}

export async function checkRecordedSlices(
  stagingDir: string,
  records: LedgerRecord[],
  completeRanges: Set<string>,
): Promise<{ intact: { record: LedgerRecord; bytes: Buffer }[]; missing: LedgerRecord[]; warnings: string[] }> {
  const intact: { record: LedgerRecord; bytes: Buffer }[] = [];
  const missing: LedgerRecord[] = [];
  const warnings: string[] = [];
  for (const record of records) {
    const sliceAbs = resolve(stagingDir, record.slicePath);
    const relToStaging = relative(stagingDir, sliceAbs);
    if (relToStaging === '' || relToStaging.startsWith('..') || isAbsolute(relToStaging)) {
      warnings.push(
        `unit "${record.unitId}"'s recorded slice path escapes the staging dir — treating as NOT recorded`,
      );
      continue;
    }
    const bytes = await readIfExists(sliceAbs, (p) => fs.readFile(p));
    if (bytes === undefined) {
      missing.push(record);
      continue;
    }
    if (sha256Hex(bytes) !== record.sha256) {
      warnings.push(sliceMismatchWarning(record, completeRanges));
      continue;
    }
    intact.push({ record, bytes });
  }
  return { intact, missing, warnings };
}

export interface VerifyRunInitResult {
  runId: string;
  stagingDir: string;
  ledgerPath: string;
  created: boolean;
  ranges: ManifestRange[];
}

export async function verifyRunInitCommand(
  options: VerifyRunOptions & { runId?: string; ranges?: Record<string, string[]> } = {},
): Promise<VerifyRunInitResult> {
  const projectDir = projectDirOption(options.project);
  const rulebookDir = designRulebookDir(projectDir);

  if ((await readIfExists(rulebookDir, (p) => fs.stat(p))) === undefined) {
    throw new Error(
      `No rulebook/ directory in ${projectDir}.\n` +
        `A verify run re-transcribes an existing rulebook — run \`npx --no-install boardsmith-pipeline ingest-archive\`\n` +
        `first, or pass --project <dir> to target a different project.`,
    );
  }

  const runId = options.runId ? (assertValidRunId(options.runId), options.runId) : mintRunId(new Date());

  const stagingDir = stagingSlicesDir(projectDir, runId);
  const ledgerFile = ledgerFilePath(projectDir, runId);

  await fs.mkdir(stagingDir, { recursive: true });

  let created: boolean;
  let ranges: ManifestRange[];
  const existingText = await readIfExists(ledgerFile, (p) => fs.readFile(p, 'utf-8'));
  if (existingText !== undefined) {
    created = false;
    // The manifest was decided at first init and is never re-derived, so a resuming call's ranges are ignored.
    ranges = parseManifest(existingText);
  } else {
    ranges = options.ranges ? await buildManifest(projectDir, options.ranges) : [];
    await atomicWriteFile(ledgerFile, renderEmptyRunMd(runId, ranges));
    created = true;
  }

  const result: VerifyRunInitResult = {
    runId,
    stagingDir: posixRelative(projectDir, stagingDir),
    ledgerPath: posixRelative(projectDir, ledgerFile),
    created,
    ranges,
  };

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  console.log(styleText('green', created ? '✓ Allocated verify run' : '✓ Resuming existing verify run'));
  console.log(`  ${styleText('gray', 'run-id:')} ${runId}`);
  console.log(`  ${styleText('gray', 'staging:')} ${result.stagingDir}`);
  console.log(`  ${styleText('gray', 'ledger:')} ${result.ledgerPath}`);
  for (const r of ranges) {
    console.log(`  ${styleText('gray', 'range:')} ${r.rangeId} — pages ${r.pages} of ${r.source}`);
  }
  return result;
}

export interface VerifyRunRecordResult {
  runId: string;
  unitId: string;
  slicePath: string;
  sha256: string;
  alreadyRecorded: boolean;
  rangeId?: string;
}

export interface VerifyRunRangeActionResult {
  runId: string;
  rangeId: string;
  action: 'range-complete' | 'range-reset';
  alreadyRecorded: boolean;
}

async function present(path: string): Promise<boolean> {
  try {
    return (await readIfExists(path, fs.lstat)) !== undefined;
  } catch {
    return true;
  }
}

// Never suggests init with this id: a mistyped id would become a real, latest run (#833).
export async function missingRunMessage(projectDir: string, runId: string): Promise<string> {
  // Throws, naming RUN.md, when something stands there that cannot be read: the message readLedgerOrThrow gives.
  await pathExists(ledgerFilePath(projectDir, runId));
  const runDir = runRootDir(projectDir, runId);
  if (await present(runDir)) {
    const noRun = `${posixRelative(projectDir, runDir)}/ has no RUN.md, so verify-run-init did not make it.\n`;
    const verdicts = rulingVerdictsLedgerPath(projectDir, runId);
    if (await present(verdicts)) {
      return (
        noRun +
        `It holds ${posixRelative(projectDir, verdicts)}: verdicts recorded under the mistyped id "${runId}". ` +
        `Use \`npx --no-install boardsmith-pipeline verify-ruling-record --run-id <right run>\` to re-record them against the right run ` +
        `before removing the folder.`
      );
    }
    return noRun + `Remove that folder; it is not a verify run.`;
  }
  const existing = await listRunIds(projectDir);
  return (
    `No verify run "${runId}" found in ${projectDir}.\n` +
    (existing.length > 0
      ? `Runs that do exist: ${existing.join(', ')}.`
      : `No verify runs exist yet. Run \`npx --no-install boardsmith-pipeline verify-run-init\` first.`)
  );
}

export async function readLedgerOrThrow(
  ledgerFile: string,
  runId: string,
  projectDir: string,
): Promise<string> {
  const text = await readIfExists(ledgerFile, (p) => fs.readFile(p, 'utf-8'));
  if (text === undefined) throw new Error(await missingRunMessage(projectDir, runId));
  return text;
}

function manifestRangeFor(manifest: ManifestRange[], rangeId: string, runId: string): ManifestRange | undefined {
  if (manifest.length === 0) return undefined;
  const range = manifest.find((r) => r.rangeId === rangeId);
  if (!range) {
    throw new Error(
      `Range "${rangeId}" is not in run "${runId}"'s persisted manifest (${manifest.map((r) => r.rangeId).join(', ')}).\n` +
        `The manifest is decided once at \`verify-run-init\` — pass a range id it actually lists.`,
    );
  }
  return range;
}

async function assertSliceNamesRangeDocument(
  projectDir: string,
  sliceText: string,
  slice: string,
  range: ManifestRange,
): Promise<void> {
  const documents = sliceDocuments(parseSliceSource(sliceText), await readRecordedSourcePaths(projectDir));
  if (documents.length === 1 && documents[0] === range.source) return;
  const named = parseSliceSource(sliceText);
  throw new Error(
    (named
      ? `Staged slice ${slice} names ${named}, but range ${range.rangeId} is a range of ${range.source}.\n`
      : `Staged slice ${slice} does not say which document it was transcribed from (range ${range.rangeId} is a range of ${range.source}).\n`) +
      `The transcription contract writes "Source: ${range.source}" under the slice's title, from the\n` +
      `dispatch's \`Source record:\` line. Nothing was recorded. Reset the range with \`--reset-range\` if\n` +
      `it already has recorded units, then re-dispatch it with the pointer block from verify/staging-dispatch.md.`,
  );
}

async function recordRangeMarker(
  kind: 'range-complete' | 'range-reset',
  options: { project?: string; runId: string; rangeId: string; json?: boolean },
): Promise<VerifyRunRangeActionResult> {
  const projectDir = projectDirOption(options.project);
  const { runId, rangeId } = options;
  assertValidRunId(runId);
  assertValidRangeId(rangeId);

  const ledgerFile = ledgerFilePath(projectDir, runId);
  const relLedgerPath = posixRelative(projectDir, ledgerFile);
  const ledgerText = await readLedgerOrThrow(ledgerFile, runId, projectDir);

  manifestRangeFor(parseManifest(ledgerText), rangeId, runId);

  const { lines, malformedLines } = parseLedgerBody(ledgerText, relLedgerPath);
  void malformedLines;
  const { completeRanges } = resolveLedgerState(lines);

  if (kind === 'range-complete') {
    if (completeRanges.has(rangeId)) {
      const result: VerifyRunRangeActionResult = { runId, rangeId, action: kind, alreadyRecorded: true };
      if (options.json) console.log(JSON.stringify(result, null, 2));
      else console.log(styleText('gray', `= range "${rangeId}" was already complete for run ${runId} — no-op`));
      return result;
    }
  } else {
    // Never reset a complete range: that would discard verified work; resetting is only for a range interrupted mid-coverage.
    if (completeRanges.has(rangeId)) {
      throw new Error(
        `Range "${rangeId}" is already fully recorded for run "${runId}".\n` +
          `Refusing to reset a complete range — that would discard already-verified work.\n` +
          `Resetting exists only to supersede a range interrupted mid-dispatch (some units\n` +
          `recorded, no range-complete marker) before redispatching it fresh.`,
      );
    }
  }

  const marker: RangeMarkerRecord = { kind, rangeId, recordedAt: new Date().toISOString() };
  const newText = appendLedgerLine(ledgerText, relLedgerPath, JSON.stringify(marker));
  await atomicWriteFile(ledgerFile, newText);

  const result: VerifyRunRangeActionResult = { runId, rangeId, action: kind, alreadyRecorded: false };
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (kind === 'range-complete') {
    console.log(styleText('green', `✓ Range "${rangeId}" marked complete`));
  } else {
    console.log(styleText('yellow', `↺ Range "${rangeId}" reset — its prior units will read as NOT recorded`));
  }
  return result;
}

// The slice is confirmed on disk before anything is appended, so a record never outruns the write it describes.
export async function verifyRunRecordCommand(
  options: VerifyRunRecordOptions = {},
): Promise<VerifyRunRecordResult | VerifyRunRangeActionResult> {
  const { runId } = options;
  if (!runId) throw new Error('verify-run-record requires --run-id <id>.');
  assertValidRunId(runId);
  const projectDir = projectDirOption(options.project);
  const ledgerFile = ledgerFilePath(projectDir, runId);
  // The lock file sits beside the ledger, so a run that was never initialised is refused first.
  await readLedgerOrThrow(ledgerFile, runId, projectDir);
  return withLedgerLock(ledgerFile, () => recordInRun(options, runId));
}

interface VerifyRunRecordOptions extends VerifyRunOptions {
  runId?: string;
  unit?: string;
  slice?: string;
  range?: string;
  completeRange?: string;
  resetRange?: string;
}

async function recordInRun(
  options: VerifyRunRecordOptions,
  runId: string,
): Promise<VerifyRunRecordResult | VerifyRunRangeActionResult> {
  const modeCount = [options.unit, options.completeRange, options.resetRange].filter(
    (v) => v !== undefined,
  ).length;
  if (modeCount === 0) {
    throw new Error(
      'verify-run-record requires exactly one of: --unit <id> (with --slice), --complete-range <id>,\n' +
        'or --reset-range <id>.',
    );
  }
  if (modeCount > 1) {
    throw new Error(
      'verify-run-record accepts only one of --unit, --complete-range, --reset-range per call.',
    );
  }

  if (options.completeRange) {
    return recordRangeMarker('range-complete', {
      project: options.project,
      runId,
      rangeId: options.completeRange,
      json: options.json,
    });
  }
  if (options.resetRange) {
    return recordRangeMarker('range-reset', {
      project: options.project,
      runId,
      rangeId: options.resetRange,
      json: options.json,
    });
  }

  const { unit, slice } = options;
  if (!unit) throw new Error('verify-run-record requires --unit <unit-id>.');
  if (!slice) throw new Error('verify-run-record requires --slice <path>.');

  const projectDir = projectDirOption(options.project);
  const stagingDir = stagingSlicesDir(projectDir, runId);
  const ledgerFile = ledgerFilePath(projectDir, runId);
  const relLedgerPath = posixRelative(projectDir, ledgerFile);

  const ledgerText = await readLedgerOrThrow(ledgerFile, runId, projectDir);

  let range: ManifestRange | undefined;
  if (options.range) {
    assertValidRangeId(options.range);
    range = manifestRangeFor(parseManifest(ledgerText), options.range, runId);
  }

  const { lines } = parseLedgerBody(ledgerText, relLedgerPath);
  const { recorded } = resolveLedgerState(lines);
  const existing = recorded.find((r) => r.unitId === unit);
  if (existing) {
    const result: VerifyRunRecordResult = {
      runId,
      unitId: unit,
      slicePath: existing.slicePath,
      sha256: existing.sha256,
      alreadyRecorded: true,
      ...(existing.rangeId ? { rangeId: existing.rangeId } : {}),
    };
    if (options.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(styleText('gray', `= unit "${unit}" was already recorded for run ${runId} — no-op`));
    }
    return result;
  }

  // --slice must resolve inside this run's staging dir, checked before any read so an outside path is never hashed.
  const sliceAbs = resolve(stagingDir, slice);
  const relToStaging = relative(stagingDir, sliceAbs);
  if (relToStaging === '' || relToStaging.startsWith('..') || isAbsolute(relToStaging)) {
    throw new Error(
      `--slice "${slice}" resolves outside run "${runId}"'s staging dir (${posixRelative(projectDir, stagingDir)}).\n` +
        `Pass a path relative to the staging dir that a subagent actually wrote to.`,
    );
  }

  const stat = await readIfExists(sliceAbs, (p) => fs.stat(p));
  if (stat === undefined) {
    throw new Error(
      `Slice not found: ${posixRelative(projectDir, sliceAbs)}.\n` +
        `verify-run-record only records a slice-unit AFTER its file is confirmed written — write\n` +
        `the slice first, then record it.`,
    );
  }
  if (!stat.isFile() || stat.size === 0) {
    throw new Error(
      `Slice at ${posixRelative(projectDir, sliceAbs)} is empty or not a regular file.\n` +
        `Refusing to record an empty/partial slice as complete — write ordering must hold: the\n` +
        `slice write is confirmed done before its record is appended.`,
    );
  }

  const bytes = await fs.readFile(sliceAbs);
  if (range) await assertSliceNamesRangeDocument(projectDir, bytes.toString('utf-8'), slice, range);
  const hash = sha256Hex(bytes);
  const record: LedgerRecord = {
    unitId: unit,
    slicePath: relToStaging,
    sha256: hash,
    recordedAt: new Date().toISOString(),
    ...(options.range ? { rangeId: options.range } : {}),
  };

  const newText = appendLedgerLine(ledgerText, relLedgerPath, JSON.stringify(record));
  await atomicWriteFile(ledgerFile, newText);

  const result: VerifyRunRecordResult = {
    runId,
    unitId: unit,
    slicePath: relToStaging,
    sha256: hash,
    alreadyRecorded: false,
    ...(options.range ? { rangeId: options.range } : {}),
  };
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(styleText('green', `✓ Recorded unit "${unit}"`));
    console.log(`  ${styleText('gray', 'slice:')} ${relToStaging}`);
    console.log(`  ${styleText('gray', 'sha256:')} ${hash}`);
  }
  return result;
}

export interface VerifyRunStatusResult {
  runId: string;
  stagingDir: string;
  recorded: string[];
  count: number;
  ranges: ManifestRange[];
  rangesRecorded: string[];
  rangesPending: string[];
}

export async function verifyRunStatusCommand(
  options: VerifyRunOptions & { runId?: string } = {},
): Promise<VerifyRunStatusResult> {
  const projectDir = projectDirOption(options.project);

  let runId = options.runId;
  if (runId) {
    assertValidRunId(runId);
  } else {
    runId = await latestRunId(projectDir);
    if (runId === undefined) {
      throw new Error(
        `No verify runs found under rulebook/.verify/ in ${projectDir}.\n` +
          `Run \`npx --no-install boardsmith-pipeline verify-run-init\` first.`,
      );
    }
  }

  const stagingDir = stagingSlicesDir(projectDir, runId);
  const ledgerFile = ledgerFilePath(projectDir, runId);
  const relLedgerPath = posixRelative(projectDir, ledgerFile);

  const ledgerText = await readLedgerOrThrow(ledgerFile, runId, projectDir);

  const manifestRanges = parseManifest(ledgerText);
  const { lines, malformedLines } = parseLedgerBody(ledgerText, relLedgerPath);
  const { recorded: activeRecords, completeRanges } = resolveLedgerState(lines);

  const { intact, missing, warnings } = await checkRecordedSlices(stagingDir, activeRecords, completeRanges);
  for (const rec of missing) {
    warnings.push(
      `unit "${rec.unitId}"'s recorded slice ${rec.slicePath} was not found on disk — treating as NOT recorded`,
    );
  }
  const recorded = intact.map(({ record }) => record.unitId);

  if (malformedLines.length > 0) {
    warnings.push(
      `${malformedLines.length} ledger line(s) in ${relLedgerPath} could not be parsed as a ` +
        `complete record — treating as NOT recorded (a crash mid-write torns the final append)`,
    );
  }

  const rangesRecorded = manifestRanges.map((r) => r.rangeId).filter((r) => completeRanges.has(r));
  const rangesPending = manifestRanges.map((r) => r.rangeId).filter((r) => !completeRanges.has(r));

  const result: VerifyRunStatusResult = {
    runId,
    stagingDir: posixRelative(projectDir, stagingDir),
    recorded,
    count: recorded.length,
    ranges: manifestRanges,
    rangesRecorded,
    rangesPending,
  };

  for (const w of warnings) {
    console.error(styleText('yellow', `⚠ ${w}`));
  }

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  console.log(styleText('green', `✓ Verify run ${runId} — ${result.count} unit(s) recorded`));
  console.log(`  ${styleText('gray', 'staging:')} ${result.stagingDir}`);
  for (const unitId of result.recorded) {
    console.log(`  ${styleText('gray', '-')} ${unitId}`);
  }
  if (manifestRanges.length > 0) {
    console.log(`  ${styleText('gray', 'ranges recorded:')} ${rangesRecorded.join(', ') || '(none)'}`);
    console.log(`  ${styleText('gray', 'ranges pending:')} ${rangesPending.join(', ') || '(none)'}`);
  }
  return result;
}
