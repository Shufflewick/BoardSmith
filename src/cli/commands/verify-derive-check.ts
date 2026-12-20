import {
  DESIGN_DIR,
  designDir,
  designRulebookDir,
} from '../lib/project-paths.js';
import type { Role } from '../lib/agent-roles.js';
import { promises as fs } from 'node:fs';
import { readIfExists } from '../lib/read-if-exists.js';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { posixRelative } from '../lib/posix-path.js';
import { styleText } from 'node:util';
import { withLedgerLock } from '../lib/ledger-lock.js';
import {
  fieldWithFenceMarker,
  readFencedJsonLedger,
  writeFencedJsonLedger,
  type FencedJsonLedgerFile,
} from '../lib/fenced-json-ledger.js';
import { readLiveSlices } from './rulebook-sources.js';
import { DERIVED_LINE_RE, annotationLineStartRe } from './derived-line-pattern.js';
import {
  createEnumeratedFact,
  validateGrounding,
  composeArithmeticClaim,
  composeArithmeticChain,
  classifyDerivedLines,
  buildEnumeratorPayload,
  QuoteVerifiedProvenance,
  type DerivedLineClassification,
  type NumericValue,
  type EnumeratedFact,
  type ArithmeticOp,
  type ArithmeticChainStep,
  type ReconcilerBothClaim,
  type ReconcilerDerivedLineClaim,
  type GroundedBothFact,
  type GroundingResult,
  type GroundingRejection,
  type ComposedFact,
  type ComposeOutcome,
  type ComposeChainOutcome,
  type DerivedLineClassificationResult,
  type MissedFact,
} from './verify-enumerate.js';
import { projectDirOption } from '../lib/user-path.js';

// Enumerator B is the second-opinion role, which validate refuses to map to judgement's agent type, because their independence is load-bearing.
export const DERIVE_CHECK_ROLES = Object.freeze({
  enumeratorA: 'judgement',
  enumeratorB: 'second-opinion',
  reconciler: 'judgement',
} as const satisfies Record<string, Role>);

const LINE_DECORATION_RE = /^(?:[>\-*+]\s*|\d+\.\s+)*/;

export function annotationBody(line: string): string {
  return line.trim().replace(LINE_DECORATION_RE, '');
}

export const VISUAL_LINE_RE = annotationLineStartRe('Visual');
const NAMED_BUT_UNDEFINED_LINE_RE = annotationLineStartRe('Named-but-undefined');

export const EXAMPLE_LINE_RE = annotationLineStartRe('Example');

function isQuoteLine(line: string): boolean {
  if (line.length === 0 || line.startsWith('#')) return false;
  const body = annotationBody(line);
  return (
    !DERIVED_LINE_RE.test(body) &&
    !VISUAL_LINE_RE.test(body) &&
    !NAMED_BUT_UNDEFINED_LINE_RE.test(body) &&
    !EXAMPLE_LINE_RE.test(body)
  );
}

// Deliberately the inverse of ruleBearingLines, and a deny-list on purpose; do not invert it to an allow-list.
export function quoteLinesOnly(sliceText: string): string[] {
  return sliceText
    .split('\n')
    .map((line) => line.trim())
    .filter(isQuoteLine);
}

export interface DerivedLineEntry {
  slicePath: string;
  lineNumber: number;
  text: string;
}

// A Derived (p.N) with no digit is the annotation legend's placeholder, not a citation, and must never become a candidate.
const DERIVED_CITATION_LEGEND_PLACEHOLDER_RE = /^Derived \(p\.[^0-9)]*\)/i;

export function enumerateDerivedLines(slices: { path: string; text: string }[]): DerivedLineEntry[] {
  const candidates: DerivedLineEntry[] = [];

  for (const slice of slices) {
    const rawLines = slice.text.split('\n');
    rawLines.forEach((rawLine, index) => {
      const line = rawLine.trim();
      const body = annotationBody(line);
      if (!DERIVED_LINE_RE.test(body)) return;
      if (DERIVED_CITATION_LEGEND_PLACEHOLDER_RE.test(body)) return;
      candidates.push({ slicePath: slice.path, lineNumber: index + 1, text: line });
    });
  }

  return candidates;
}

export const DERIVE_CHECK_VERDICTS = Object.freeze([
  'corroborated',
  'corroborated-by-composition',
  'uncorroborated',
  'contradicted',
  'quote-unverified',
  'absence-corroborated',
  'absence-contradicted',
  'absence-unverifiable',
] as const satisfies readonly DerivedLineClassification[]);

export type DeriveCheckVerdict = (typeof DERIVE_CHECK_VERDICTS)[number];

type _MissingFromDeriveCheckVerdicts = Exclude<
  DerivedLineClassification,
  (typeof DERIVE_CHECK_VERDICTS)[number]
>;
const _deriveCheckVerdictsExhaustive: _MissingFromDeriveCheckVerdicts extends never
  ? true
  : never = true;

function isDeriveCheckVerdict(value: string): value is DeriveCheckVerdict {
  return (DERIVE_CHECK_VERDICTS as readonly string[]).includes(value);
}

export const DERIVE_CHECK_LEDGER_BEGIN = '<!-- boardsmith:derive-check-verdicts:begin -->';
export const DERIVE_CHECK_LEDGER_END = '<!-- boardsmith:derive-check-verdicts:end -->';

export interface DeriveCheckGroundedQuote {
  statement: string;
  quotedFromA: string;
  quotedFromB: string;
}

export interface DeriveCheckRecord {
  slicePath: string;
  lineNumber: number;
  derivedLineText: string;
  verdict: DeriveCheckVerdict;
  reason: string;
  citedFactIds: string[];
  groundedQuotes: DeriveCheckGroundedQuote[];
  recordedAt: string;
}

export function createDeriveCheckRecord(input: {
  slicePath: string;
  lineNumber: number;
  derivedLineText: string;
  verdict: string;
  reason: string;
  citedFactIds?: string[];
  groundedQuotes?: DeriveCheckGroundedQuote[];
  recordedAt?: string;
}): DeriveCheckRecord {
  const location = `${input.slicePath}:${input.lineNumber}`;

  if (!isDeriveCheckVerdict(input.verdict)) {
    throw new Error(
      `Invalid verdict "${input.verdict}" for ${location}.\n` +
        `Expected one of: ${DERIVE_CHECK_VERDICTS.join(', ')}.`,
    );
  }
  if (input.reason.trim().length === 0) {
    throw new Error(
      `${location}'s verdict has no recorded reason.\n` +
        `The reason is the artifact this check exists to produce — a verdict label with no ` +
        `reason is not a valid record.`,
    );
  }

  const citedFactIds = input.citedFactIds ?? [];
  const groundedQuotes = input.groundedQuotes ?? [];

  // JSON.stringify does not escape the fence markers, so a field holding one would corrupt the ledger; the read path re-checks here too.
  const fenceCheckFields: [string, string][] = [
    ['reason', input.reason],
    ['derivedLineText', input.derivedLineText],
    ...groundedQuotes.flatMap(
      (q, i): [string, string][] => [
        [`groundedQuotes[${i}].statement`, q.statement],
        [`groundedQuotes[${i}].quotedFromA`, q.quotedFromA],
        [`groundedQuotes[${i}].quotedFromB`, q.quotedFromB],
      ],
    ),
  ];
  const fenced = fieldWithFenceMarker(fenceCheckFields, [DERIVE_CHECK_LEDGER_BEGIN, DERIVE_CHECK_LEDGER_END]);
  if (fenced) {
    throw new Error(
      `${location}'s ${fenced.field} contains a ledger fence marker.\n` +
        `Re-dispatch the subagent; a verdict field may never carry the ledger's own delimiters.`,
    );
  }

  if (
    (input.verdict === 'corroborated' ||
      input.verdict === 'corroborated-by-composition' ||
      input.verdict === 'contradicted') &&
    citedFactIds.length === 0
  ) {
    throw new Error(
      `${location}'s "${input.verdict}" verdict has no citedFactIds.\n` +
        `A corroborated/corroborated-by-composition/contradicted verdict must cite at least one ` +
        `fact id — a classification citing nothing is not a valid record.`,
    );
  }

  return {
    slicePath: input.slicePath,
    lineNumber: input.lineNumber,
    derivedLineText: input.derivedLineText,
    verdict: input.verdict,
    reason: input.reason,
    citedFactIds,
    groundedQuotes,
    recordedAt: input.recordedAt ?? new Date().toISOString(),
  };
}

export function deriveCheckLedgerPath(projectDir: string): string {
  return join(designRulebookDir(projectDir), '.derive-check', 'verdicts.md');
}

function deriveCheckLedgerFile(projectDir: string): FencedJsonLedgerFile {
  return {
    projectDir,
    path: deriveCheckLedgerPath(projectDir),
    begin: DERIVE_CHECK_LEDGER_BEGIN,
    end: DERIVE_CHECK_LEDGER_END,
    name: 'derive-check',
    remedy: 'Delete the file to re-run CHECK-04 from scratch.',
    heading: '# Derive Check Verdicts (CHECK-04) — project-level, no run-id',
  };
}

function deriveCheckKey(r: Pick<DeriveCheckRecord, 'slicePath' | 'lineNumber'>): string {
  return `${r.slicePath}:${r.lineNumber}`;
}

// Replaces the whole ledger; a per-slice call here would erase every other slice's verdicts, so use recordDeriveCheckVerdicts.
export async function replaceDeriveCheckVerdicts(
  projectDir: string,
  records: DeriveCheckRecord[],
): Promise<{ ledgerPath: string }> {
  return writeFencedJsonLedger(deriveCheckLedgerFile(projectDir), records);
}

export async function recordDeriveCheckVerdicts(
  projectDir: string,
  records: DeriveCheckRecord[],
): Promise<{ ledgerPath: string }> {
  const ledgerPath = deriveCheckLedgerPath(projectDir);
  await fs.mkdir(dirname(ledgerPath), { recursive: true });
  return withLedgerLock(ledgerPath, async () => {
    const existing = await readDeriveCheckVerdicts(projectDir);
    const incomingKeys = new Set(records.map((r) => deriveCheckKey(r)));
    const merged = [...existing.filter((r) => !incomingKeys.has(deriveCheckKey(r))), ...records];
    return replaceDeriveCheckVerdicts(projectDir, merged);
  });
}

// Every parsed line goes back through createDeriveCheckRecord, so a hand-edited ledger record is validated rather than cast.
export async function readDeriveCheckVerdicts(projectDir: string): Promise<DeriveCheckRecord[]> {
  return readFencedJsonLedger(deriveCheckLedgerFile(projectDir), (r) =>
    createDeriveCheckRecord({
      slicePath: String(r.slicePath ?? ''),
      lineNumber: Number(r.lineNumber),
      derivedLineText: String(r.derivedLineText ?? ''),
      verdict: String(r.verdict ?? ''),
      reason: String(r.reason ?? ''),
      citedFactIds: Array.isArray(r.citedFactIds) ? (r.citedFactIds as string[]) : [],
      groundedQuotes: Array.isArray(r.groundedQuotes)
        ? (r.groundedQuotes as DeriveCheckGroundedQuote[])
        : [],
      recordedAt: r.recordedAt !== undefined ? String(r.recordedAt) : undefined,
    }),
  );
}

export interface VerifyDeriveCheckOptions {
  project?: string;
  json?: boolean;
}

export interface VerifyDeriveCheckSlice {
  slicePath: string;
  candidates: number;
  enumeratorPayload?: string;
  payloadError?: string;
  derivedLines: { lineNumber: number; text: string }[];
}

export interface VerifyDeriveCheckFinding {
  slicePath: string;
  lineNumber: number;
  derivedLineText: string;
  verdict: DeriveCheckVerdict | 'pending';
  reason: string;
  citedFactIds: string[];
  status: 'recorded' | 'pending';
}

export interface VerifyDeriveCheckResult {
  projectDir: string;
  roles: typeof DERIVE_CHECK_ROLES;
  slices: VerifyDeriveCheckSlice[];
  findings: VerifyDeriveCheckFinding[];
  verdictCounts: Record<DeriveCheckVerdict, number>;
  pendingCount: number;
  staleRecords: string[];
  orphanedRecords: string[];
  groundingRejections: GroundingRejection[];
  missedFactCount: number;
}

function emptyDeriveCheckVerdictCounts(): Record<DeriveCheckVerdict, number> {
  const counts = {} as Record<DeriveCheckVerdict, number>;
  for (const v of DERIVE_CHECK_VERDICTS) counts[v] = 0;
  return counts;
}

// Advisory: never sets process.exitCode, even for a contradicted record, and a test pins that.
export async function verifyDeriveCheckCommand(
  options: VerifyDeriveCheckOptions = {},
): Promise<VerifyDeriveCheckResult> {
  const projectDir = projectDirOption(options.project);

  const liveSlices = await readLiveSlices(projectDir);
  const candidates = enumerateDerivedLines(liveSlices);
  const sliceTextByPath = new Map(liveSlices.map((s) => [s.path, s.text] as const));

  const recorded = await readDeriveCheckVerdicts(projectDir);
  const recordedByLocation = new Map(recorded.map((r) => [deriveCheckKey(r), r] as const));
  const candidateLocations = new Set(candidates.map((c) => deriveCheckKey(c)));

  const candidatesBySlice = new Map<string, DerivedLineEntry[]>();
  for (const c of candidates) {
    const list = candidatesBySlice.get(c.slicePath) ?? [];
    list.push(c);
    candidatesBySlice.set(c.slicePath, list);
  }

  const verdictCounts = emptyDeriveCheckVerdictCounts();
  const staleRecords: string[] = [];
  let pendingCount = 0;

  const findings: VerifyDeriveCheckFinding[] = candidates.map((entry) => {
    const record = recordedByLocation.get(deriveCheckKey(entry));
    // Joined on location and text: a record whose text has since changed would otherwise pass its old verdict to new text.
    if (record && record.derivedLineText === entry.text) {
      verdictCounts[record.verdict]++;
      return {
        slicePath: entry.slicePath,
        lineNumber: entry.lineNumber,
        derivedLineText: entry.text,
        verdict: record.verdict,
        reason: record.reason,
        citedFactIds: record.citedFactIds,
        status: 'recorded' as const,
      };
    }
    if (record) {
      staleRecords.push(
        `${entry.slicePath}:${entry.lineNumber} has a recorded verdict for different text ` +
          `("${record.derivedLineText}") — reporting it pending, never inheriting a verdict for ` +
          `a line that changed.`,
      );
    }
    pendingCount++;
    return {
      slicePath: entry.slicePath,
      lineNumber: entry.lineNumber,
      derivedLineText: entry.text,
      verdict: 'pending' as const,
      reason: '',
      citedFactIds: [],
      status: 'pending' as const,
    };
  });

  const orphanedRecords = recorded
    .filter((r) => !candidateLocations.has(deriveCheckKey(r)))
    .map(
      (r) =>
        `${r.slicePath}:${r.lineNumber} has a recorded verdict ("${r.verdict}") for a location ` +
        `that matches no current candidate.`,
    );

  const slices: VerifyDeriveCheckSlice[] = [];
  for (const [slicePath, sliceCandidates] of candidatesBySlice) {
    const hasPending = sliceCandidates.some((c) => {
      const record = recordedByLocation.get(deriveCheckKey(c));
      return !record || record.derivedLineText !== c.text;
    });
    const derivedLines = sliceCandidates
      .slice()
      .sort((a, b) => a.lineNumber - b.lineNumber)
      .map((c) => ({ lineNumber: c.lineNumber, text: c.text }));

    const sliceEntry: VerifyDeriveCheckSlice = {
      slicePath,
      candidates: sliceCandidates.length,
      derivedLines,
    };

    if (hasPending) {
      const sliceText = sliceTextByPath.get(slicePath) ?? '';
      try {
        sliceEntry.enumeratorPayload = buildEnumeratorPayload({ path: slicePath, text: sliceText });
      } catch (err) {
        sliceEntry.payloadError = `${slicePath}: ${(err as Error).message}`;
      }
    }

    slices.push(sliceEntry);
  }
  slices.sort((a, b) => a.slicePath.localeCompare(b.slicePath));

  const result: VerifyDeriveCheckResult = {
    projectDir,
    roles: DERIVE_CHECK_ROLES,
    slices,
    findings,
    verdictCounts,
    pendingCount,
    staleRecords,
    orphanedRecords,
    groundingRejections: [],
    missedFactCount: 0,
  };

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  console.log(
    styleText('green',
      `✓ Derive check — ${candidates.length} rule-bearing candidate(s) across ${slices.length} ` +
        `slice(s), ${pendingCount} pending`,
    ),
  );
  for (const v of DERIVE_CHECK_VERDICTS) {
    console.log(`  ${v}: ${verdictCounts[v]}`);
  }
  for (const finding of findings) {
    if (
      finding.status === 'pending' ||
      finding.verdict === 'corroborated' ||
      finding.verdict === 'corroborated-by-composition'
    ) {
      continue;
    }
    console.log(
      styleText('yellow',
        `  ⚠ ${finding.verdict} (worth a human glance, never a verdict) — ` +
          `${finding.slicePath}:${finding.lineNumber}`,
      ),
    );
    console.log(`    Reason: ${finding.reason}`);
  }
  for (const stale of staleRecords) {
    console.log(styleText('yellow', `  ⚠ STALE — ${stale}`));
  }
  for (const orphan of orphanedRecords) {
    console.log(styleText('yellow', `  ⚠ ORPHANED — ${orphan}`));
  }

  return result;
}

export interface EnumeratorFactInput {
  statement: string;
  sourceSentence: string;
  numericValue?: NumericValue;
}

export interface EnumeratorReturn {
  facts: EnumeratorFactInput[];
}

export type ArithmeticSpecOperandRef =
  | { kind: 'fact'; statement: string }
  | { kind: 'stepResult'; index: number };

export interface ArithmeticSpecStep {
  operation: ArithmeticOp;
  operandRefs: ArithmeticSpecOperandRef[];
}

export interface ArithmeticSpecSingle {
  kind: 'single';
  operation: ArithmeticOp;
  operandStatements: string[];
  claimedResult: NumericValue;
}

export interface ArithmeticSpecChain {
  kind: 'chain';
  steps: ArithmeticSpecStep[];
  claimedResult: NumericValue;
}

export type ArithmeticSpec = ArithmeticSpecSingle | ArithmeticSpecChain;

export interface ReconcilerDerivedLineProposal {
  lineNumber: number;
  derivedLineText: string;
  proposedClassification:
    | 'corroborated'
    | 'corroborated-by-composition'
    | 'uncorroborated'
    | 'contradicted'
    | 'absence';
  citedBothStatements: string[];
  arithmeticNote?: string;
  arithmeticSpec?: ArithmeticSpec;
  absenceTargets?: string[];
}

export interface ReconcilerReturn {
  both: ReconcilerBothClaim[];
  aOnly: { statement: string; sourceSentence: string }[];
  bOnly: { statement: string; sourceSentence: string }[];
  derivedLineProposals: ReconcilerDerivedLineProposal[];
}

export interface ReconcileSliceComposeAttempt {
  lineNumber: number;
  outcome: ComposeOutcome | ComposeChainOutcome;
}

export interface ReconcileSliceResult {
  listA: EnumeratedFact[];
  listB: EnumeratedFact[];
  grounding: GroundingResult;
  composed: ComposedFact[];
  composeAttempts: ReconcileSliceComposeAttempt[];
  classifications: DerivedLineClassificationResult[];
  missed: MissedFact[];
  aOnly: { statement: string; sourceSentence: string }[];
  bOnly: { statement: string; sourceSentence: string }[];
}

// Statements are model prose and may collide; a collision resolves to this sentinel so no operand is silently swapped.
const AMBIGUOUS_OPERAND_STATEMENT = Symbol('ambiguous-operand-statement');
type GroundedLookupValue = GroundedBothFact | typeof AMBIGUOUS_OPERAND_STATEMENT;

function buildGroundedByStatement(
  grounded: readonly GroundedBothFact[],
): Map<string, GroundedLookupValue> {
  const map = new Map<string, GroundedLookupValue>();
  for (const g of grounded) {
    map.set(g.statement, map.has(g.statement) ? AMBIGUOUS_OPERAND_STATEMENT : g);
  }
  return map;
}

function resolveArithmeticSpec(
  spec: ArithmeticSpec,
  derivedLineText: string,
  groundedByStatement: Map<string, GroundedLookupValue>,
): ComposeOutcome | ComposeChainOutcome {
  if (spec.kind === 'single') {
    const operands: (GroundedLookupValue | undefined)[] = spec.operandStatements.map((s) =>
      groundedByStatement.get(s),
    );
    const ambiguousIndex = operands.findIndex((o) => o === AMBIGUOUS_OPERAND_STATEMENT);
    if (ambiguousIndex !== -1) {
      return {
        ok: false,
        reason:
          `arithmeticSpec.operandStatements[${ambiguousIndex}] ("${spec.operandStatements[ambiguousIndex]}") ` +
          `matches more than one distinct grounding-validated "both" fact for this slice (two "both" ` +
          `claims share identical statement text) — code cannot tell which one this operand means, ` +
          `and refuses to guess rather than silently pick either.`,
      };
    }
    const missingIndex = operands.findIndex((o) => !o);
    if (missingIndex !== -1) {
      return {
        ok: false,
        reason:
          `arithmeticSpec.operandStatements[${missingIndex}] ` +
          `("${spec.operandStatements[missingIndex]}") does not match any grounding-validated ` +
          `"both" statement for this proposal — code cannot resolve it to an operand.`,
      };
    }
    return composeArithmeticClaim({
      derivedLineText,
      operation: spec.operation,
      operands: operands as GroundedBothFact[],
      claimedResult: spec.claimedResult,
    });
  }

  const operandIndexByStatement = new Map<string, number>();
  const operands: GroundedBothFact[] = [];
  for (const step of spec.steps) {
    for (const ref of step.operandRefs) {
      if (ref.kind !== 'fact') continue;
      if (operandIndexByStatement.has(ref.statement)) continue;
      const fact = groundedByStatement.get(ref.statement);
      if (fact === AMBIGUOUS_OPERAND_STATEMENT) {
        return {
          ok: false,
          reason:
            `arithmeticSpec chain step references statement "${ref.statement}", which matches more ` +
            `than one distinct grounding-validated "both" fact for this slice (two "both" claims ` +
            `share identical statement text) — code cannot tell which one this operand means, and ` +
            `refuses to guess rather than silently pick either.`,
        };
      }
      if (!fact) {
        return {
          ok: false,
          reason:
            `arithmeticSpec chain step references statement "${ref.statement}", which does not ` +
            `match any grounding-validated "both" statement for this proposal — code cannot ` +
            `resolve it to an operand.`,
        };
      }
      operandIndexByStatement.set(ref.statement, operands.length);
      operands.push(fact);
    }
  }

  const steps: ArithmeticChainStep[] = spec.steps.map((step) => ({
    operation: step.operation,
    operandRefs: step.operandRefs.map((ref) =>
      ref.kind === 'fact'
        ? { kind: 'fact' as const, index: operandIndexByStatement.get(ref.statement)! }
        : { kind: 'stepResult' as const, index: ref.index },
    ),
  }));

  return composeArithmeticChain({
    derivedLineText,
    steps,
    operands,
    claimedResult: spec.claimedResult,
  });
}

export function reconcileSlice(input: {
  projectDir: string;
  slicePath: string;
  sliceText: string;
  enumeratorA: EnumeratorReturn;
  enumeratorB: EnumeratorReturn;
  reconciler: ReconcilerReturn;
  provenance: QuoteVerifiedProvenance | null;
}): ReconcileSliceResult {
  const { slicePath, sliceText, enumeratorA, enumeratorB, reconciler, provenance } = input;

  const listA = enumeratorA.facts.map((f) => createEnumeratedFact({ ...f, slicePath }));
  const listB = enumeratorB.facts.map((f) => createEnumeratedFact({ ...f, slicePath }));

  const claimedBoth: ReconcilerBothClaim[] = reconciler.both.map((b) => ({
    statement: b.statement,
    quotedFromA: b.quotedFromA,
    quotedFromB: b.quotedFromB,
  }));

  const grounding = validateGrounding(listA, listB, claimedBoth);
  const groundedByStatement = buildGroundedByStatement(grounding.grounded);

  const composed: ComposedFact[] = [];
  const composeAttempts: ReconcileSliceComposeAttempt[] = [];
  // Carries each proposal's own index, since two proposals can share identical text and a text lookup would borrow another's evidence.
  const composedFactIdByIndex = new Map<number, string>();

  reconciler.derivedLineProposals.forEach((prop, index) => {
    if (prop.proposedClassification !== 'corroborated-by-composition') return;
    if (!prop.arithmeticSpec) {
      composeAttempts.push({
        lineNumber: prop.lineNumber,
        outcome: {
          ok: false,
          reason:
            'No arithmeticSpec was supplied for a corroborated-by-composition proposal — code ' +
            'has nothing to check, so the proposal falls through to uncorroborated.',
        },
      });
      return;
    }
    const outcome = resolveArithmeticSpec(
      prop.arithmeticSpec,
      prop.derivedLineText,
      groundedByStatement,
    );
    composeAttempts.push({ lineNumber: prop.lineNumber, outcome });
    if (outcome.ok) {
      composed.push(outcome.composed);
      composedFactIdByIndex.set(index, outcome.composed.id);
    }
  });

  const claims: ReconcilerDerivedLineClaim[] = reconciler.derivedLineProposals.map((prop, index) => {
    const citedFactIds = prop.citedBothStatements
      .map((s) => groundedByStatement.get(s))
      .filter((g): g is GroundedBothFact => g !== undefined && g !== AMBIGUOUS_OPERAND_STATEMENT)
      .map((g) => g.id);
    const composedFactId =
      prop.proposedClassification === 'corroborated-by-composition'
        ? composedFactIdByIndex.get(index)
        : undefined;
    return {
      slicePath,
      lineNumber: prop.lineNumber,
      derivedLineText: prop.derivedLineText,
      proposedClassification: prop.proposedClassification,
      citedFactIds,
      composedFactId,
      absenceTargets: prop.absenceTargets,
    };
  });

  const { classifications, missed } = classifyDerivedLines({
    claims,
    groundedBoth: grounding.grounded,
    composed,
    provenance,
    passages: { [slicePath]: sliceText },
  });

  return {
    listA,
    listB,
    grounding,
    composed,
    composeAttempts,
    classifications,
    missed,
    aOnly: reconciler.aOnly,
    bOnly: reconciler.bOnly,
  };
}

export interface SubagentJsonParseResult {
  value: unknown;
  repairs: string[];
}

const WRAPPING_MARKDOWN_FENCE_RE = /^\s*```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```\s*$/;

function stripSurroundingProse(text: string): string | null {
  const firstBracket = text.search(/[{[]/);
  if (firstBracket === -1) return null;
  const openChar = text[firstBracket];
  const closeChar = openChar === '{' ? '}' : ']';
  const lastClose = text.lastIndexOf(closeChar);
  if (lastClose === -1 || lastClose <= firstBracket) return null;
  const span = text.slice(firstBracket, lastClose + 1);
  if (span === text.trim()) return null;
  return span;
}

export function parseSubagentJsonInput(
  text: string,
  flagLabel: string,
  filePath: string,
): SubagentJsonParseResult {
  const repairs: string[] = [];

  try {
    return { value: JSON.parse(text), repairs };
  } catch {
    // fall through to repair attempts below
  }

  let candidate = text;

  const fenceMatch = candidate.match(WRAPPING_MARKDOWN_FENCE_RE);
  if (fenceMatch) {
    candidate = fenceMatch[1];
    repairs.push(
      `${flagLabel}: stripped a markdown code fence wrapping the whole JSON document.`,
    );
    try {
      return { value: JSON.parse(candidate), repairs };
    } catch {
      // fall through to prose-stripping below, against the fence-stripped candidate
    }
  }

  const stripped = stripSurroundingProse(candidate);
  if (stripped !== null) {
    repairs.push(
      `${flagLabel}: discarded prose surrounding the JSON document (before the first bracket ` +
        `and/or after the last matching one).`,
    );
    try {
      return { value: JSON.parse(stripped), repairs };
    } catch {
      // falls through to the actionable failure below
    }
  }

  throw new Error(
    `Failed to parse ${flagLabel} JSON at ${filePath}: the file does not contain valid JSON, ` +
      `even after stripping a wrapping markdown code fence and surrounding prose.\n` +
      `Re-dispatch the subagent and write its structured return to this file, unmodified.`,
  );
}

// resolve() collapses .. segments, so the path must stay inside design/rulebook before any read.
export async function readSliceArgument(
  projectDir: string,
  slicePath: string,
  command: string,
): Promise<{ slicePath: string; text: string }> {
  const rulebookDir = designRulebookDir(projectDir);
  const sliceAbsPath = resolve(designDir(projectDir), slicePath);
  const sliceRelToRulebook = relative(rulebookDir, sliceAbsPath);
  if (
    sliceRelToRulebook === '' ||
    sliceRelToRulebook.startsWith('..') ||
    isAbsolute(sliceRelToRulebook)
  ) {
    throw new Error(
      `--slice-path "${slicePath}" resolves outside ${posixRelative(projectDir, rulebookDir)}.\n` +
        `Pass a path of the form "rulebook/<file>.md", relative to ${DESIGN_DIR}/.`,
    );
  }
  const text = await readIfExists(sliceAbsPath, (p) => fs.readFile(p, 'utf-8'));
  if (text === undefined) {
    throw new Error(`${command} found no --slice-path "${slicePath}" (looked for it at ${sliceAbsPath}).`);
  }
  return { slicePath: posixRelative(designDir(projectDir), sliceAbsPath), text };
}

async function readRequiredJsonFile(
  filePath: string,
  flagLabel: string,
  lists: readonly string[],
): Promise<SubagentJsonParseResult> {
  const text = await readIfExists(filePath, (p) => fs.readFile(p, 'utf-8'));
  if (text === undefined) throw new Error(`verify-derive-record found no ${flagLabel} at "${filePath}".`);
  const parsed = parseSubagentJsonInput(text, flagLabel, filePath);
  const value = parsed.value as Record<string, unknown> | null;
  for (const list of lists) {
    if (typeof value !== 'object' || value === null || !Array.isArray(value[list])) {
      throw new Error(
        `The ${flagLabel} file "${filePath}" has no "${list}" list.\n` +
          `Pass the subagent's return unchanged; it must be a JSON object with these lists: "${lists.join('", "')}".`,
      );
    }
  }
  return parsed;
}

export interface VerifyDeriveRecordOptions {
  project?: string;
  slicePath?: string;
  enumeratorA?: string;
  enumeratorB?: string;
  reconciler?: string;
  json?: boolean;
}

export interface VerifyDeriveRecordResult {
  records: DeriveCheckRecord[];
  ledgerPath: string;
  rejected: GroundingRejection[];
  repairs: string[];
}

// --verdict is deliberately not an option: the verdict is computed by reconcileSlice, never asserted by the caller.
export async function verifyDeriveRecordCommand(
  options: VerifyDeriveRecordOptions = {},
): Promise<VerifyDeriveRecordResult> {
  const projectDir = projectDirOption(options.project);

  if (!options.slicePath) {
    throw new Error('verify-derive-record requires --slice-path <path>.');
  }
  if (!options.enumeratorA) {
    throw new Error('verify-derive-record requires --enumerator-a <file>.');
  }
  if (!options.enumeratorB) {
    throw new Error('verify-derive-record requires --enumerator-b <file>.');
  }
  if (!options.reconciler) {
    throw new Error('verify-derive-record requires --reconciler <file>.');
  }

  const { slicePath, text: sliceText } = await readSliceArgument(projectDir, options.slicePath, 'verify-derive-record');

  const enumeratorAParsed = await readRequiredJsonFile(options.enumeratorA, '--enumerator-a', ['facts']);
  const enumeratorBParsed = await readRequiredJsonFile(options.enumeratorB, '--enumerator-b', ['facts']);
  const reconcilerParsed = await readRequiredJsonFile(options.reconciler, '--reconciler', [
    'both',
    'aOnly',
    'bOnly',
    'derivedLineProposals',
  ]);
  const enumeratorA = enumeratorAParsed.value as EnumeratorReturn;
  const enumeratorB = enumeratorBParsed.value as EnumeratorReturn;
  const reconciler = reconcilerParsed.value as ReconcilerReturn;
  const repairs = [
    ...enumeratorAParsed.repairs,
    ...enumeratorBParsed.repairs,
    ...reconcilerParsed.repairs,
  ];

  const provenance = await QuoteVerifiedProvenance.obtain(projectDir);

  const { classifications, grounding } = reconcileSlice({
    projectDir,
    slicePath,
    sliceText,
    enumeratorA,
    enumeratorB,
    reconciler,
    provenance,
  });

  const groundedById = new Map(grounding.grounded.map((g) => [g.id, g] as const));
  const records = classifications.map((c) => {
    const groundedQuotes: DeriveCheckGroundedQuote[] = c.citedFactIds
      .map((id) => groundedById.get(id))
      .filter((g): g is GroundedBothFact => Boolean(g))
      .map((g) => ({ statement: g.statement, quotedFromA: g.quotedFromA, quotedFromB: g.quotedFromB }));
    return createDeriveCheckRecord({
      slicePath: c.slicePath,
      lineNumber: c.lineNumber,
      derivedLineText: c.derivedLineText,
      verdict: c.classification,
      reason: c.reason,
      citedFactIds: c.citedFactIds,
      groundedQuotes,
    });
  });

  const { ledgerPath } = await recordDeriveCheckVerdicts(projectDir, records);

  const result: VerifyDeriveRecordResult = {
    records,
    ledgerPath,
    rejected: grounding.rejected,
    repairs,
  };
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }
  console.log(
    styleText('green',
      `✓ Recorded ${records.length} derive-check verdict(s) for ${slicePath} ` +
        `(${grounding.rejected.length} grounding rejection(s)).`,
    ),
  );
  console.log(`  Ledger: ${ledgerPath}`);
  for (const repair of repairs) {
    console.log(styleText('yellow', `  ⚠ JSON transport repair — ${repair}`));
  }
  return result;
}
