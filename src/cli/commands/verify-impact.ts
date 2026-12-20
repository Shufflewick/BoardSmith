import {
  DESIGN_DIR,
  RULINGS_MD,
  SKETCH_MD,
  chunkMdPath,
  designPath,
  relChunkMdPath,
} from '../lib/project-paths.js';
import { promises as fs } from 'node:fs';
import { readIfExists } from '../lib/read-if-exists.js';
import { join, resolve } from 'node:path';
import { posixRelative } from '../lib/posix-path.js';
import { styleText } from 'node:util';
import { findHeadingIndex, parseRulings } from './build-manifest.js';
import { allocatedNumber } from '../lib/ledger-entries.js';
import {
  VERIFIED_AGAINST_HEADING,
  VERIFIED_AGAINST_END,
  chunkProvenanceStatusCommand,
} from './chunk-provenance.js';
import { RULE_DELTA_KINDS, type RuleDelta, type ChunkVerdict, verifyClassifyStatusCommand } from './verify-classify.js';
import { driftCheckCommand, type ChunkDrift } from './drift-check.js';
import { withLedgerLock } from '../lib/ledger-lock.js';
import {
  appendLedgerLine,
  ledgerFilePath,
  readLedgerOrThrow,
  parseLedgerBody,
  resolveLedgerState,
  type ClassificationRecord,
  type AdjudicationRecord,
  type ImpactRecord,
} from './verify-run.js';
import { atomicWriteFile } from '../lib/atomic-write-file.js';
import { escapeRegExp } from '../../utils/regexp.js';
import { projectDirOption } from '../lib/user-path.js';
import { shellArg } from '../lib/replay-command.js';

export const RULES_STALENESS_HEADING = '## Rules Staleness';

export const RULES_STALENESS_BEGIN = '<!-- boardsmith:rules-staleness:begin -->';
export const RULES_STALENESS_END = '<!-- boardsmith:rules-staleness:end -->';

export const RULES_STALENESS_EMPTY = '_Not rules-stale._';

// Not RULES_STALENESS_EMPTY: a stale marker must not say it is not stale (#998).
const NO_ATTRIBUTED_SLICES = '_No slices attributed._';

export const RULES_STALENESS_VALUES = Object.freeze([
  'clear',
  'rules-stale — rulebook moved since this chunk was verified',
] as const);

export type RulesStalenessValue = (typeof RULES_STALENESS_VALUES)[number];

export const RULES_STALENESS_CLEAR = RULES_STALENESS_VALUES[0];
export const RULES_STALE_MARKER = RULES_STALENESS_VALUES[1];

// Marker: is written last, so a write cut short never leaves a marker that parses as valid.
export const RULES_STALENESS_LABELS = Object.freeze([
  'Run:',
  'Rule delta:',
  'Attributed slices:',
  'Prior reading:',
  'Changed reading:',
  'Adjudication:',
  'Marker:',
] as const);

const [
  LABEL_RUN,
  LABEL_RULE_DELTA,
  LABEL_ATTRIBUTED,
  LABEL_PRIOR,
  LABEL_CHANGED,
  LABEL_ADJUDICATION,
  LABEL_MARKER,
] = RULES_STALENESS_LABELS;

export const SKETCH_RULES_STALENESS_GRAMMAR = 'Rules Staleness (derived from chunks/<slug>/CHUNK.md):';

export interface RulesStalenessRecord {
  marker: RulesStalenessValue;
  runId: string;
  ruleDelta: RuleDelta;
  attributedSlices: string[];
  priorReading?: string;
  changedReading?: string;
  adjudication: string;
}

export function renderRulesStaleness(record: RulesStalenessRecord): string {
  const lines: string[] = [];
  lines.push(`${LABEL_RUN} ${record.runId}`);
  lines.push(`${LABEL_RULE_DELTA} ${record.ruleDelta}`);
  lines.push('');
  lines.push(LABEL_ATTRIBUTED);
  lines.push('');
  if (record.attributedSlices.length) {
    lines.push('| slice |');
    lines.push('|---|');
    for (const s of record.attributedSlices) lines.push(`| ${s} |`);
  } else {
    lines.push(NO_ATTRIBUTED_SLICES);
  }
  if (record.priorReading !== undefined) {
    lines.push('');
    lines.push(`${LABEL_PRIOR} ${record.priorReading}`);
  }
  if (record.changedReading !== undefined) {
    lines.push('');
    lines.push(`${LABEL_CHANGED} ${record.changedReading}`);
  }
  lines.push('');
  lines.push(`${LABEL_ADJUDICATION} ${record.adjudication}`);
  lines.push('');
  lines.push(`${LABEL_MARKER} ${record.marker}`);
  return `\n${lines.join('\n')}\n`;
}

export function renderRulesStalenessSection(record: RulesStalenessRecord): string {
  return `${RULES_STALENESS_HEADING}

<!-- MACHINE-OWNED. Do not write between the fences below, and do not move or delete them.

     \`npx --no-install boardsmith-pipeline verify-impact-apply\` computes this block, and \`npx --no-install boardsmith-pipeline verify-repair-close\`
     clears its Marker once the repair is done: which run flagged this chunk stale,
     the classified rule delta, the specific rulebook slices attributed to this chunk (Phase
     174's quoted-fragment/cited-page attribution ladder), the prior/changed readings verbatim,
     the adjudication outcome, and the Marker itself. Anything you write here is overwritten on
     the next run.

     This marker is ORTHOGONAL to the Status: line above — a
     \`verified\` chunk stays \`verified\`; a human really did playtest it. That its rules basis
     has since moved is a second, independent axis, tracked here and nowhere else. It is fenced
     for the same reason \`## Verified Against\` is (see that section's own comment): a
     hand-authored machine-owned block is indistinguishable from a correct one by reading it, so
     it is made structurally impossible instead. -->

${RULES_STALENESS_BEGIN}${renderRulesStaleness(record)}${RULES_STALENESS_END}
`;
}

export interface ParsedRulesStaleness {
  state: 'clear' | 'rules-stale' | 'unknown';
  record?: RulesStalenessRecord;
}

// Finds the heading by line, not indexOf, so a prose mention of it in the template's comment is not taken for the section.
export function parseRulesStaleness(chunkText: string): ParsedRulesStaleness {
  const headingIdx = findHeadingIndex(chunkText, RULES_STALENESS_HEADING);
  if (headingIdx === -1) return { state: 'unknown' };

  const beginIdx = chunkText.indexOf(RULES_STALENESS_BEGIN, headingIdx);
  const endIdx = chunkText.indexOf(RULES_STALENESS_END, headingIdx);
  if (beginIdx === -1 || endIdx === -1 || endIdx < beginIdx) return { state: 'unknown' };

  const body = chunkText.slice(beginIdx + RULES_STALENESS_BEGIN.length, endIdx).trim();
  if (body === RULES_STALENESS_EMPTY) return { state: 'unknown' };

  const readLabel = (label: string): string | undefined => {
    const match = new RegExp(`^${escapeRegExp(label)}\\s*(.*)$`, 'm').exec(body);
    return match ? match[1].trim() : undefined;
  };

  const runId = readLabel(LABEL_RUN);
  const ruleDeltaRaw = readLabel(LABEL_RULE_DELTA);
  const adjudication = readLabel(LABEL_ADJUDICATION);
  const markerRaw = readLabel(LABEL_MARKER);
  const priorReading = readLabel(LABEL_PRIOR);
  const changedReading = readLabel(LABEL_CHANGED);

  if (
    !runId ||
    !ruleDeltaRaw ||
    !(RULE_DELTA_KINDS as readonly string[]).includes(ruleDeltaRaw) ||
    !adjudication ||
    !markerRaw ||
    !(RULES_STALENESS_VALUES as readonly string[]).includes(markerRaw) ||
    !body.includes(LABEL_ATTRIBUTED)
  ) {
    return { state: 'unknown' };
  }

  const followingAlternation = [LABEL_PRIOR, LABEL_CHANGED, LABEL_ADJUDICATION]
    .map(escapeRegExp)
    .join('|');
  const attributedMatch = new RegExp(
    `${escapeRegExp(LABEL_ATTRIBUTED)}\\s*\\n\\n([\\s\\S]*?)(?:\\n\\n(?:${followingAlternation})|$)`,
  ).exec(body);
  const attributedSlices: string[] = [];
  if (attributedMatch) {
    for (const row of attributedMatch[1].matchAll(/^\|\s*([^\s|]+)\s*\|/gm)) {
      const value = row[1];
      if (value === 'slice' || /^-+$/.test(value)) continue;
      attributedSlices.push(value);
    }
  }

  const record: RulesStalenessRecord = {
    marker: markerRaw as RulesStalenessValue,
    runId,
    ruleDelta: ruleDeltaRaw as RuleDelta,
    attributedSlices,
    priorReading,
    changedReading,
    adjudication,
  };

  return { state: markerRaw === RULES_STALENESS_CLEAR ? 'clear' : 'rules-stale', record };
}

function findSketchEntryRange(
  sketchText: string,
  slug: string,
): { start: number; end: number } | undefined {
  const headingIdx = findHeadingIndex(sketchText, `### ${slug}`);
  if (headingIdx === -1) return undefined;

  const headingLineEnd = sketchText.indexOf('\n', headingIdx);
  const bodyStart = headingLineEnd === -1 ? sketchText.length : headingLineEnd + 1;
  const rest = sketchText.slice(bodyStart);
  const nextMatch = /^### /m.exec(rest);
  const end = nextMatch ? bodyStart + nextMatch.index : sketchText.length;
  return { start: headingIdx, end };
}

export async function writeRulesStalenessMarker(
  projectDir: string,
  input: Omit<RulesStalenessRecord, 'marker'> & { slug: string },
): Promise<{ chunkWritten: boolean; sketchWritten: boolean; sketchRepaired: boolean }> {
  const { slug, ...rest } = input;
  return writeRulesStaleness(projectDir, slug, { ...rest, marker: RULES_STALE_MARKER });
}

// Keeps the run's record, so a cleared marker still says which run flagged the chunk and why.
export async function clearRulesStalenessMarker(projectDir: string, slug: string, record: RulesStalenessRecord): Promise<void> {
  await writeRulesStaleness(projectDir, slug, { ...record, marker: RULES_STALENESS_CLEAR });
}

async function writeRulesStaleness(
  projectDir: string,
  slug: string,
  record: RulesStalenessRecord,
): Promise<{ chunkWritten: boolean; sketchWritten: boolean; sketchRepaired: boolean }> {
  const dir = resolve(projectDir);
  const chunkPath = chunkMdPath(dir, slug);
  const relChunkPath = relChunkMdPath(slug);

  const chunkText = await fs.readFile(chunkPath, 'utf-8');
  const headingIdx = findHeadingIndex(chunkText, RULES_STALENESS_HEADING);
  const newBody = renderRulesStaleness(record);

  let updatedChunk: string;
  let chunkChanged: boolean;

  if (headingIdx === -1) {
    const vaHeadingIdx = findHeadingIndex(chunkText, VERIFIED_AGAINST_HEADING);
    const vaEndIdx =
      vaHeadingIdx === -1 ? -1 : chunkText.indexOf(VERIFIED_AGAINST_END, vaHeadingIdx);
    const insertAt = vaEndIdx === -1 ? chunkText.length : vaEndIdx + VERIFIED_AGAINST_END.length;
    const before = chunkText.slice(0, insertAt);
    const after = chunkText.slice(insertAt);
    const separator = before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
    updatedChunk = before + separator + renderRulesStalenessSection(record) + after;
    chunkChanged = true;
  } else {
    const beginIdx = chunkText.indexOf(RULES_STALENESS_BEGIN, headingIdx);
    const endIdx = chunkText.indexOf(RULES_STALENESS_END, headingIdx);
    if (beginIdx === -1 || endIdx === -1 || endIdx < beginIdx) {
      throw new Error(
        `${relChunkPath}'s "${RULES_STALENESS_HEADING}" section is missing its machine-owned fences.\n` +
          `Expected ${RULES_STALENESS_BEGIN} ... ${RULES_STALENESS_END}.\n` +
          `This section is written by \`npx --no-install boardsmith-pipeline verify-impact-apply\`, never by hand. Restore it\n` +
          `by deleting the entire "${RULES_STALENESS_HEADING}" section from ${relChunkPath},\n` +
          `then re-run \`npx --no-install boardsmith-pipeline verify-impact-apply --project ${shellArg(dir)} --run-id ${shellArg(record.runId)}\`.`,
      );
    }
    const previousBody = chunkText.slice(beginIdx + RULES_STALENESS_BEGIN.length, endIdx);
    chunkChanged = previousBody !== newBody;
    updatedChunk =
      chunkText.slice(0, beginIdx + RULES_STALENESS_BEGIN.length) + newBody + chunkText.slice(endIdx);
  }

  if (chunkChanged) {
    await atomicWriteFile(chunkPath, updatedChunk);
  }

  // CHUNK.md lands before SKETCH.md is even read; SKETCH.md's pointer is derived and never written first or alone.
  const sketchPath = designPath(dir, SKETCH_MD);
  const sketchText = await fs.readFile(sketchPath, 'utf-8');

  const entryRange = findSketchEntryRange(sketchText, slug);
  if (!entryRange) {
    console.warn(
      `${slug} has no detailed SKETCH.md entry (sketch-level tail entry) — rules-staleness ` +
        `pointer skipped; there is no chunks/${slug}/ directory to derive it from yet.`,
    );
    return { chunkWritten: chunkChanged, sketchWritten: false, sketchRepaired: false };
  }

  const entryText = sketchText.slice(entryRange.start, entryRange.end);
  const pointerLine = `- Rules Staleness (derived from chunks/${slug}/CHUNK.md): ${record.marker}`;
  const pointerRegex = new RegExp(
    `^- Rules Staleness \\(derived from chunks/${escapeRegExp(slug)}/CHUNK\\.md\\):.*$`,
    'm',
  );
  const existingMatch = pointerRegex.exec(entryText);

  let updatedSketch = sketchText;
  let sketchWritten = false;
  let sketchRepaired = false;

  if (existingMatch) {
    if (existingMatch[0] !== pointerLine) {
      sketchRepaired = true;
      sketchWritten = true;
      const matchStart = entryRange.start + existingMatch.index;
      const matchEnd = matchStart + existingMatch[0].length;
      updatedSketch = sketchText.slice(0, matchStart) + pointerLine + sketchText.slice(matchEnd);
    }
  } else {
    const statusRegex = new RegExp(
      `^- Status \\(derived from chunks/${escapeRegExp(slug)}/CHUNK\\.md\\):.*$`,
      'm',
    );
    const statusMatch = statusRegex.exec(entryText);
    if (!statusMatch) {
      throw new Error(
        `SKETCH.md's "### ${slug}" entry has no "- Status (derived from ...)" line to insert the\n` +
          `rules-staleness pointer after — this entry does not match SKETCH.template.md's shape.`,
      );
    }
    const statusLineEnd = entryRange.start + statusMatch.index + statusMatch[0].length;
    // Keeps the Status line's own newline; slicing past it fused the pointer into the next bullet when no blank line followed.
    updatedSketch =
      sketchText.slice(0, statusLineEnd) + '\n' + pointerLine + sketchText.slice(statusLineEnd);
    sketchWritten = true;
  }

  if (sketchWritten) {
    await atomicWriteFile(sketchPath, updatedSketch);
  }

  return { chunkWritten: chunkChanged, sketchWritten, sketchRepaired };
}

const NO_VERBATIM_READING = '(no verbatim reading recorded)';

export interface Contradiction {
  pairId: string;
  liveSlices: string[];
  stagedSlices: string[];
  provenance: string;
  quotedPass1: string;
  quotedPass2: string;
  evidence: string;
  affectedSlugs: string[];
  adjudication: 'pending' | 'resolved' | 'UNADJUDICATED';
  rulingNumber?: number;
}

export function collectContradictions(input: {
  classifications: ClassificationRecord[];
  adjudications: AdjudicationRecord[];
  chunkVerdicts: ChunkVerdict[];
}): Contradiction[] {
  const adjudicationByPairId = new Map(input.adjudications.map((a) => [a.pairId, a] as const));

  return input.classifications
    .filter((c) => c.ruleDelta === 'contradictory')
    .map((c): Contradiction => {
      const adjudicationRecord = adjudicationByPairId.get(c.pairId);
      const affectedSlugs = input.chunkVerdicts
        .filter((v) => v.pairIds.includes(c.pairId))
        .map((v) => v.slug);

      let adjudication: Contradiction['adjudication'] = 'pending';
      let rulingNumber: number | undefined;
      if (adjudicationRecord?.outcome === 'resolved') {
        adjudication = 'resolved';
        rulingNumber = adjudicationRecord.rulingNumber;
      } else if (adjudicationRecord?.outcome === 'UNADJUDICATED') {
        adjudication = 'UNADJUDICATED';
      }

      return {
        pairId: c.pairId,
        liveSlices: c.liveSlices,
        stagedSlices: c.stagedSlices,
        provenance: c.provenance,
        quotedPass1: c.quotedPass1 ?? NO_VERBATIM_READING,
        quotedPass2: c.quotedPass2 ?? NO_VERBATIM_READING,
        evidence: c.evidence,
        affectedSlugs,
        adjudication,
        ...(rulingNumber !== undefined ? { rulingNumber } : {}),
      };
    });
}

export function formatBothReadings(c: Contradiction): string {
  const lines: string[] = [];
  lines.push(`Pair ${c.pairId} (provenance: ${c.provenance})`);
  lines.push('');
  lines.push('Reading as built (pass 1):');
  lines.push(`  "${c.quotedPass1}"`);
  lines.push('');
  lines.push('Reading in the fresh transcription (pass 2):');
  lines.push(`  "${c.quotedPass2}"`);
  lines.push('');
  lines.push(`Affected chunks (${c.affectedSlugs.length}):`);
  if (c.affectedSlugs.length > 0) {
    for (const slug of c.affectedSlugs) lines.push(`  - ${slug}`);
  } else {
    lines.push('  (none recorded)');
  }
  return lines.join('\n');
}

// Quiet, so its report never lands ahead of a --json caller's output (#832).
function readClassifyStatus(projectDir: string, runId: string | undefined) {
  return verifyClassifyStatusCommand({ project: projectDir, runId, json: false, quiet: true });
}

async function readRunLedger(projectDir: string, runId: string) {
  const ledgerFile = ledgerFilePath(projectDir, runId);
  const relLedgerPath = posixRelative(projectDir, ledgerFile);
  const ledgerText = await readLedgerOrThrow(ledgerFile, runId, projectDir);
  const { lines } = parseLedgerBody(ledgerText, relLedgerPath);
  const { adjudications } = resolveLedgerState(lines);
  return { ledgerFile, relLedgerPath, ledgerText, adjudications };
}

async function readRunContradictions(projectDir: string, requestedRunId: string | undefined) {
  const classifyStatus = await readClassifyStatus(projectDir, requestedRunId);
  const runId = classifyStatus.runId;
  const { ledgerFile, relLedgerPath, adjudications } = await readRunLedger(projectDir, runId);

  const contradictions = collectContradictions({
    classifications: classifyStatus.classified,
    adjudications,
    chunkVerdicts: classifyStatus.chunkVerdicts,
  });
  return { classifyStatus, runId, ledgerFile, relLedgerPath, adjudications, contradictions };
}

async function readChunkState(projectDir: string) {
  const [driftResult, provenanceResult] = await Promise.all([
    driftCheckCommand({ project: projectDir, json: false, quiet: true }),
    chunkProvenanceStatusCommand({ project: projectDir, json: false, quiet: true }),
  ]);
  return {
    driftBySlug: new Map(driftResult.chunks.map((c) => [c.chunk, c] as const)),
    statusBySlug: new Map(provenanceResult.chunks.map((c) => [c.slug, c.status] as const)),
  };
}

export interface VerifyImpactGateResult {
  runId: string;
  contradictions: Contradiction[];
  pending: string[];
  summary: { contradictory: number; pending: number; resolved: number; unadjudicated: number };
  warnings: string[];
}

export async function verifyImpactGateCommand(
  options: { project?: string; runId?: string; json?: boolean } = {},
): Promise<VerifyImpactGateResult> {
  const projectDir = projectDirOption(options.project);

  const { classifyStatus, runId, contradictions } = await readRunContradictions(projectDir, options.runId);

  const pending = contradictions.filter((c) => c.adjudication !== 'resolved').map((c) => c.pairId);
  const summary = {
    contradictory: contradictions.length,
    pending: pending.length,
    resolved: contradictions.filter((c) => c.adjudication === 'resolved').length,
    unadjudicated: contradictions.filter((c) => c.adjudication === 'UNADJUDICATED').length,
  };

  const result: VerifyImpactGateResult = {
    runId,
    contradictions,
    pending,
    summary,
    warnings: classifyStatus.warnings,
  };

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  if (contradictions.length === 0) {
    console.log(styleText('green', `✓ No contradictory findings pending adjudication — run ${runId}`));
    return result;
  }

  console.log(
    styleText('yellow',
      `⚠ ${pending.length} of ${contradictions.length} contradictory finding(s) pending adjudication — run ${runId}`,
    ),
  );
  for (const c of contradictions) {
    console.log('');
    console.log(formatBothReadings(c));
  }
  return result;
}

const RULING_LABELS = Object.freeze([
  '- Decision:',
  '- Citation interpreted or overridden:',
  '- Rationale:',
] as const);

export function nextRulingNumber(rulingsText: string): number {
  const parsed = parseRulings(rulingsText);
  if (parsed.length === 0) return 1;
  return Math.max(...parsed.map((r) => allocatedNumber('Ruling', r.id))) + 1;
}

export function renderRuling(input: {
  number: number;
  decision: string;
  citation: string;
  rationale: string;
}): string {
  return (
    `### Ruling ${input.number}\n` +
    `${RULING_LABELS[0]} ${input.decision}\n` +
    `${RULING_LABELS[1]} ${input.citation}\n` +
    `${RULING_LABELS[2]} ${input.rationale}\n`
  );
}

export async function appendRuling(
  projectDir: string,
  entry: { decision: string; citation: string; rationale: string },
): Promise<{ number: number; path: string }> {
  const dir = resolve(projectDir);
  const rulingsPath = designPath(dir, RULINGS_MD);
  const relRulingsPath = `${DESIGN_DIR}/${RULINGS_MD}`;

  async function readRulings(): Promise<string> {
    const text = await readIfExists(rulingsPath, (p) => fs.readFile(p, 'utf-8'));
    if (text === undefined) {
      throw new Error(
        `No ${relRulingsPath} found in ${dir}.\n` +
          `A bs-built project always has one, scaffolded at \`boardsmith init\` time — this command\n` +
          `never creates it. Confirm --project points at the right game directory, or restore\n` +
          `${relRulingsPath} before recording an adjudication resolution.`,
      );
    }
    return text;
  }

  // The lock file sits beside RULINGS.md, so a missing one is refused before the lock is taken.
  await readRulings();
  // Two adjudications in different runs share RULINGS.md, so the number and the append are taken under one lock.
  return withLedgerLock(rulingsPath, async () => {
    const rulingsText = await readRulings();
    const number = nextRulingNumber(rulingsText);
    const block = renderRuling({ number, ...entry });
    // A retry after a crash between this write and the caller's ledger write finds its ruling already here.
    const body = block.slice(block.indexOf('\n') + 1).trim();
    const written = parseRulings(rulingsText).find((r) => r.body.trim() === body && r.supersededBy === undefined);
    if (written) return { number: allocatedNumber('Ruling', written.id), path: relRulingsPath };
    const separator = rulingsText.endsWith('\n\n') ? '' : rulingsText.endsWith('\n') ? '\n' : '\n\n';
    const newText = rulingsText + separator + block;

    await atomicWriteFile(rulingsPath, newText);

    return { number, path: relRulingsPath };
  });
}

export interface VerifyImpactAdjudicateResult {
  pairId: string;
  outcome: 'resolved' | 'UNADJUDICATED';
  rulingNumber?: number;
}

export async function verifyImpactAdjudicateCommand(options: {
  project?: string;
  runId?: string;
  pairId: string;
  outcome: 'resolved' | 'UNADJUDICATED';
  decision?: string;
  citation?: string;
  rationale?: string;
  json?: boolean;
}): Promise<VerifyImpactAdjudicateResult> {
  const projectDir = projectDirOption(options.project);
  const { pairId, outcome } = options;

  if (outcome !== 'resolved' && outcome !== 'UNADJUDICATED') {
    throw new Error(
      `--outcome must be exactly "resolved" or "UNADJUDICATED" — got "${outcome}".\n` +
        `There is no other representable adjudication outcome. A deferred or aborted\n` +
        `adjudication must be recorded explicitly as "UNADJUDICATED", never left unset.`,
    );
  }

  if (outcome === 'resolved') {
    const missing = (['decision', 'citation', 'rationale'] as const).filter(
      (field) => !options[field] || !options[field]!.trim(),
    );
    if (missing.length > 0) {
      throw new Error(
        `--outcome resolved requires non-empty --${missing.join(', --')}.\n` +
          `A resolution is the human's own words recorded in RULINGS.md — never inferred, never\n` +
          `supplied by the tool. Provide the missing field(s), or record --outcome UNADJUDICATED\n` +
          `to defer this adjudication to a later run.`,
      );
    }
  }

  // Resolved before the lock, so a missing run is refused with its own message, not ENOENT on the lock file.
  const { runId } = await readClassifyStatus(projectDir, options.runId);

  // The classification and idempotence checks read the ledger too, so the lock spans them, the ruling and the append.
  const rulingNumber = await withLedgerLock(ledgerFilePath(projectDir, runId), async () => {
    const classifyStatus = await readClassifyStatus(projectDir, runId);
    if (classifyStatus.outOfDatePairs.includes(pairId)) {
      throw new Error(
        `Pair "${pairId}"'s classification in run ${runId} is out of date: its staged slices changed after ` +
          `it was classified.\nClassify it again with \`npx --no-install boardsmith-pipeline verify-classify-record --project ${shellArg(projectDir)} --run-id ${shellArg(runId)} ` +
          `--pair-id ${shellArg(pairId)}\`, then adjudicate it.`,
      );
    }
    const classification = classifyStatus.classified.find((c) => c.pairId === pairId);
    if (!classification || classification.ruleDelta !== 'contradictory') {
      throw new Error(
        `Pair "${pairId}" has no recorded "contradictory" classification in run ${runId}.\n` +
          `Run \`npx --no-install boardsmith-pipeline verify-impact-gate --project ${shellArg(projectDir)} --run-id ${shellArg(runId)}\` to list pending contradictions.`,
      );
    }

    const quotedPass1 = classification.quotedPass1 ?? NO_VERBATIM_READING;
    const quotedPass2 = classification.quotedPass2 ?? NO_VERBATIM_READING;

    const { ledgerFile, relLedgerPath, ledgerText, adjudications } = await readRunLedger(projectDir, runId);
    const existing = adjudications.find((a) => a.pairId === pairId);

    let assigned: number | undefined;

    if (outcome === 'resolved') {
      if (existing?.outcome === 'resolved' && existing.rulingNumber !== undefined) {
        assigned = existing.rulingNumber;
      } else {
        const appended = await appendRuling(projectDir, {
          decision: options.decision!.trim(),
          citation:
            `${options.citation!.trim()} — Reading as built (pass 1): "${quotedPass1}" | ` +
            `Reading in the fresh transcription (pass 2): "${quotedPass2}"`,
          rationale: options.rationale!.trim(),
        });
        assigned = appended.number;
      }
    }

    const record: AdjudicationRecord = {
      kind: 'adjudication',
      pairId,
      outcome,
      ...(assigned !== undefined ? { rulingNumber: assigned } : {}),
      quotedPass1,
      quotedPass2,
      recordedAt: new Date().toISOString(),
    };

    // Ledger record after RULINGS.md, so a crash leaves the ruling durable and the pair pending, never resolved with no ruling.
    const newLedgerText = appendLedgerLine(ledgerText, relLedgerPath, JSON.stringify(record));
    await atomicWriteFile(ledgerFile, newLedgerText);
    return assigned;
  });

  const result: VerifyImpactAdjudicateResult = {
    pairId,
    outcome,
    ...(rulingNumber !== undefined ? { rulingNumber } : {}),
  };

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  if (outcome === 'resolved') {
    console.log(
      styleText('green', `✓ Recorded Ruling ${rulingNumber} for pair ${pairId} (run ${runId})`),
    );
  } else {
    console.log(
      styleText('yellow', `⚠ Pair ${pairId} deferred as UNADJUDICATED — remains pending (run ${runId})`),
    );
  }
  return result;
}

export const REPAIR_GATE_DISPOSITIONS = Object.freeze([
  'reopen-playtest',
  'close-without-replaytest',
  'unknown-drift',
  'not-applicable',
] as const);

export type RepairGateDisposition = (typeof REPAIR_GATE_DISPOSITIONS)[number];

export interface RepairGate {
  disposition: RepairGateDisposition;
  nextStatus?: string;
  clearMarker: boolean;
  reason: string;
}

// Unknown drift is checked first so a blind input never yields a confident disposition.
export function computeRepairGate(input: {
  status: string;
  stale: boolean;
  driftState: 'clean' | 'drifted' | 'unknown';
}): RepairGate {
  const { status, stale, driftState } = input;

  if (driftState === 'unknown') {
    return {
      disposition: 'unknown-drift',
      clearMarker: false,
      reason:
        'drift-check could not determine whether this chunk\'s code moved (state: unknown) — ' +
        'the playtest-gate decision is deferred until code movement can be resolved. Never ' +
        'collapsed into "clean" or "drifted".',
    };
  }

  if (!stale) {
    return {
      disposition: 'not-applicable',
      clearMarker: false,
      reason: 'This chunk was not flagged rules-stale — there is nothing to repair-gate.',
    };
  }

  if (!status.startsWith('verified')) {
    return {
      disposition: 'not-applicable',
      clearMarker: false,
      reason: `Status "${status}" has no playtest gate to re-open or close — this chunk was never verified.`,
    };
  }

  if (driftState === 'drifted') {
    return {
      disposition: 'reopen-playtest',
      nextStatus: 'built',
      clearMarker: true,
      reason:
        `This chunk's code changed since it was last verified (drift-check: drifted) — the ` +
        `playtest gate re-opens; status moves to "built" (the code exists and passes automated ` +
        `test, but no human has confirmed the new behavior). A prior "${status}" waiver, if any, ` +
        `is not auto-renewed — the human may waive again, explicitly, as a fresh decision.`,
    };
  }

  return {
    disposition: 'close-without-replaytest',
    nextStatus: status,
    clearMarker: true,
    reason:
      `This chunk's code did not change (drift-check: clean) — closes without re-playtesting; ` +
      `status "${status}" is preserved verbatim (a waiver, if any, is not upgraded).`,
  };
}

export interface ImpactMapEntry {
  slug: string;
  ruleDelta: string;
  stale: boolean;
  status: string;
  driftState: 'clean' | 'drifted' | 'unknown';
  changedFiles: string[];
  missingFiles: string[];
  pairIds: string[];
  attributions: ChunkVerdict['attributions'];
  gate: RepairGate;
  markerState: 'clear' | 'rules-stale' | 'unknown';
}

export interface VerifyImpactStatusResult {
  runId: string;
  entries: ImpactMapEntry[];
  staleFraction: { stale: number; total: number };
  staleSlugs: string[];
  dispositionCounts: Record<RepairGateDisposition, number>;
  contradictionsPending: string[];
  warnings: string[];
}

function buildImpactMapEntry(
  verdict: ChunkVerdict,
  drift: ChunkDrift | undefined,
  status: string,
  markerState: 'clear' | 'rules-stale' | 'unknown',
): ImpactMapEntry {
  const driftState = drift?.state ?? 'unknown';
  const gate = computeRepairGate({ status, stale: verdict.stale, driftState });
  return {
    slug: verdict.slug,
    ruleDelta: verdict.ruleDelta,
    stale: verdict.stale,
    status,
    driftState,
    changedFiles: drift?.changedFiles ?? [],
    missingFiles: drift?.missingFiles ?? [],
    pairIds: verdict.pairIds,
    attributions: verdict.attributions,
    gate,
    markerState,
  };
}

function emptyDispositionCounts(): Record<RepairGateDisposition, number> {
  const counts = {} as Record<RepairGateDisposition, number>;
  for (const d of REPAIR_GATE_DISPOSITIONS) counts[d] = 0;
  return counts;
}

function printImpactHumanReport(result: VerifyImpactStatusResult): void {
  const { staleFraction, staleSlugs, dispositionCounts, contradictionsPending, entries } = result;

  console.log(styleText('green', `✓ Verify-impact status — run ${result.runId}`));
  console.log(`  ${styleText('gray', 'rules-stale:')} ${staleFraction.stale} of ${staleFraction.total} chunks rules-stale`);
  if (staleSlugs.length > 0) {
    console.log(`  ${styleText('yellow', 'stale chunks:')} ${staleSlugs.join(', ')}`);
  }
  if (contradictionsPending.length > 0) {
    console.log(
      `  ${styleText('yellow', 'contradictions pending adjudication:')} ${contradictionsPending.join(', ')}`,
    );
  }

  for (const disposition of REPAIR_GATE_DISPOSITIONS) {
    const inGroup = entries.filter((e) => e.gate.disposition === disposition);
    if (inGroup.length === 0) continue;
    console.log(`\n  ${disposition} (${dispositionCounts[disposition]}):`);
    for (const e of inGroup) {
      console.log(`    ${e.slug} — ${e.gate.reason}`);
    }
  }
}

export async function verifyImpactStatusCommand(
  options: { project?: string; runId?: string; json?: boolean; quiet?: boolean } = {},
): Promise<VerifyImpactStatusResult> {
  const projectDir = projectDirOption(options.project);

  const { classifyStatus, runId, contradictions } = await readRunContradictions(projectDir, options.runId);
  const { driftBySlug, statusBySlug } = await readChunkState(projectDir);

  const warnings = [...classifyStatus.warnings];
  const entries: ImpactMapEntry[] = [];

  for (const verdict of classifyStatus.chunkVerdicts) {
    const status = statusBySlug.get(verdict.slug);
    if (status === undefined) {
      warnings.push(
        `[impact-status] chunk "${verdict.slug}" has a classification verdict but no ` +
          `chunk-provenance-status entry (no chunks/${verdict.slug}/CHUNK.md Status: line found) ` +
          `— its marker state and gate could not be computed.`,
      );
      continue;
    }

    let markerState: 'clear' | 'rules-stale' | 'unknown' = 'unknown';
    try {
      const chunkText = await fs.readFile(
        chunkMdPath(projectDir, verdict.slug),
        'utf-8',
      );
      markerState = parseRulesStaleness(chunkText).state;
    } catch {
      // No CHUNK.md to read — markerState stays 'unknown' (never collapsed into 'clear').
    }

    entries.push(buildImpactMapEntry(verdict, driftBySlug.get(verdict.slug), status, markerState));
  }

  const staleSlugs = entries.filter((e) => e.stale).map((e) => e.slug);
  const staleFraction = { stale: staleSlugs.length, total: entries.length };

  const dispositionCounts = emptyDispositionCounts();
  for (const e of entries) dispositionCounts[e.gate.disposition]++;

  const contradictionsPending = contradictions
    .filter((c) => c.adjudication !== 'resolved')
    .map((c) => c.pairId);

  const result: VerifyImpactStatusResult = {
    runId,
    entries,
    staleFraction,
    staleSlugs,
    dispositionCounts,
    contradictionsPending,
    warnings,
  };

  if (options.quiet) return result;

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  printImpactHumanReport(result);
  return result;
}

export interface VerifyImpactApplyResult {
  runId: string;
  blocked: boolean;
  pendingPairs: string[];
  marked: Array<{ slug: string; chunkWritten: boolean; sketchWritten: boolean }>;
  skippedTailEntries: string[];
  // Chunks whose repair this run already closed; marking them again would leave them stale with no way to close.
  alreadyClosed: string[];
  warnings: string[];
}

function refuseApply(
  projectDir: string,
  runId: string,
  pendingPairs: string[],
  warnings: string[],
  json: boolean | undefined,
  reason: string,
  remedy: { command: string; flag: string; note: string },
): VerifyImpactApplyResult {
  const result: VerifyImpactApplyResult = {
    runId,
    blocked: true,
    pendingPairs,
    marked: [],
    skippedTailEntries: [],
    alreadyClosed: [],
    warnings,
  };
  if (json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }
  console.log(
    styleText('yellow',
      `⚠ ${pendingPairs.length} ${reason}.\n` +
        pendingPairs
          .map(
            (p) =>
              `    npx --no-install boardsmith-pipeline ${remedy.command} --project ${shellArg(projectDir)} --run-id ${shellArg(runId)} ` +
              `--pair-id ${shellArg(p)} ${remedy.flag}\n`,
          )
          .join('') +
        remedy.note,
    ),
  );
  return result;
}

function adjudicationLabel(
  classification: ClassificationRecord | undefined,
  adjudicationByPairId: Map<string, AdjudicationRecord>,
): string {
  if (classification?.ruleDelta !== 'contradictory') return 'n/a';
  const recorded = adjudicationByPairId.get(classification.pairId);
  if (recorded?.outcome === 'resolved') return `resolved (Ruling ${recorded.rulingNumber})`;
  if (recorded?.outcome === 'UNADJUDICATED') return 'UNADJUDICATED';
  return 'n/a';
}

export async function verifyImpactApplyCommand(
  options: { project?: string; runId?: string; json?: boolean } = {},
): Promise<VerifyImpactApplyResult> {
  const projectDir = projectDirOption(options.project);

  const { classifyStatus, runId, ledgerFile, relLedgerPath, adjudications, contradictions } = await readRunContradictions(
    projectDir,
    options.runId,
  );
  const pendingContradictions = contradictions.filter((c) => c.adjudication === 'pending');

  if (classifyStatus.pendingPairs.length > 0) {
    return refuseApply(
      projectDir,
      runId,
      classifyStatus.pendingPairs,
      classifyStatus.warnings,
      options.json,
      'pair(s) not yet classified — writes nothing until every pair has a verdict. Classify ' +
        'each, then run verify-impact-apply again',
      {
        command: 'verify-classify-record',
        flag: '--label <cosmetic|sharper|contradictory>',
        note: 'A sharper or contradictory label also needs --quoted-pass1 <text> --quoted-pass2 <text>.',
      },
    );
  }

  if (pendingContradictions.length > 0) {
    return refuseApply(
      projectDir,
      runId,
      pendingContradictions.map((c) => c.pairId),
      classifyStatus.warnings,
      options.json,
      'contradictory finding(s) still pending adjudication — writes nothing until every one is ' +
        'resolved',
      {
        command: 'verify-impact-adjudicate',
        flag: '--outcome <resolved|UNADJUDICATED>',
        note: 'An outcome of resolved also needs --decision <text> --citation <text> --rationale <text>.',
      },
    );
  }

  const { driftBySlug, statusBySlug } = await readChunkState(projectDir);

  const adjudicationByPairId = new Map(adjudications.map((a) => [a.pairId, a] as const));
  const classificationByPairId = new Map(classifyStatus.classified.map((c) => [c.pairId, c] as const));

  const marked: VerifyImpactApplyResult['marked'] = [];
  const skippedTailEntries: string[] = [];
  const alreadyClosed: string[] = [];
  const warnings = [...classifyStatus.warnings];

  for (const verdict of classifyStatus.chunkVerdicts) {
    if (!verdict.stale) continue;

    const chunkText = await readIfExists(chunkMdPath(projectDir, verdict.slug), (p) => fs.readFile(p, 'utf-8'));
    if (chunkText === undefined) {
      skippedTailEntries.push(verdict.slug);
      continue;
    }
    const current = parseRulesStaleness(chunkText);
    if (current.state === 'clear' && current.record?.runId === runId) {
      alreadyClosed.push(verdict.slug);
      continue;
    }

    const governingClassification =
      classifyStatus.classified.find(
        (c) => verdict.pairIds.includes(c.pairId) && c.ruleDelta === verdict.ruleDelta,
      ) ?? verdict.pairIds.map((id) => classificationByPairId.get(id)).find((c) => c !== undefined);

    const adjudication = adjudicationLabel(governingClassification, adjudicationByPairId);

    const attributedSlices = verdict.attributions
      .filter((a) => a.attributed)
      .map((a) => a.liveSlice);

    const writeResult = await writeRulesStalenessMarker(projectDir, {
      slug: verdict.slug,
      runId,
      ruleDelta: verdict.ruleDelta,
      attributedSlices,
      priorReading: governingClassification?.quotedPass1,
      changedReading: governingClassification?.quotedPass2,
      adjudication,
    });

    const chunkStatus = statusBySlug.get(verdict.slug) ?? 'unknown';
    const driftState = driftBySlug.get(verdict.slug)?.state ?? 'unknown';

    const impactRecord: ImpactRecord = {
      kind: 'impact',
      slug: verdict.slug,
      ruleDelta: verdict.ruleDelta,
      stale: verdict.stale,
      attributions: verdict.attributions,
      chunkStatus,
      driftState,
      markerWritten: writeResult.chunkWritten || writeResult.sketchWritten,
      recordedAt: new Date().toISOString(),
    };

    await withLedgerLock(ledgerFile, async () => {
      const currentLedgerText = await fs.readFile(ledgerFile, 'utf-8');
      await atomicWriteFile(ledgerFile, appendLedgerLine(currentLedgerText, relLedgerPath, JSON.stringify(impactRecord)));
    });

    marked.push({
      slug: verdict.slug,
      chunkWritten: writeResult.chunkWritten,
      sketchWritten: writeResult.sketchWritten,
    });
  }

  const result: VerifyImpactApplyResult = {
    runId,
    blocked: false,
    pendingPairs: [],
    marked,
    skippedTailEntries,
    alreadyClosed,
    warnings,
  };

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  console.log(styleText('green', `✓ Marked ${marked.length} chunk(s) rules-stale — run ${runId}`));
  if (skippedTailEntries.length > 0) {
    console.log(`  ${styleText('yellow', 'skipped (sketch-level tail entries):')} ${skippedTailEntries.join(', ')}`);
  }
  if (alreadyClosed.length > 0) {
    console.log(`  ${styleText('gray', 'skipped (repair already closed in this run):')} ${alreadyClosed.join(', ')}`);
  }
  return result;
}
