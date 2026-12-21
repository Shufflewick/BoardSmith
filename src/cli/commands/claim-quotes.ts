// Only a missing quote or one not at its location is refused here; whether a quote supports its claim is judgment left to the red team.

import { sha256Hex } from '../lib/hash.js';
import { promises as fs } from 'node:fs';
import { readIfExists } from '../lib/read-if-exists.js';
import { join } from 'node:path';
import { styleText } from 'node:util';
import { type InterpretationLine, interpretationLines, parseSupersededClaims } from './build-manifest.js';
import { assertBareName } from '../lib/user-name.js';
import {
  DESIGN_DIR,
  GATE_TRANSITION_MD,
  INSTALLED_BOARDSMITH_DIR,
  chunkMdPath,
  designRecordPath,
  installedBoardSmithPath,
  relChunkMdPath,
} from '../lib/project-paths.js';
import { type ChunkCommit, type PinnedCommit, chunkHistory, chunkPins, commitName, fileAtCommit } from '../lib/chunk-commits.js';
import { readGateTransition } from '../lib/gate-transition.js';
import { shortQuoteProblem } from '../lib/quote-length.js';
import { sectionsNamed, sliceSections } from '../lib/slice-sections.js';
import { LINE_LOCATION_HINT, type LineRange, fileLines, lineRangeProblem, splitLineLocation } from '../lib/line-location.js';
import { projectDirOption } from '../lib/user-path.js';

interface QuotedPassage {
  quote: string;
  source: string;
}

interface ParsedClaim {
  number: number;
  lines: string[];
  quotes: QuotedPassage[];
  quoteLines: number[];
  problems: string[];
}

interface ParsedQuestion {
  id: string;
  searched: string[];
  problems: string[];
}

interface ParsedInterpretation {
  claims: ParsedClaim[];
  questions: ParsedQuestion[];
}

interface CheckedQuote extends QuotedPassage {
  found: boolean;
}

interface CheckedClaim {
  number: number;
  superseded: boolean;
  preGate: boolean;
  quotes: CheckedQuote[];
}

interface ClaimQuoteCheckResult {
  claims: CheckedClaim[];
  questions: { id: string; searched: string[] }[];
  refusals: string[];
}

const QUESTION_START = /^Q(\d+)\.[ \t]+\S/;
const SUBHEADING = /^#{3,}\s/;
const QUOTE_LINE = /^\s*>\s?(.*)$/;
const SOURCE_LINE = /^\s*Source:\s*(.+?)\s*$/;
const SEARCHED_LINE = /^\s*Searched:\s*(.+?)\s*$/;

const FORMAT_HINT =
  'Write the exact source text as `> ` lines under the claim, followed by ' +
  '`Source: <file> §"<heading or citation prefix>"` for a Markdown source or `Source: <file>:<line>-<line>` for code.';

type Item = { kind: 'claim'; claim: ParsedClaim } | { kind: 'question'; question: ParsedQuestion };

interface ParseState {
  result: ParsedInterpretation;
  current: Item | undefined;
  pendingQuote: { text: string; line: number }[];
}

function label(item: Item): string {
  return item.kind === 'claim' ? `Claim ${item.claim.number}` : item.question.id;
}

function problemsOf(item: Item): string[] {
  return item.kind === 'claim' ? item.claim.problems : item.question.problems;
}

function closePendingQuote(state: ParseState): void {
  if (state.current && state.pendingQuote.length > 0) {
    problemsOf(state.current).push(
      `${label(state.current)}: a quoted passage is not followed by a \`Source:\` line. ${FORMAT_HINT}`,
    );
  }
  state.pendingQuote = [];
}

function startItem(state: ParseState, line: InterpretationLine): boolean {
  const boundary = itemBoundary(line);
  if (boundary === undefined) return false;
  closePendingQuote(state);
  state.current = undefined;
  if (boundary.kind === 'claim') {
    const claim: ParsedClaim = { number: boundary.number, lines: [line.text], quotes: [], quoteLines: [], problems: [] };
    state.result.claims.push(claim);
    state.current = { kind: 'claim', claim };
  } else if (boundary.kind === 'question') {
    const question: ParsedQuestion = { id: boundary.id, searched: [], problems: [] };
    state.result.questions.push(question);
    state.current = { kind: 'question', question };
  }
  return true;
}

type ItemBoundary = { kind: 'claim'; number: number } | { kind: 'question'; id: string } | { kind: 'end' };

function itemBoundary(line: InterpretationLine): ItemBoundary | undefined {
  if (line.claim !== undefined) return { kind: 'claim', number: line.claim };
  const questionMatch = QUESTION_START.exec(line.text);
  if (questionMatch) return { kind: 'question', id: `Q${questionMatch[1]}` };
  if (line.placeholder || SUBHEADING.test(line.text)) return { kind: 'end' };
  return undefined;
}

export function interpretationTextInForce(chunkText: string): string | undefined {
  const lines = interpretationLines(chunkText);
  if (lines === undefined) return undefined;
  const superseded = new Set(parseSupersededClaims(chunkText));
  let retired = false;
  const kept: string[] = [];
  for (const line of lines) {
    const boundary = itemBoundary(line);
    if (boundary !== undefined) retired = boundary.kind === 'claim' && superseded.has(boundary.number);
    if (!retired) kept.push(line.text);
  }
  return kept.join('\n');
}

function takeSource(state: ParseState, item: Item, source: string): void {
  if (item.kind === 'claim' && state.pendingQuote.length > 0) {
    const quote = normalize(state.pendingQuote.map((l) => l.text).join('\n'));
    item.claim.quotes.push({ quote, source });
    item.claim.quoteLines.push(...state.pendingQuote.map((l) => l.line));
  } else {
    problemsOf(item).push(`${label(item)}: a \`Source:\` line has no quoted passage above it. ${FORMAT_HINT}`);
  }
  state.pendingQuote = [];
}

function continueItem(state: ParseState, item: Item, interpretationLine: InterpretationLine): void {
  const line = interpretationLine.text;
  if (item.kind === 'claim') item.claim.lines.push(line);
  const quoteMatch = QUOTE_LINE.exec(line);
  if (quoteMatch) {
    state.pendingQuote.push({ text: quoteMatch[1], line: interpretationLine.line });
    return;
  }
  const sourceMatch = SOURCE_LINE.exec(line);
  if (sourceMatch) {
    takeSource(state, item, sourceMatch[1]);
    return;
  }
  closePendingQuote(state);
  const searchedMatch = SEARCHED_LINE.exec(line);
  if (item.kind === 'question' && searchedMatch) item.question.searched.push(searchedMatch[1]);
}

export function parseInterpretationQuotes(chunkText: string): ParsedInterpretation | undefined {
  const lines = interpretationLines(chunkText);
  if (lines === undefined) return undefined;

  const state: ParseState = { result: { claims: [], questions: [] }, current: undefined, pendingQuote: [] };
  for (const line of lines) {
    if (startItem(state, line)) continue;
    if (state.current) continueItem(state, state.current, line);
  }
  closePendingQuote(state);
  return state.result;
}

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function claimTextHash(claim: ParsedClaim): string {
  return sha256Hex(normalize(claim.lines.join('\n')));
}

export function unquotedClaims(chunkText: string): Record<number, string> {
  const parsed = parseInterpretationQuotes(chunkText);
  if (!parsed) return {};
  const superseded = new Set(parseSupersededClaims(chunkText));
  return Object.fromEntries(
    parsed.claims
      .filter((c) => !superseded.has(c.number) && c.quotes.length === 0)
      .map((c) => [c.number, claimTextHash(c)]),
  );
}

type Located = { ok: true; text: string } | { ok: false; problem: string };

const SOURCE_SPEC = /^`?([^`§]+?)`?\s*(?:§\s*"([^"]+)")?$/;

interface SourceSpec {
  spec: string;
  path: string;
  heading?: string;
  range?: LineRange;
  column?: number;
  commit?: string;
}

function parseSpec(spec: string): SourceSpec | undefined {
  const parsed = SOURCE_SPEC.exec(spec.trim());
  if (!parsed) return undefined;
  const { path, lines, column, commit } = splitLineLocation(parsed[1].trim());
  return { spec, path, heading: parsed[2], range: lines, column, commit };
}

const PATH_RULE =
  `A path is read from ${DESIGN_DIR}/ when it names a design record (rulebook/08-combat.md, ` +
  `chunks/<slug>/CHUNK.md, RULINGS.md) or climbs out of ${DESIGN_DIR}/ (../src/rules/game.ts), and ` +
  `from the project root otherwise (src/rules/game.ts), so a file of your own in ${DESIGN_DIR}/ is ` +
  `written ${DESIGN_DIR}/<name>.`;

const BOARDSMITH_REPOSITORY = /^boardsmith:/i;
const BOARDSMITH_QUALIFIER = /boardsmith:/i;

type SourceFile = { ok: true; text: string; shown: string } | { ok: false; problem: string };

interface ChunkSources {
  projectDir: string;
  slug: string;
  pin: (ref: string) => Promise<PinnedCommit>;
}

function chunkSources(projectDir: string, slug: string): ChunkSources {
  return { projectDir, slug, pin: chunkPins(projectDir, slug) };
}

async function readAtCommit(chunk: ChunkSources, source: SourceSpec, ref: string, shown: string): Promise<SourceFile> {
  if (installedBoardSmithPath(shown) !== undefined) {
    return {
      ok: false,
      problem:
        `"${source.spec}" reads the installed BoardSmith at a commit, but BoardSmith is not in this project's git. ` +
        'Cite BoardSmith as it is installed, with no @<commit>.',
    };
  }
  const pinned = await chunk.pin(ref);
  if (!pinned.ok) return { ok: false, problem: `"${source.spec}": ${pinned.problem}` };
  const text = await fileAtCommit(chunk.projectDir, pinned.commit.hash, shown);
  if (text === undefined) {
    return {
      ok: false,
      problem: `${shown} was not in git at ${commitName(pinned.commit)}, so "${source.spec}" names nothing. Pin a commit that has it.`,
    };
  }
  return { ok: true, text, shown: `${shown}@${ref}` };
}

async function readSourceFile(chunk: ChunkSources, source: SourceSpec): Promise<SourceFile> {
  const { projectDir } = chunk;
  const { path } = source;
  const shown = designRecordPath(projectDir, path);
  if (shown === undefined) {
    return {
      ok: false,
      problem: `"${path}" is outside this project. Copy or archive the source inside the project and cite it there.`,
    };
  }
  if (source.commit !== undefined) return readAtCommit(chunk, source, source.commit, shown);
  const text = await readIfExists(join(projectDir, shown), (p) => fs.readFile(p, 'utf8'));
  if (text === undefined) return { ok: false, problem: `there is no file at ${shown}. ${PATH_RULE}` };
  return { ok: true, text, shown };
}

function linesInRange(lines: string[], source: SourceSpec, range: LineRange, shown: string): Located {
  const [from, to] = range;
  switch (lineRangeProblem(range, lines.length)) {
    case 'invalid':
      return { ok: false, problem: `"${source.spec}" has an invalid line range. ${LINE_LOCATION_HINT}` };
    case 'past-end':
      return { ok: false, problem: `"${source.spec}" cites line ${to}, but ${shown} has ${lines.length} lines.` };
  }
  return { ok: true, text: lines.slice(from - 1, to).join('\n') };
}

function locateWithin(lines: string[], source: SourceSpec, shown: string): Located {
  if (source.column !== undefined) {
    return { ok: false, problem: `"${source.spec}" gives a column. A claim cites whole lines: ${LINE_LOCATION_HINT}` };
  }
  if (source.range && source.heading) {
    return { ok: false, problem: `"${source.spec}" gives both a heading and a line range. Give one.` };
  }
  if (source.range) return linesInRange(lines, source, source.range, shown);
  if (!source.heading) {
    return {
      ok: false,
      problem: `"${source.spec}" names a file but does not say where in the file. Add §"<heading>" or :<line>-<line>.`,
    };
  }
  if (!source.path.endsWith('.md')) {
    return {
      ok: false,
      problem: `${shown} is not a Markdown file, so it has no headings: cite it by line (${source.path}:N-M).`,
    };
  }
  return sectionUnder(lines, source.heading, shown);
}

async function locate(chunk: ChunkSources, spec: string): Promise<Located> {
  if (spec.trim() === '') return { ok: false, problem: `a location line is empty. ${FORMAT_HINT}` };
  const source = parseSpec(spec);
  if (!source) return { ok: false, problem: `"${spec}" is not a location. ${FORMAT_HINT}` };
  if (BOARDSMITH_REPOSITORY.test(source.path)) {
    const installed = spec.trim().replace(BOARDSMITH_QUALIFIER, `../${INSTALLED_BOARDSMITH_DIR}/`);
    return {
      ok: false,
      problem:
        `"${spec}" names a file in BoardSmith's repository, which this project does not have. ` +
        `BoardSmith's own source is cited from the installed package, as ${installed}, so it is ` +
        'read in the BoardSmith version this project uses.',
    };
  }
  const file = await readSourceFile(chunk, source);
  if (!file.ok) return file;
  return locateWithin(fileLines(file.text), source, file.shown);
}

// Sections as the sketch and parallel-check read them: headings, and citation prefixes named without their page.
function sectionUnder(lines: string[], heading: string, shown: string): Located {
  const sections = sliceSections(lines.join('\n'));
  const named = sectionsNamed(sections, heading);
  // One run of adjacent sections is one passage: a citation prefix under a heading of its own name is part of it.
  const matches = named.filter((section, i) => i === 0 || named[i - 1]!.to !== section.from - 1).length;
  if (matches === 0) {
    const available = [...new Set(sections.map((section) => section.name).filter((name) => name !== ''))].map((name) => `"${name}"`).join(', ') || 'none';
    return { ok: false, problem: `${shown} has no heading or citation prefix "${heading}". Its sections are: ${available}.` };
  }
  if (matches > 1) {
    return {
      ok: false,
      problem: `${shown} has ${matches} sections named "${heading}". Cite the passage by line range instead.`,
    };
  }
  return { ok: true, text: lines.slice(named[0].from - 1, named[named.length - 1].to).join('\n') };
}

function shownChunkPath(slug: string): string {
  return `${DESIGN_DIR}/${relChunkMdPath(slug)}`;
}

const REPLACED_BY_CHUNK =
  ' If this chunk replaced the quoted text, pin the location to the commit of the chunk that still ' +
  'has it, its base commit or one of its own (../src/rules/game.ts@<commit>:120-135).';

async function pinnedLocationOf(chunk: ChunkSources, passage: QuotedPassage): Promise<string | undefined> {
  const source = parseSpec(passage.source);
  if (!source?.range || source.commit !== undefined) return undefined;
  const shown = designRecordPath(chunk.projectDir, source.path);
  if (shown === undefined || installedBoardSmithPath(shown) !== undefined) return undefined;
  const commit = await commitWithQuote(chunk, shown, source.range, passage.quote);
  if (commit === undefined) return undefined;
  const [from, to] = source.range;
  return `${source.path}@${commit.hash.slice(0, 10)}:${from === to ? from : `${from}-${to}`} (${commit.label})`;
}

async function commitWithQuote(
  chunk: ChunkSources,
  shown: string,
  [from, to]: LineRange,
  quote: string,
): Promise<ChunkCommit | undefined> {
  let history: ChunkCommit[];
  try {
    history = await chunkHistory(chunk.projectDir, chunk.slug);
  } catch {
    return undefined;
  }
  for (const commit of history) {
    const text = await fileAtCommit(chunk.projectDir, commit.hash, shown);
    if (text !== undefined && normalize(fileLines(text).slice(from - 1, to).join('\n')).includes(quote)) return commit;
  }
  return undefined;
}

function replacedHint(pinned: string | undefined, source: string): string {
  if (pinned !== undefined) return ` This chunk's history has it at ${pinned}: if the chunk replaced it, cite that.`;
  return parseSpec(source)?.commit === undefined ? REPLACED_BY_CHUNK : '';
}

async function checkPassage(
  chunk: ChunkSources,
  claimNumber: number,
  passage: QuotedPassage,
  refusals: string[],
): Promise<CheckedQuote> {
  const short = shortQuoteProblem(passage.quote);
  if (short !== undefined) {
    refusals.push(
      `Claim ${claimNumber}: the quote "${passage.quote}" above Source: ${passage.source} ${short}. ` +
        'Copy the whole sentence or line the claim rests on.',
    );
    return { ...passage, found: false };
  }
  const located = await locate(chunk, passage.source);
  if (!located.ok) {
    refusals.push(`Claim ${claimNumber}: ${located.problem}`);
    return { ...passage, found: false };
  }
  const found = normalize(located.text).includes(passage.quote);
  if (!found) {
    refusals.push(
      `Claim ${claimNumber}: the quote "${passage.quote}" was not found at ${passage.source}. ` +
        'Re-open that location and copy the text exactly, correct the location, or, if the source ' +
        'does not say this, rewrite the claim as an open question for the designer.' +
        replacedHint(await pinnedLocationOf(chunk, passage), passage.source),
    );
  }
  return { ...passage, found };
}

interface PreGateClaims {
  recorded: Record<number, string>;
  offer: boolean;
}

function noQuoteRefusal(claim: ParsedClaim, preGate: PreGateClaims): string {
  const recordedHash = preGate.recorded[claim.number];
  if (recordedHash !== undefined) {
    return (
      `Claim ${claim.number} changed since the gate transition recorded it without a quote ` +
      `(design/${GATE_TRANSITION_MD}), so it now needs one. ${FORMAT_HINT}`
    );
  }
  const offer = preGate.offer
    ? ' This chunk is verified: if its claims were written before claims carried quotes, the ' +
      'designer records them once for the whole project with ' +
      '`npx --no-install boardsmith-pipeline chunk-gate-transition --by "<designer>"`, after which only a claim added or ' +
      'changed needs a quote.'
    : '';
  return (
    `Claim ${claim.number} has no quoted passage. ${FORMAT_HINT} If no source text backs it, it is ` +
    'not a claim: rewrite it as an open question (`Q1. **...**`) with `Searched:` lines naming where ' +
    `you looked, and the ask step puts it to the designer.${offer}`
  );
}

async function checkClaim(
  chunk: ChunkSources,
  claim: ParsedClaim,
  superseded: boolean,
  preGate: PreGateClaims,
  refusals: string[],
): Promise<CheckedClaim> {
  const checked: CheckedClaim = { number: claim.number, superseded, preGate: false, quotes: [] };
  if (superseded) return checked;
  if (claim.quotes.length === 0 && preGate.recorded[claim.number] === claimTextHash(claim)) {
    return { ...checked, preGate: true };
  }
  refusals.push(...claim.problems);
  if (claim.quotes.length === 0 && claim.problems.length === 0) {
    refusals.push(noQuoteRefusal(claim, preGate));
  }
  for (const passage of claim.quotes) {
    checked.quotes.push(await checkPassage(chunk, claim.number, passage, refusals));
  }
  return checked;
}

async function checkQuestion(chunk: ChunkSources, question: ParsedQuestion, refusals: string[]): Promise<void> {
  refusals.push(...question.problems);
  if (question.searched.length === 0) {
    refusals.push(
      `${question.id} does not show where it looked. Add a \`Searched: <file> §"<heading>"\` or ` +
        '`Searched: <file>:<line>-<line>` line for every place the source was checked.',
    );
  }
  for (const spec of question.searched) {
    const located = await locate(chunk, spec);
    if (!located.ok) refusals.push(`${question.id}: ${located.problem}`);
  }
}

function emptyInterpretationRefusal(slug: string, parsed: ParsedInterpretation | undefined): string | undefined {
  const shownChunk = shownChunkPath(slug);
  if (parsed === undefined) {
    return `${shownChunk} has no "## Interpretation" section. The investigate step writes it.`;
  }
  if (parsed.claims.length === 0 && parsed.questions.length === 0) {
    return (
      `${shownChunk}'s "## Interpretation" has no claims and no open questions. Each claim is ` +
      'a line starting with its number (`1. `), each open question a line starting `Q1. `.'
    );
  }
  return undefined;
}

export async function checkClaimQuotes(projectDir: string, slug: string): Promise<ClaimQuoteCheckResult> {
  const chunkText = await fs.readFile(chunkMdPath(projectDir, slug), 'utf8');
  const parsed = parseInterpretationQuotes(chunkText);
  const empty = emptyInterpretationRefusal(slug, parsed);
  if (empty !== undefined || parsed === undefined) {
    return { claims: [], questions: [], refusals: empty === undefined ? [] : [empty] };
  }

  const transition = await readGateTransition(projectDir);
  const preGate: PreGateClaims = {
    recorded: transition?.claims[slug] ?? {},
    offer: transition === undefined && /^Status:[ \t]*verified/m.test(chunkText),
  };
  const superseded = new Set(parseSupersededClaims(chunkText));
  const refusals: string[] = [];
  const claims: CheckedClaim[] = [];
  const chunk = chunkSources(projectDir, slug);
  for (const claim of parsed.claims) {
    claims.push(await checkClaim(chunk, claim, superseded.has(claim.number), preGate, refusals));
  }
  for (const question of parsed.questions) {
    await checkQuestion(chunk, question, refusals);
  }
  return {
    claims,
    questions: parsed.questions.map((q) => ({ id: q.id, searched: q.searched })),
    refusals,
  };
}

function passLine(shownChunk: string, result: ClaimQuoteCheckResult): string {
  const live = result.claims.filter((c) => !c.superseded).length;
  const preGate = result.claims.filter((c) => c.preGate).length;
  const preGateNote = preGate
    ? ` ${preGate} of them recorded without a quote by the gate transition and unchanged since;`
    : '';
  return (
    `✓ ${shownChunk}: ${live} claim(s), every quote found at its source;${preGateNote} ` +
    `${result.questions.length} open question(s) for the ask step.`
  );
}

// --json leaves out the claims' own text on purpose, so the fidelity lens re-reads the source rather than the interpretation.
export async function claimQuoteCheckCommand(
  slug: string,
  options: { project?: string; json?: boolean } = {},
): Promise<void> {
  const projectDir = projectDirOption(options.project);
  try {
    assertBareName(
      '<slug>',
      slug,
      'Pass the slug of a chunk in this project, which is the name of a directory under design/chunks/ holding a CHUNK.md.',
    );
  } catch (error) {
    console.error(styleText('red', (error as Error).message));
    process.exitCode = 1;
    return;
  }

  const shownChunk = shownChunkPath(slug);
  if ((await readIfExists(chunkMdPath(projectDir, slug), (p) => fs.stat(p))) === undefined) {
    console.error(
      styleText('red', `No CHUNK.md at ${shownChunk}. Check the slug, or pass --project <dir> for a different project.`),
    );
    process.exitCode = 1;
    return;
  }

  const result = await checkClaimQuotes(projectDir, slug);
  const ok = result.refusals.length === 0;

  if (options.json) {
    console.log(JSON.stringify({ slug, ok, ...result }, null, 2));
  } else if (ok) {
    console.log(styleText('green', passLine(shownChunk, result)));
  }

  if (!ok) {
    if (!options.json) {
      console.error(styleText('red', `${shownChunk}: ${result.refusals.length} claim problem(s):`));
      for (const refusal of result.refusals) console.error(`  • ${refusal}`);
    }
    process.exitCode = 1;
  }
}

// Quote lines are the source's own text, so they are blanked to keep ledger-check from reading a path in them as cited evidence (#1687).
export function withoutQuotedPassages(chunkText: string): string {
  const superseded = new Set(parseSupersededClaims(chunkText));
  const quoted = new Set(
    (parseInterpretationQuotes(chunkText)?.claims ?? [])
      .filter((c) => !superseded.has(c.number))
      .flatMap((c) => c.quoteLines),
  );
  return chunkText
    .split('\n')
    .map((text, index) => (quoted.has(index + 1) ? '' : text))
    .join('\n');
}
