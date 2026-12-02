import { sha256Hex } from '../lib/hash.js';
import { readIfExists } from '../lib/read-if-exists.js';
import { promises as fs } from 'node:fs';
import { basename, resolve } from 'node:path';
import { computeVerificationScope, documentFailure, type VerificationScope } from './chunk-provenance.js';
import { readRecordedSourcePaths, readSliceSources, sliceDocuments } from './rulebook-sources.js';
import { quoteLinesOnly } from './verify-derive-check.js';
import { ANNOTATION_CITATION_RE, ANNOTATION_VOCABULARY_RE } from './derived-line-pattern.js';

export const ENUMERATE_TOKEN = 'BS-ENUMERATE-V1';

// Two structurally different backstops on purpose: a citation-keyed check alone let bare `Derived:` lines into a dispatch; do not merge them.

export function buildEnumeratorPayload(slice: { path: string; text: string }): string {
  const quotes = quoteLinesOnly(slice.text);
  const cleaned = quotes.filter((line) => !ANNOTATION_VOCABULARY_RE.test(line));
  const lines = [ENUMERATE_TOKEN, `Slice: ${slice.path}`, '', ...cleaned];
  const payload = lines.join('\n');

  if (ANNOTATION_CITATION_RE.test(payload) || ANNOTATION_VOCABULARY_RE.test(payload)) {
    throw new Error(
      `buildEnumeratorPayload assembled a payload for ${slice.path} that still names an ` +
        `annotation family (Derived / Visual / Named-but-undefined), with or without a page ` +
        `citation.\n` +
        `The payload construction site, not the prompt text, is where the quote-only guarantee ` +
        `is upheld — an annotation reaching an enumerator turns independent derivation into ` +
        `confirmation of the transcriber's own inference. Fix the strip filter; never relax this ` +
        `check to let the payload through.`,
    );
  }

  return payload;
}

export interface NumericValue {
  magnitude: number;
  unit: string;
  approximate: boolean;
}

export interface EnumeratedFact {
  id: string;
  statement: string;
  sourceSentence: string;
  numericValue?: NumericValue;
  slicePath?: string;
}

function isFiniteNumber(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n);
}

function validateNumericValue(value: NumericValue, context: string): void {
  if (!isFiniteNumber(value.magnitude)) {
    throw new Error(`${context}: numericValue.magnitude must be a finite number, got ${String(value.magnitude)}.`);
  }
  if (typeof value.unit !== 'string' || value.unit.trim().length === 0) {
    throw new Error(`${context}: numericValue.unit must be a non-empty string.`);
  }
  if (typeof value.approximate !== 'boolean') {
    throw new Error(`${context}: numericValue.approximate must be a boolean.`);
  }
}

export function createEnumeratedFact(input: {
  statement: string;
  sourceSentence: string;
  numericValue?: NumericValue;
  slicePath?: string;
}): EnumeratedFact {
  if (input.statement.trim().length === 0) {
    throw new Error('createEnumeratedFact requires a non-empty statement.');
  }
  if (input.sourceSentence.trim().length === 0) {
    throw new Error('createEnumeratedFact requires a non-empty sourceSentence.');
  }
  if (input.numericValue !== undefined) {
    validateNumericValue(input.numericValue, 'createEnumeratedFact');
  }

  const id = sha256Hex(`${input.statement}\n${input.sourceSentence}`).slice(0, 16);

  return {
    id,
    statement: input.statement,
    sourceSentence: input.sourceSentence,
    ...(input.numericValue !== undefined ? { numericValue: input.numericValue } : {}),
    ...(input.slicePath !== undefined ? { slicePath: input.slicePath } : {}),
  };
}

// Digits are kept, so a numeric fabrication like 5 cards versus 7 cards never normalizes to the same string.
function normalizeForMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[.,;:!?"'()[\]{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// A judgment call: above a short noun match like 'guard card' (10) yet below a specific restatement like 'seven bonus cards' (18).
const MIN_MATCH_LENGTH = 12;

// Deliberately not edit distance, which would accept 5 cards for 7 cards; containment is stricter.
function isTolerantMatch(quote: string, candidate: string): boolean {
  const nq = normalizeForMatch(quote);
  const nc = normalizeForMatch(candidate);
  if (nq.length === 0 || nc.length === 0) return false;
  if (nq === nc) return true;
  if (nq.length < MIN_MATCH_LENGTH || nc.length < MIN_MATCH_LENGTH) return false;
  return nq.includes(nc) || nc.includes(nq);
}

function normalizedTokenSet(text: string): Set<string> {
  return new Set(normalizeForMatch(text).split(' ').filter((t) => t.length > 0));
}

function tokenOverlapScore(a: string, b: string): number {
  const ta = normalizedTokenSet(a);
  const tb = normalizedTokenSet(b);
  let score = 0;
  for (const t of ta) if (tb.has(t)) score++;
  return score;
}

export interface ReconcilerBothClaim {
  statement: string;
  quotedFromA: string;
  quotedFromB: string;
}

export interface GroundedBothFact {
  id: string;
  statement: string;
  quotedFromA: string;
  quotedFromB: string;
  matchedFactA: EnumeratedFact;
  matchedFactB: EnumeratedFact;
}

export interface GroundingRejection {
  claim: ReconcilerBothClaim;
  reason: string;
}

export interface GroundingResult {
  grounded: GroundedBothFact[];
  rejected: GroundingRejection[];
}

function matchRank(quote: string, fact: EnumeratedFact): number {
  const nq = normalizeForMatch(quote);
  if (nq.length > 0 && nq === normalizeForMatch(fact.statement)) return 0;
  if (isTolerantMatch(quote, fact.statement)) return 1;
  if (nq.length > 0 && nq === normalizeForMatch(fact.sourceSentence)) return 2;
  if (isTolerantMatch(quote, fact.sourceSentence)) return 3;
  return Number.POSITIVE_INFINITY;
}

type FindMatchOutcome =
  | { kind: 'match'; fact: EnumeratedFact }
  | { kind: 'none' }
  | { kind: 'ambiguous'; candidates: EnumeratedFact[] };

// Ties are broken by the claim's own statement and otherwise refused; first match or id order grounds claims to the wrong fact.
function findMatch(quote: string, list: EnumeratedFact[], claimStatement: string): FindMatchOutcome {
  let candidates: EnumeratedFact[] = [];
  let bestRank = Number.POSITIVE_INFINITY;
  for (const fact of list) {
    const rank = matchRank(quote, fact);
    if (rank === Number.POSITIVE_INFINITY) continue;
    if (rank < bestRank) {
      bestRank = rank;
      candidates = [fact];
    } else if (rank === bestRank) {
      candidates.push(fact);
    }
  }
  if (candidates.length === 0) return { kind: 'none' };
  if (candidates.length === 1) return { kind: 'match', fact: candidates[0] };

  let bestScore = -1;
  let bestCandidates: EnumeratedFact[] = [];
  for (const candidate of candidates) {
    const score = tokenOverlapScore(claimStatement, candidate.statement);
    if (score > bestScore) {
      bestScore = score;
      bestCandidates = [candidate];
    } else if (score === bestScore) {
      bestCandidates.push(candidate);
    }
  }
  if (bestScore > 0 && bestCandidates.length === 1) return { kind: 'match', fact: bestCandidates[0] };
  return { kind: 'ambiguous', candidates };
}

export function validateGrounding(
  listA: EnumeratedFact[],
  listB: EnumeratedFact[],
  claimedBoth: ReconcilerBothClaim[],
): GroundingResult {
  const grounded: GroundedBothFact[] = [];
  const rejected: GroundingRejection[] = [];

  for (const claim of claimedBoth) {
    const outcomeA = findMatch(claim.quotedFromA, listA, claim.statement);
    if (outcomeA.kind === 'none') {
      rejected.push({
        claim,
        reason:
          `quotedFromA ("${claim.quotedFromA}") does not match any fact in enumerator A's list — ` +
          `the reconciler attributed text to A that A never stated.`,
      });
      continue;
    }
    if (outcomeA.kind === 'ambiguous') {
      rejected.push({
        claim,
        reason:
          `quotedFromA ("${claim.quotedFromA}") matches ${outcomeA.candidates.length} distinct ` +
          `facts in enumerator A's list at equal strength (e.g. several facts sharing one source ` +
          `sentence), and this claim's own statement ("${claim.statement}") does not disambiguate ` +
          `among them — refusing to guess which fact this claim grounds to.`,
      });
      continue;
    }
    const matchA = outcomeA.fact;

    const outcomeB = findMatch(claim.quotedFromB, listB, claim.statement);
    if (outcomeB.kind === 'none') {
      rejected.push({
        claim,
        reason:
          `quotedFromB ("${claim.quotedFromB}") does not match any fact in enumerator B's list — ` +
          `the reconciler attributed text to B that B never stated.`,
      });
      continue;
    }
    if (outcomeB.kind === 'ambiguous') {
      rejected.push({
        claim,
        reason:
          `quotedFromB ("${claim.quotedFromB}") matches ${outcomeB.candidates.length} distinct ` +
          `facts in enumerator B's list at equal strength (e.g. several facts sharing one source ` +
          `sentence), and this claim's own statement ("${claim.statement}") does not disambiguate ` +
          `among them — refusing to guess which fact this claim grounds to.`,
      });
      continue;
    }
    const matchB = outcomeB.fact;

    grounded.push({
      id: sha256Hex(`grounded:${matchA.id}:${matchB.id}`).slice(0, 16),
      statement: claim.statement,
      quotedFromA: claim.quotedFromA,
      quotedFromB: claim.quotedFromB,
      matchedFactA: matchA,
      matchedFactB: matchB,
    });
  }

  return { grounded, rejected };
}

export type ArithmeticOp = 'add' | 'subtract' | 'multiply' | 'divide';

export interface ComposedFact {
  id: string;
  statement: string;
  value: NumericValue;
  operation: ArithmeticOp;
  operandIds: string[];
  claimText: string;
  unitVariance?: string[];
  chainSteps?: string[];
}

export type ComposeOutcome = { ok: true; composed: ComposedFact } | { ok: false; reason: string };

function reduceOperation(op: ArithmeticOp, magnitudes: number[]): number {
  switch (op) {
    case 'add':
      return magnitudes.reduce((a, b) => a + b, 0);
    case 'subtract':
      return magnitudes.reduce((a, b) => a - b);
    case 'multiply':
      return magnitudes.reduce((a, b) => a * b, 1);
    case 'divide':
      return magnitudes.reduce((a, b) => a / b);
  }
}

const ARITHMETIC_EPSILON = 1e-9;

// Checks a composition the Derived line states and never generates one; refuses approximate operands.
type ExtractedOperand =
  | { ok: true; value: NumericValue; unitVariance?: string }
  | { ok: false; reason: string };

function extractOperandValue(op: GroundedBothFact): ExtractedOperand {
  const valueA = op.matchedFactA.numericValue;
  const valueB = op.matchedFactB.numericValue;
  let unitVariance: string | undefined;
  if (valueA && valueB) {
    const disagree =
      valueA.magnitude !== valueB.magnitude || valueA.approximate !== valueB.approximate;
    if (disagree) {
      return {
        ok: false,
        reason:
          `Operand "${op.statement}"'s two matched facts disagree on numeric value ` +
          `(A: ${valueA.magnitude} ${valueA.unit}, B: ${valueB.magnitude} ${valueB.unit}) — ` +
          `refusing to compose from an inconsistent operand.`,
      };
    }
    // Units match by token subset, not string equality: enumerators word units differently, but 7 players must not compose with 10 minutes.
    if (!unitsCompatible(valueA.unit, valueB.unit)) {
      return {
        ok: false,
        reason:
          `Operand "${op.statement}"'s two matched facts describe different kinds of quantity ` +
          `(A: "${valueA.unit}", B: "${valueB.unit}") — refusing to compose across unlike units.`,
      };
    }
    if (normalizeUnitTokens(valueA.unit).join(' ') !== normalizeUnitTokens(valueB.unit).join(' ')) {
      unitVariance = `"${valueA.unit}" / "${valueB.unit}"`;
    }
  }
  const value = valueA ?? valueB;
  if (!value) {
    return {
      ok: false,
      reason: `Operand "${op.statement}" carries no numeric value on either matched fact — cannot compose.`,
    };
  }
  if (value.approximate) {
    return {
      ok: false,
      reason:
        `Operand "${op.statement}" is stated as approximate (${value.magnitude} ${value.unit}) — ` +
        `composing an approximate operand into a precise conclusion is exactly the false-` +
        `precision fabrication this module exists to prevent.`,
    };
  }
  return { ok: true, value, ...(unitVariance !== undefined ? { unitVariance } : {}) };
}

function mentionsNumber(text: string, n: number): boolean {
  const digits = String(n).replace('.', '\\.');
  return new RegExp(`(?<![\\d.])${digits}(?!\\.?\\d)`).test(text);
}

export function composeArithmeticClaim(input: {
  derivedLineText: string;
  operation: ArithmeticOp;
  operands: GroundedBothFact[];
  claimedResult: NumericValue;
}): ComposeOutcome {
  const { derivedLineText, operation, operands, claimedResult } = input;

  validateNumericValue(claimedResult, 'composeArithmeticClaim.claimedResult');

  if (operands.length < 2) {
    return { ok: false, reason: 'composeArithmeticClaim requires at least two operands.' };
  }

  const operandValues: NumericValue[] = [];
  const unitVariances: string[] = [];
  for (const op of operands) {
    const extracted = extractOperandValue(op);
    if (!extracted.ok) return extracted;
    if (extracted.unitVariance !== undefined) unitVariances.push(extracted.unitVariance);
    operandValues.push(extracted.value);
  }

  for (const value of operandValues) {
    if (!mentionsNumber(derivedLineText, value.magnitude)) {
      return {
        ok: false,
        reason:
          `The Derived line under test does not mention the operand value ${value.magnitude} — ` +
          `refusing to compose a relationship the line itself never states. This function checks a ` +
          `claimed composition; it does not generate new ones.`,
      };
    }
  }

  const computed = reduceOperation(operation, operandValues.map((v) => v.magnitude));
  if (Math.abs(computed - claimedResult.magnitude) > ARITHMETIC_EPSILON) {
    return {
      ok: false,
      reason:
        `Computed ${computed} from operands via "${operation}", but the claimed result is ` +
        `${claimedResult.magnitude} — arithmetic does not check out.`,
    };
  }

  const composed: ComposedFact = {
    id: sha256Hex(
      `composed:${derivedLineText}:${operandValues.map((v) => v.magnitude).join(',')}:${operation}`,
    ).slice(0, 16),
    statement: `${operandValues
      .map((v) => `${v.magnitude}${v.unit ? ' ' + v.unit : ''}`)
      .join(` ${operation} `)} = ${claimedResult.magnitude}${claimedResult.unit ? ' ' + claimedResult.unit : ''}`,
    value: claimedResult,
    operation,
    operandIds: operands.map((o) => o.id),
    claimText: derivedLineText,
    ...(unitVariances.length > 0 ? { unitVariance: unitVariances } : {}),
  };

  return { ok: true, composed };
}

// Exactly the depth of the one measured multi-step case; raise it only after measuring another real one.
export const MAX_ARITHMETIC_CHAIN_DEPTH = 3;

export type ChainOperandRef = { kind: 'fact'; index: number } | { kind: 'stepResult'; index: number };

export interface ArithmeticChainStep {
  operation: ArithmeticOp;
  operandRefs: ChainOperandRef[];
}

export type ComposeChainOutcome = { ok: true; composed: ComposedFact } | { ok: false; reason: string };

// An intermediate result must be a value the Derived line states, so a chain cannot invent a quantity to bridge two numbers.
export function composeArithmeticChain(input: {
  derivedLineText: string;
  steps: ArithmeticChainStep[];
  operands: GroundedBothFact[];
  claimedResult: NumericValue;
}): ComposeChainOutcome {
  const { derivedLineText, steps, operands, claimedResult } = input;

  validateNumericValue(claimedResult, 'composeArithmeticChain.claimedResult');

  if (steps.length < 1) {
    return { ok: false, reason: 'composeArithmeticChain requires at least one step.' };
  }
  if (steps.length > MAX_ARITHMETIC_CHAIN_DEPTH) {
    return {
      ok: false,
      reason:
        `composeArithmeticChain refuses a chain of ${steps.length} steps — bounded at ` +
        `${MAX_ARITHMETIC_CHAIN_DEPTH} (see MAX_ARITHMETIC_CHAIN_DEPTH's comment: this bound keeps ` +
        `composition CHECKING a stated relationship, never exploring an open-ended one).`,
    };
  }

  const stepResults: NumericValue[] = [];
  const usedFactIds: string[] = [];
  const unitVariances: string[] = [];
  const chainStepStatements: string[] = [];

  for (let stepIdx = 0; stepIdx < steps.length; stepIdx++) {
    const step = steps[stepIdx];
    if (step.operandRefs.length < 2) {
      return { ok: false, reason: `Chain step ${stepIdx} requires at least two operand references.` };
    }

    const stepMagnitudes: number[] = [];
    let lastUnit = '';

    for (const ref of step.operandRefs) {
      if (ref.kind === 'fact') {
        const op = operands[ref.index];
        if (!op) {
          return {
            ok: false,
            reason: `Chain step ${stepIdx} references operand index ${ref.index}, out of range.`,
          };
        }
        const extracted = extractOperandValue(op);
        if (!extracted.ok) return extracted;
        if (extracted.unitVariance !== undefined) unitVariances.push(extracted.unitVariance);
        if (!mentionsNumber(derivedLineText, extracted.value.magnitude)) {
          return {
            ok: false,
            reason:
              `The Derived line under test does not mention chain step ${stepIdx}'s operand value ` +
              `${extracted.value.magnitude} (from "${op.statement}") — refusing to compose a ` +
              `relationship the line itself never states.`,
          };
        }
        stepMagnitudes.push(extracted.value.magnitude);
        lastUnit = extracted.value.unit;
        usedFactIds.push(op.id);
      } else {
        if (ref.index >= stepIdx) {
          return {
            ok: false,
            reason:
              `Chain step ${stepIdx} references step ${ref.index}'s result, which has not been ` +
              `computed yet — a chain is a strict sequence; a step may only reference an EARLIER ` +
              `step's own result, never itself or a later one.`,
          };
        }
        const prior = stepResults[ref.index];
        if (!mentionsNumber(derivedLineText, prior.magnitude)) {
          return {
            ok: false,
            reason:
              `The Derived line under test does not mention the intermediate value ` +
              `${prior.magnitude} computed at chain step ${ref.index} — an intermediate is not a ` +
              `free variable; it must be a value the Derived line itself states, or the chain is ` +
              `refused.`,
          };
        }
        stepMagnitudes.push(prior.magnitude);
        lastUnit = prior.unit;
      }
    }

    const computed = reduceOperation(step.operation, stepMagnitudes);
    const resultUnit = stepIdx === steps.length - 1 ? claimedResult.unit : lastUnit;
    stepResults.push({ magnitude: computed, unit: resultUnit, approximate: false });
    chainStepStatements.push(`${stepMagnitudes.join(` ${step.operation} `)} = ${computed}`);
  }

  const finalResult = stepResults[stepResults.length - 1];
  if (Math.abs(finalResult.magnitude - claimedResult.magnitude) > ARITHMETIC_EPSILON) {
    return {
      ok: false,
      reason:
        `Chain computed ${finalResult.magnitude} from its final step, but the claimed result is ` +
        `${claimedResult.magnitude} — arithmetic does not check out.`,
    };
  }

  const composed: ComposedFact = {
    id: sha256Hex(`composed-chain:${derivedLineText}:${chainStepStatements.join('|')}`).slice(0, 16),
    statement:
      `${chainStepStatements.join('; then ')} ` +
      `(final: ${claimedResult.magnitude}${claimedResult.unit ? ' ' + claimedResult.unit : ''})`,
    value: claimedResult,
    operation: steps[steps.length - 1].operation,
    operandIds: usedFactIds,
    claimText: derivedLineText,
    ...(unitVariances.length > 0 ? { unitVariance: unitVariances } : {}),
    chainSteps: chainStepStatements,
  };

  return { ok: true, composed };
}

function normalizeUnitTokens(unit: string): string[] {
  return unit
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 0)
    .map((t) => (t.length > 3 && t.endsWith('s') ? t.slice(0, -1) : t))
    .sort();
}

function unitsCompatible(unitA: string, unitB: string): boolean {
  const a = new Set(normalizeUnitTokens(unitA));
  const b = new Set(normalizeUnitTokens(unitB));
  if (a.size === 0 || b.size === 0) return true;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const token of small) {
    if (!large.has(token)) return false;
  }
  return true;
}

// The private constructor means no cast can forge provenance; only obtain() produces one.
const CANDIDATE_SOURCE_EXTENSIONS = ['.pdf', '.png', '.jpg', '.jpeg', '.txt'];

async function detectRootSourceCandidates(projectDir: string): Promise<string[]> {
  const entries = await readIfExists(resolve(projectDir), (p) => fs.readdir(p, { withFileTypes: true }));
  return (entries ?? [])
    .filter(
      (e) =>
        e.isFile() &&
        CANDIDATE_SOURCE_EXTENSIONS.some((ext) => e.name.toLowerCase().endsWith(ext)),
    )
    .map((e) => e.name)
    .sort();
}

export class QuoteVerifiedProvenance {
  private constructor(
    readonly sourceHash: string | undefined,
    readonly edition: string | undefined,
    readonly unarchivedSources: readonly string[],
    private readonly scope: VerificationScope,
    private readonly recorded: readonly string[],
    private readonly sliceSources: ReadonlyMap<string, string | undefined>,
  ) {}

  static async obtain(projectDir: string): Promise<QuoteVerifiedProvenance | null> {
    const scope = await computeVerificationScope(projectDir);
    const recorded = await readRecordedSourcePaths(projectDir);
    if (!recorded.some((d) => documentFailure(scope, d) === undefined)) return null;

    const archivedBasenames = new Set(recorded.map((d) => basename(d).toLowerCase()));
    const unarchivedSources = (await detectRootSourceCandidates(projectDir)).filter(
      (name) => !archivedBasenames.has(name.toLowerCase()),
    );

    return new QuoteVerifiedProvenance(
      scope.sourceHash,
      scope.edition,
      unarchivedSources,
      scope,
      recorded,
      await readSliceSources(projectDir),
    );
  }

  // A slice naming no document is not covered while an unarchived source sits at the project root.
  coverage(slicePath: string): { covered: true } | { covered: false; why: string } {
    const name = basename(slicePath);
    const named = this.sliceSources.get(name);
    for (const document of sliceDocuments(named, this.recorded)) {
      const failure = documentFailure(this.scope, document);
      if (failure) return { covered: false, why: `its document ${document} cannot be verified (${failure})` };
    }
    if (!named && this.unarchivedSources.length > 0) {
      return {
        covered: false,
        why:
          `it does not say which document it was transcribed from, and unarchived source ` +
          `document(s) ${this.unarchivedSources.join(', ')} are also present — it may have come from one of them`,
      };
    }
    return { covered: true };
  }

  covers(slicePath: string): boolean {
    return this.coverage(slicePath).covered;
  }
}

export type DerivedLineClassification =
  | 'corroborated'
  | 'corroborated-by-composition'
  | 'uncorroborated'
  | 'contradicted'
  | 'quote-unverified'
  | 'absence-corroborated'
  | 'absence-contradicted'
  | 'absence-unverifiable';

export interface ReconcilerDerivedLineClaim {
  slicePath: string;
  lineNumber: number;
  derivedLineText: string;
  proposedClassification:
    | 'corroborated'
    | 'corroborated-by-composition'
    | 'uncorroborated'
    | 'contradicted'
    | 'absence';
  citedFactIds: string[];
  composedFactId?: string;
  absenceTargets?: string[];
}

export interface DerivedLineClassificationResult {
  slicePath: string;
  lineNumber: number;
  derivedLineText: string;
  classification: DerivedLineClassification;
  citedFactIds: string[];
  reason: string;
}

export interface MissedFact {
  fact: GroundedBothFact;
}

export interface ClassifyDerivedLinesResult {
  classifications: DerivedLineClassificationResult[];
  missed: MissedFact[];
}

// A suspect finding without provenance covering its slice is downgraded to quote-unverified, so a broken quote cannot accuse a correct line.
function quoteUnverifiedReason(provenance: QuoteVerifiedProvenance | null, slicePath: string): string {
  if (!provenance) {
    return (
      "This project's rulebook has not been verified against its archived source " +
      '(no document INDEX.md records exists with a matching hash). A suspect finding cannot be reported ' +
      'until quotes are verified — an unverified-quote defect is indistinguishable from a ' +
      'genuinely wrong inference (177-EXPERIMENTS/README.md CORRECTION, seven:11).'
    );
  }
  const coverage = provenance.coverage(slicePath);
  const why = coverage.covered ? 'it is covered' : coverage.why;
  return (
    `This project's archived sources are verified, but that verification does not cover "${slicePath}": ${why}. ` +
    `Downgraded rather than risking a confident false accusation against quotes that were never ` +
    'actually checked (177-EXPERIMENTS/README.md CORRECTION, seven:11).'
  );
}

export function classifyDerivedLines(input: {
  claims: ReconcilerDerivedLineClaim[];
  groundedBoth: GroundedBothFact[];
  composed: ComposedFact[];
  provenance: QuoteVerifiedProvenance | null;
  passages?: Record<string, string>;
}): ClassifyDerivedLinesResult {
  const { claims, groundedBoth, composed, provenance, passages } = input;
  const groundedById = new Map(groundedBoth.map((f) => [f.id, f] as const));
  const composedById = new Map(composed.map((c) => [c.id, c] as const));
  const citedFactIds = new Set<string>();

  const classifications: DerivedLineClassificationResult[] = claims.map((claim) => {
    const base = {
      slicePath: claim.slicePath,
      lineNumber: claim.lineNumber,
      derivedLineText: claim.derivedLineText,
    };

    if (claim.proposedClassification === 'corroborated') {
      const facts = claim.citedFactIds.map((id) => groundedById.get(id));
      if (facts.some((f) => !f) || facts.length === 0) {
        return {
          ...base,
          classification: 'uncorroborated',
          citedFactIds: [],
          reason:
            'Reconciler claimed "corroborated" citing fact id(s) not present in the grounding-' +
            'validated both-bucket — downgraded rather than trusted.',
        };
      }
      for (const f of facts as GroundedBothFact[]) citedFactIds.add(f.id);
      return {
        ...base,
        classification: 'corroborated',
        citedFactIds: claim.citedFactIds,
        reason: 'Every cited fact passed grounding validation (verbatim-traceable to both enumerator lists).',
      };
    }

    if (claim.proposedClassification === 'corroborated-by-composition') {
      const c = claim.composedFactId ? composedById.get(claim.composedFactId) : undefined;
      if (!c || c.claimText !== claim.derivedLineText) {
        return {
          ...base,
          classification: 'uncorroborated',
          citedFactIds: [],
          reason:
            'Reconciler claimed "corroborated-by-composition" citing a composed-fact id that either ' +
            'does not exist or was verified against different Derived-line text — downgraded rather ' +
            'than trusted.',
        };
      }
      for (const id of c.operandIds) citedFactIds.add(id);
      return {
        ...base,
        classification: 'corroborated-by-composition',
        citedFactIds: c.operandIds,
        reason: `Verified in code: ${c.statement} (checked against this Derived line's own stated claim, never freely generated).`,
      };
    }

    if (claim.proposedClassification === 'absence') {
      if (!claim.absenceTargets || claim.absenceTargets.length === 0) {
        return {
          ...base,
          classification: 'absence-unverifiable',
          citedFactIds: [],
          reason:
            'Reconciler flagged this Derived line as an absence claim but named no explicit, ' +
            'literal, searchable target — dual enumeration structurally cannot corroborate a ' +
            'negative (no enumerator ever lists a fact that is not there), and this module refuses ' +
            'to guess a keyword to scan for on its own (177-01 precedent: recognizing an absence ' +
            'claim and naming a safe target for it is a judgment call, not a keyword list baked ' +
            'into this module). Reported honestly in its own bucket rather than downgraded to ' +
            'uncorroborated.',
        };
      }

      const passage = passages?.[claim.slicePath];
      if (!passage) {
        return {
          ...base,
          classification: 'absence-unverifiable',
          citedFactIds: [],
          reason:
            `No passage text was supplied for "${claim.slicePath}" to check the named absence ` +
            `target(s) against — cannot mechanically verify without it.`,
        };
      }

      if (!provenance || !provenance.covers(claim.slicePath)) {
        return {
          ...base,
          classification: 'quote-unverified',
          citedFactIds: [],
          reason: quoteUnverifiedReason(provenance, claim.slicePath),
        };
      }

      // Only the quote lines: the Derived line itself contains its claimed-absent term and would contradict every absence claim.
      const quoteText = quoteLinesOnly(passage).join('\n').toLowerCase();
      const found = claim.absenceTargets.filter((t) => quoteText.includes(t.toLowerCase()));

      if (found.length > 0) {
        return {
          ...base,
          classification: 'absence-contradicted',
          citedFactIds: [],
          reason:
            `The passage's own quote lines literally contain "${found.join('", "')}" — the claimed ` +
            `absence does not hold.`,
        };
      }
      return {
        ...base,
        classification: 'absence-corroborated',
        citedFactIds: [],
        reason:
          `None of the named target term(s) (${claim.absenceTargets.join(', ')}) appear anywhere ` +
          `in this passage's quote lines — mechanically confirms the claimed absence.`,
      };
    }

    if (!provenance || !provenance.covers(claim.slicePath)) {
      return {
        ...base,
        classification: 'quote-unverified',
        citedFactIds: claim.citedFactIds,
        reason: quoteUnverifiedReason(provenance, claim.slicePath),
      };
    }

    if (claim.proposedClassification === 'contradicted') {
      const facts = claim.citedFactIds.map((id) => groundedById.get(id));
      if (facts.some((f) => !f) || facts.length === 0) {
        return {
          ...base,
          classification: 'uncorroborated',
          citedFactIds: [],
          reason:
            'Reconciler claimed "contradicted" citing fact id(s) not present in the grounding-' +
            'validated both-bucket — downgraded to uncorroborated rather than trusted as a ' +
            'contradiction.',
        };
      }
      for (const f of facts as GroundedBothFact[]) citedFactIds.add(f.id);
      return {
        ...base,
        classification: 'contradicted',
        citedFactIds: claim.citedFactIds,
        reason: 'Cited contradicting fact(s) passed grounding validation and the rulebook source is quote-verified.',
      };
    }

    return {
      ...base,
      classification: 'uncorroborated',
      citedFactIds: claim.citedFactIds,
      reason:
        'No grounded fact corroborates this Derived line, and the rulebook source is quote-verified, ' +
        'so the gap is reported rather than downgraded.',
    };
  });

  const missed: MissedFact[] = groundedBoth
    .filter((f) => !citedFactIds.has(f.id))
    .map((fact) => ({ fact }));

  return { classifications, missed };
}
