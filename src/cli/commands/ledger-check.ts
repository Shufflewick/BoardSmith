// Read-only. These rules run as code because a real run broke every one its templates stated in prose (sotf#32).

import { promises as fs } from 'node:fs';
import { blameHeader, gitNames, gitOutput as git, gitSucceeds, isGitRepo, requireGitRepo } from '../lib/git-output.js';
import { join as pathJoin, resolve as pathResolve } from 'node:path';
import { posixRelative } from '../lib/posix-path.js';
import {
  CROSS_CHUNK_MD,
  DECISIONS_MD,
  DESIGN_DIR,
  FILINGS_MD,
  QUESTIONS_MD,
  RULINGS_MD,
  RUN_LOG_DIR,
  RUN_MD,
  CHUNKS_DIR,
  CHUNK_MD,
  chunkSlugs,
  designPath,
  INSTALLED_BOARDSMITH_DIR,
  designRecordPath,
  installedBoardSmithPath,
  relChunkMdPath,
} from '../lib/project-paths.js';
import { CHUNK_EVIDENCE_DIR, citedEvidencePaths } from '../lib/cited-evidence.js';
import { withoutQuotedPassages } from './claim-quotes.js';
import { withoutVerifiedAgainst } from './chunk-provenance.js';
import { type ChunkCommit, type PinnedCommit, chunkPins, commitName } from '../lib/chunk-commits.js';
import { LINE_LOCATION_HINT, type LineRange, fileLines, lineRangeProblem } from '../lib/line-location.js';
import {
  type EntryField,
  type LedgerEntry,
  bodyFields,
  entryField,
  parseLedgerEntries,
  supersessionPatterns,
} from '../lib/ledger-entries.js';
import { NUMBERED_LEDGER_SPECS, provisionalHeadings, provisionalReferences } from '../lib/ledger-allocation.js';
import { checkCrossChunkLedger } from './cross-chunk.js';
import { type VerifyLookup, type VerifyOnFile, checkRunLogRoles, reviewRoundVerifies, runLogEntries } from '../lib/run-log-roles.js';
import { readVerifyResult, verifyResultPath, verifyResultsDir } from '../lib/verify-result.js';
import { isFile, readListedText } from '../lib/read-if-exists.js';
import { readProjectConfig } from '../lib/agent-roles.js';
import { projectDirOption } from '../lib/user-path.js';

export type LedgerFindingKind =
  | 'duplicate-number'
  | 'superseded-without-pointer'
  | 'supersession-target-missing'
  | 'filing-status-conflict'
  | 'filing-status-invalid'
  | 'run-timestamp'
  | 'run-log-misplaced'
  | 'run-log-shared'
  | 'run-role'
  | 'review-round'
  | 'cross-chunk-unreviewed'
  | 'provisional-on-main-line'
  | 'evidence-not-committed'
  | 'cited-lines-missing';

export interface LedgerFinding {
  ledger: string;
  outsideDesign?: boolean;
  entry: string;
  kind: LedgerFindingKind;
  detail: string;
}

export interface LedgerCheckResult {
  checked: string[];
  absent: string[];
  findings: LedgerFinding[];
}

const NUMBERED_LEDGERS = [
  { file: RULINGS_MD, kind: 'Ruling' },
  { file: DECISIONS_MD, kind: 'Decision' },
  { file: FILINGS_MD, kind: 'Filing' },
  { file: QUESTIONS_MD, kind: 'Question' },
] as const;

function groupById(entries: LedgerEntry[]): Map<string, LedgerEntry[]> {
  const byId = new Map<string, LedgerEntry[]>();
  for (const entry of entries) {
    const list = byId.get(entry.id) ?? [];
    list.push(entry);
    byId.set(entry.id, list);
  }
  return byId;
}

function duplicateFindings(byId: Map<string, LedgerEntry[]>, kind: string, ledger: string): LedgerFinding[] {
  const findings: LedgerFinding[] = [];
  for (const [id, list] of byId) {
    if (list.length < 2) continue;
    const lines = list.map((e) => e.line);
    const remedy = id.startsWith('@')
      ? `A provisional id is allocated one real number at merge, so the entries under it would be merged ` +
        `into one citation. Give the later one the next unused provisional id for this chunk.`
      : `A citation of "${kind} ${id}" now means two things. Keep the first, give the later one the next ` +
        `unused number, and update every citation that meant it.`;
    findings.push({
      ledger,
      entry: `${kind} ${id}`,
      kind: 'duplicate-number',
      detail:
        `${kind} ${id} is used ${list.length} times, at lines ${lines.slice(0, -1).join(', ')} and ` +
        `${lines[lines.length - 1]}. ${remedy}`,
    });
  }
  return findings;
}

function allMatches(pattern: RegExp, text: string): string[] {
  return [...text.matchAll(new RegExp(pattern.source, 'gi'))].map((m) => m[1]);
}

interface Supersession {
  kind: string;
  ledger: string;
  byId: Map<string, LedgerEntry[]>;
  supersedes: RegExp;
  supersededBy: RegExp;
}

function forwardSupersessionFindings(entry: LedgerEntry, s: Supersession): LedgerFinding[] {
  const { kind, ledger, byId } = s;
  const findings: LedgerFinding[] = [];
  for (const target of allMatches(s.supersedes, entry.body)) {
    const targets = byId.get(target);
    if (!targets) {
      findings.push({
        ledger,
        entry: `${kind} ${entry.id}`,
        kind: 'supersession-target-missing',
        detail:
          `${kind} ${entry.id} (line ${entry.line}) says it supersedes ${kind} ${target}, ` +
          `but there is no ${kind} ${target}. Correct the number it names.`,
      });
      continue;
    }
    const unmarked = targets.filter((old) => !allMatches(s.supersededBy, old.body).includes(entry.id));
    for (const old of unmarked) {
      findings.push({
        ledger,
        entry: `${kind} ${target}`,
        kind: 'superseded-without-pointer',
        detail:
          `${kind} ${entry.id} (line ${entry.line}) supersedes ${kind} ${target}, but ` +
          `${kind} ${target} (line ${old.line}) does not say so, so anyone reading it still ` +
          `takes it as current. Add the line "- Superseded by: ${kind} ${entry.id}" to ` +
          `${kind} ${target}.`,
      });
    }
  }
  return findings;
}

function pointerFindings(entry: LedgerEntry, s: Supersession): LedgerFinding[] {
  const { kind, ledger, byId } = s;
  return allMatches(s.supersededBy, entry.body)
    .filter((pointer) => !byId.has(pointer))
    .map((pointer) => ({
      ledger,
      entry: `${kind} ${entry.id}`,
      kind: 'supersession-target-missing' as const,
      detail:
        `${kind} ${entry.id} (line ${entry.line}) says it is superseded by ${kind} ${pointer}, ` +
        `but there is no ${kind} ${pointer}. Correct the number, or add the superseding entry.`,
    }));
}

export function checkNumberedLedger(text: string, kind: string, ledger: string): LedgerFinding[] {
  const entries = parseLedgerEntries(text, kind);
  const byId = groupById(entries);
  const supersession: Supersession = { kind, ledger, byId, ...supersessionPatterns(kind) };
  return [
    ...duplicateFindings(byId, kind, ledger),
    ...entries.flatMap((entry) => [
      ...forwardSupersessionFindings(entry, supersession),
      ...pointerFindings(entry, supersession),
    ]),
  ];
}

type Reported = 'recorded' | 'posted' | 'posted-by-designer' | 'declined';
const REPORTED_VALUE = /^(recorded|posted-by-designer|posted|declined)\b/i;
const STATUS_BANNER = /^[\s>*_#-]*(POSTED|RECORDED|DECLINED)\b/;
const URL = /https?:\/\//;
const STATUSES = 'recorded, posted, posted-by-designer or declined';

function isPosted(value: Reported): boolean {
  return value === 'posted' || value === 'posted-by-designer';
}

type Problem = { kind: LedgerFindingKind; detail: string };

function reportedStatus(body: string, where: string): Reported | Problem {
  const raw = bodyFields(body, 'Reported');
  if (raw.length === 0) {
    return { kind: 'filing-status-invalid', detail: `${where} has no "- Reported:" field. Add one: ${STATUSES}.` };
  }
  const unknown = raw.find((v) => !REPORTED_VALUE.test(v));
  if (unknown !== undefined) {
    return {
      kind: 'filing-status-invalid',
      detail: `${where} has "Reported: ${unknown}", which is not a status. Use ${STATUSES}.`,
    };
  }
  const distinct = [...new Set(raw.map((v) => REPORTED_VALUE.exec(v)![1].toLowerCase() as Reported))];
  if (distinct.length > 1) {
    return {
      kind: 'filing-status-conflict',
      detail:
        `${where} has ${raw.length} "Reported:" fields that disagree (${distinct.join(', ')}). ` +
        `Keep one field, holding the status that is true now.`,
    };
  }
  return distinct[0];
}

function issueProblem(body: string, where: string, status: Reported): Problem | undefined {
  const issues = bodyFields(body, 'Issue');
  if (issues.length !== 1) {
    return {
      kind: 'filing-status-invalid',
      detail: `${where} has ${issues.length} "- Issue:" fields; it needs exactly one: the issue URL, or "n/a — not posted".`,
    };
  }
  const hasUrl = URL.test(issues[0]);
  if (isPosted(status) && !hasUrl) {
    return {
      kind: 'filing-status-conflict',
      detail:
        `${where} says "Reported: ${status}" but its Issue field holds no URL. Put the issue URL in ` +
        `"- Issue:", or set Reported back to recorded if it was never posted.`,
    };
  }
  if (!isPosted(status) && hasUrl) {
    return {
      kind: 'filing-status-conflict',
      detail:
        `${where} says "Reported: ${status}" but its Issue field holds a URL. If it was posted, set ` +
        `"- Reported: posted"; if not, set "- Issue: n/a — not posted".`,
    };
  }
  return undefined;
}

function bannerProblems(body: string, where: string, status: Reported): Problem[] {
  return body
    .split('\n')
    .filter((line) => !/^\s*-\s*Reported:/.test(line))
    .filter((line) => {
      const banner = STATUS_BANNER.exec(line)?.[1].toLowerCase();
      if (!banner) return false;
      return banner === 'posted' ? !isPosted(status) : banner !== status;
    })
    .map((line) => ({
      kind: 'filing-status-conflict' as const,
      detail:
        `${where} carries the line "${line.trim()}" but its field says "Reported: ${status}". ` +
        `The fields are what every reader acts on: make "- Reported:" and "- Issue:" true, and ` +
        `remove the line that contradicts them.`,
    }));
}

function filingProblems(entry: LedgerEntry): Problem[] {
  const where = `Filing ${entry.id} (line ${entry.line})`;
  const status = reportedStatus(entry.body, where);
  if (typeof status !== 'string') return [status];
  const issue = issueProblem(entry.body, where, status);
  if (issue) return [issue];
  return bannerProblems(entry.body, where, status);
}

export function checkFilingStatus(text: string): LedgerFinding[] {
  return parseLedgerEntries(text, 'Filing').flatMap((entry) =>
    filingProblems(entry).map((p) => ({ ledger: FILINGS_MD, entry: `Filing ${entry.id}`, ...p })),
  );
}

const CLOCK_READ = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const CLOCK_COMMAND = '`date -u +%Y-%m-%dT%H:%M:%SZ`';

function isoOf(epochSeconds: number): string {
  return new Date(epochSeconds * 1000).toISOString().replace(/\.000Z$/, 'Z');
}

interface Clock {
  commitTimeOfLine: (line: number) => number | null;
  nowSeconds: number;
}

function readClock(name: string, field: string, f: EntryField, clock: Clock, out: string[]): number | undefined {
  if (!CLOCK_READ.test(f.value)) {
    out.push(
      `${name} "${field}: ${f.value}" (line ${f.line}) is not a clock read. Run ${CLOCK_COMMAND} ` +
        `and write exactly what it prints; never type or estimate a time.`,
    );
    return undefined;
  }
  const at = Date.parse(f.value) / 1000;
  const bound = clock.commitTimeOfLine(f.line);
  if (bound === null && at > clock.nowSeconds) {
    out.push(`${name} "${field}: ${f.value}" (line ${f.line}) is in the future. Replace it with a real ${CLOCK_COMMAND} read.`);
  } else if (bound !== null && at > bound) {
    out.push(
      `${name} ${field} ${f.value} (line ${f.line}) is later than the commit that recorded it ` +
        `(${isoOf(bound)}), so it was not read from the clock when it was written. Replace it ` +
        `with the time it actually happened, from ${CLOCK_COMMAND} or the git history.`,
    );
  }
  return at;
}

function pendingMismatch(name: string, outcome: string | undefined, finished: EntryField): string | undefined {
  const outcomePending = outcome === 'pending';
  const finishPending = finished.value === 'pending';
  if (outcomePending && !finishPending) {
    return (
      `${name} has "Outcome: pending" but "Finished at: ${finished.value}" (line ${finished.line}). ` +
      `A dispatch that has not returned has "Finished at: pending"; fill both when it returns.`
    );
  }
  if (!outcomePending && finishPending) {
    return (
      `${name} has "Outcome: ${outcome ?? '(missing)'}" but "Finished at: pending" (line ${finished.line}). ` +
      `Run ${CLOCK_COMMAND} when the dispatch returns and write that.`
    );
  }
  return undefined;
}

function finishProblems(
  name: string,
  entry: LedgerEntry,
  dispatched: { field: EntryField; at: number } | undefined,
  clock: Clock,
  out: string[],
): void {
  const finished = entryField(entry, 'Finished at');
  if (!finished) {
    out.push(
      `${name} (line ${entry.line}) has no "- Finished at:" field. Add "- Finished at: pending" ` +
        `while it runs, and a ${CLOCK_COMMAND} read once it returns.`,
    );
    return;
  }
  const outcome = entryField(entry, 'Outcome')?.value.split(/\s/)[0];
  const mismatch = pendingMismatch(name, outcome, finished);
  if (mismatch) {
    out.push(mismatch);
    return;
  }
  if (outcome === 'pending') return;
  const at = readClock(name, 'Finished at', finished, clock, out);
  if (at !== undefined && dispatched && at < dispatched.at) {
    out.push(
      `${name} Finished at ${finished.value} is earlier than its Dispatched at ` +
        `${dispatched.field.value}. A dispatch cannot return before it was sent; replace the ` +
        `finish time with the real one.`,
    );
  }
}

function dispatchProblems(
  name: string,
  entry: LedgerEntry,
  clock: Clock,
  out: string[],
): { field: EntryField; at: number } | undefined {
  const field = entryField(entry, 'Dispatched at');
  if (!field) {
    out.push(`${name} (line ${entry.line}) has no "- Dispatched at:" field. Add the ${CLOCK_COMMAND} read taken before it was launched.`);
    return undefined;
  }
  const at = readClock(name, 'Dispatched at', field, clock, out);
  return at === undefined ? undefined : { field, at };
}

export function checkRunLog(
  text: string,
  ledger: string,
  commitTimeOfLine: (line: number) => number | null,
  nowSeconds: number,
  verifyOnFile: VerifyLookup,
  projectConfig: Record<string, unknown>,
  answeredQuestions?: ReadonlySet<string>,
): LedgerFinding[] {
  const entries = runLogEntries(text).filter((e) => e.kind === 'Dispatch');
  const findings = duplicateFindings(groupById(entries), 'Dispatch', ledger);
  const clock: Clock = { commitTimeOfLine, nowSeconds };
  let previous: { id: string; at: number } | undefined;

  for (const entry of entries) {
    const name = `Dispatch ${entry.id}`;
    const out: string[] = [];
    const dispatched = dispatchProblems(name, entry, clock, out);
    if (dispatched && previous && dispatched.at < previous.at) {
      out.push(
        `${name} Dispatched at ${dispatched.field.value} is earlier than Dispatch ${previous.id}, ` +
          `which was logged before it. The log is append-only, so dispatch times only move forward.`,
      );
    }
    if (dispatched) previous = { id: entry.id, at: dispatched.at };
    finishProblems(name, entry, dispatched, clock, out);
    findings.push(...out.map((detail) => ({ ledger, entry: name, kind: 'run-timestamp' as const, detail })));
  }
  findings.push(...checkRunLogRoles(text, verifyOnFile, projectConfig, commitTimeOfLine, answeredQuestions).map((f) => ({ ledger, ...f })));
  return findings;
}

export function describeFinding(f: LedgerFinding): string {
  return `${f.outsideDesign ? f.ledger : `${DESIGN_DIR}/${f.ledger}`}, ${f.entry}: ${f.detail}`;
}

async function isMainCheckout(projectDir: string): Promise<boolean> {
  const [gitDir, commonDir] = (await git(projectDir, ['rev-parse', '--git-dir', '--git-common-dir'])).trim().split('\n');
  return pathResolve(projectDir, gitDir) === pathResolve(projectDir, commonDir);
}

// A provisional id in the main checkout means a branch skipped chunk-merge's allocation, or a citation escaped its rewrite (#446).
async function provisionalOnMainLine(projectDir: string): Promise<LedgerFinding[]> {
  const headed: LedgerFinding[] = [];
  for (const spec of NUMBERED_LEDGER_SPECS) {
    const text = await readLedger(projectDir, spec.file);
    for (const id of text === undefined ? [] : provisionalHeadings(text, spec)) {
      headed.push({
        ledger: spec.file,
        entry: id,
        kind: 'provisional-on-main-line',
        detail:
          `${id} is a provisional id, which only a chunk's own worktree may hold; it reached the main ` +
          `checkout without \`npx --no-install boardsmith-pipeline chunk-merge\`, so no real number was allocated and the ` +
          `combined tree was never checked. Give it the next unused number, update every citation of ` +
          `it, and run \`npx --no-install boardsmith-pipeline ledger-check\` and \`npx --no-install boardsmith-pipeline constraint-check\` on this tree.`,
      });
    }
  }
  if (!(await isGitRepo(projectDir))) {
    if (headed.length) await requireLedgerGitRepo(projectDir, 'tells a chunk worktree, where provisional ids belong, from the main checkout');
    return [];
  }
  if (!(await isMainCheckout(projectDir))) return [];
  return [...headed, ...(await provisionalCitedOnMainLine(projectDir, headed))];
}

async function provisionalCitedOnMainLine(projectDir: string, headed: LedgerFinding[]): Promise<LedgerFinding[]> {
  const design = `${DESIGN_DIR}/`;
  const already = new Set(headed.map((f) => `${design}${f.ledger}\0${f.entry}`));
  const files = await gitNames(projectDir, ['ls-files', '--cached', '--others', '--exclude-standard']);
  const found: LedgerFinding[] = [];
  for (const file of [...new Set(files)].sort()) {
    const text = await readListedText(pathJoin(projectDir, file));
    if (text === undefined) continue;
    for (const id of provisionalReferences(file, text)) {
      if (already.has(`${file}\0${id}`)) continue;
      const inDesign = file.startsWith(design);
      found.push({
        ledger: inDesign ? file.slice(design.length) : file,
        ...(inDesign ? {} : { outsideDesign: true }),
        entry: id,
        kind: 'provisional-on-main-line',
        detail:
          `${file} cites ${id}, a provisional id, which only a chunk's own worktree may hold; it reached ` +
          `the main checkout without \`npx --no-install boardsmith-pipeline chunk-merge\`, so it names no real entry. Replace it ` +
          `with the real number its entry was given (the merge commit that allocated it says which), ` +
          `then run \`npx --no-install boardsmith-pipeline ledger-check\` again.`,
      });
    }
  }
  return found;
}

// A dispatch entry in RUN.md is a log two parallel chunks would both append to, which gave sotf conflicting times (#294).
function misplacedRunLog(text: string): LedgerFinding[] {
  const entries = parseLedgerEntries(text, 'Dispatch');
  if (entries.length === 0) return [];
  return [
    {
      ledger: RUN_MD,
      entry: `Dispatch ${entries[0].id}`,
      kind: 'run-log-misplaced',
      detail:
        `RUN.md holds ${entries.length} dispatch entr${entries.length === 1 ? 'y' : 'ies'}, starting at ` +
        `line ${entries[0].line}. Each chunk's dispatches belong in its own ` +
        `${DESIGN_DIR}/${RUN_LOG_DIR}/<slug>.md, so chunks built at the same time never write one ` +
        `file. Move each entry into the file for the chunk it dispatched, numbered from 1 there.`,
    },
  ];
}

export async function verifyResultsOnFile(projectDir: string, commits: string[]): Promise<VerifyLookup> {
  let names: string[];
  try {
    names = (await fs.readdir(verifyResultsDir(projectDir))).filter((n) => /^[0-9a-f]{40,64}\.json$/.test(n));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return () => undefined;
    throw err;
  }
  const found = new Map<string, VerifyOnFile>();
  for (const commit of new Set(commits)) {
    const matches = names.filter((n) => n.startsWith(commit)).map((n) => n.slice(0, -'.json'.length));
    if (matches.length > 1) {
      found.set(commit, { ambiguous: matches });
      continue;
    }
    if (matches.length === 0) continue;
    const result = await readVerifyResult(projectDir, matches[0]);
    if (result !== undefined) {
      found.set(commit, { file: posixRelative(projectDir, verifyResultPath(projectDir, matches[0])), result });
    }
  }
  return (commit) => found.get(commit);
}

const SKILL_RUN_LOGS = ['ingest-rules', 'verify-game'];

function sharedRunLogs(slugs: string[]): LedgerFinding[] {
  return slugs
    .filter((slug) => SKILL_RUN_LOGS.includes(slug))
    .map((slug) => ({
      ledger: `${RUN_LOG_DIR}/${slug}.md`,
      entry: `chunk ${slug}`,
      kind: 'run-log-shared' as const,
      detail:
        `Chunk "${slug}" has the name of a work package that is not a chunk: bs-${slug} keeps its own dispatches in ` +
        `${DESIGN_DIR}/${RUN_LOG_DIR}/${slug}.md, the file this chunk's run log would be. Rename the chunk: remove it ` +
        'and add it back under another slug with `bs-insert-chunk`, so each work package has a run log of its own.',
    }));
}

async function runLogFiles(projectDir: string): Promise<string[]> {
  try {
    const names = await fs.readdir(designPath(projectDir, RUN_LOG_DIR));
    return names.filter((n) => n.endsWith('.md')).sort().map((n) => `${RUN_LOG_DIR}/${n}`);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
}

function requireLedgerGitRepo(projectDir: string, why: string): Promise<void> {
  return requireGitRepo(
    projectDir,
    `ledger-check ${why}, so it needs the game's git history. Run it from inside the game ` +
      `project, or pass --project <dir>.`,
  );
}

async function trackedFiles(projectDir: string, relPaths: string[]): Promise<Set<string>> {
  if (relPaths.length === 0) return new Set();
  return new Set(await gitNames(projectDir, ['--literal-pathspecs', 'ls-files', '--', ...relPaths]));
}

interface LineCommit {
  sha: string;
  time: number;
  line: number;
  path: string;
}

async function lineCommits(projectDir: string, relPath: string): Promise<Array<LineCommit | null>> {
  const porcelain = await git(projectDir, ['blame', '--line-porcelain', '--', relPath]);
  const commits: Array<LineCommit | null> = [];
  let sha: string | null = null;
  let origLine = 0;
  let finalLine = 0;
  let time = 0;
  let path = '';
  for (const line of porcelain.split('\n')) {
    const header = blameHeader(line);
    if (header) {
      ({ commit: sha, origLine, line: finalLine } = header);
    } else if (line.startsWith('committer-time ')) {
      time = Number(line.slice('committer-time '.length));
    } else if (line.startsWith('filename ')) {
      path = line.slice('filename '.length);
    } else if (line.startsWith('\t')) {
      commits[finalLine] = sha === null ? null : { sha, time, line: origLine, path };
    }
  }
  return commits;
}

interface EvidenceSource {
  file: string;
  text: string;
}

type EvidenceProblem = 'outside' | 'missing' | 'ignored' | 'untracked' | 'not-in-boardsmith';

const SCRATCH_DIR = '.boardsmith/scratch/';
const CORRECT_IN_PLACE =
  'Correcting a cited file in place is allowed in every ledger, append-only ones included; the rest of the entry stays as written.';
const MOVE_TO_EVIDENCE =
  `Move it into ${CHUNK_EVIDENCE_DIR} for the chunk it proves, commit it, and cite that path.`;

function evidenceDetail(path: string, rel: string | undefined, problem: EvidenceProblem): string {
  switch (problem) {
    case 'outside':
      return `Cites ${path}, which is outside the project, so it is in no commit. ${MOVE_TO_EVIDENCE}`;
    case 'missing':
      return `Cites ${path}, which does not exist and was not in git when this line was committed. Commit the file it names, or correct the citation to the file that was really used. ${CORRECT_IN_PLACE}`;
    case 'ignored':
      return `Cites ${path}, which is gitignored, so it was never committed (${SCRATCH_DIR} is for throwaway scripts only). ${MOVE_TO_EVIDENCE}`;
    case 'untracked':
      return `Cites ${path}, which exists but is not in git. Run \`git add ${rel}\` and commit it.`;
    case 'not-in-boardsmith':
      return (
        `Cites ${path}, but the installed BoardSmith (${INSTALLED_BOARDSMITH_DIR}) has no ` +
        `${installedBoardSmithPath(rel ?? '')}. Correct the citation to the file as this project's ` +
        `BoardSmith has it, or run \`npm install\` if the package is missing. ${CORRECT_IN_PLACE}`
      );
  }
}

function isIgnored(projectDir: string, rel: string): Promise<boolean> {
  return gitSucceeds(projectDir, ['check-ignore', '-q', '--', rel]);
}

function trackedAt(projectDir: string, sha: string, rel: string): Promise<boolean> {
  return gitSucceeds(projectDir, ['cat-file', '-e', `${sha}:./${rel}`]);
}

async function lineHistory(projectDir: string, at: LineCommit): Promise<string[]> {
  const top = (await git(projectDir, ['rev-parse', '--show-cdup'])).trim() || '.';
  const log = await git(projectDir, ['-C', top, 'log', `-L${at.line},${at.line}:${at.path}`, '--format=%H', '--no-patch', at.sha]);
  return log.split('\n').filter(Boolean);
}

async function citedCommit(projectDir: string, rel: string, at: LineCommit | null): Promise<string | null> {
  if (at === null || (await trackedAt(projectDir, at.sha, rel))) return at?.sha ?? null;
  for (const sha of await lineHistory(projectDir, at)) {
    if (await trackedAt(projectDir, sha, rel)) return sha;
    if (await trackedAt(projectDir, `${sha}^`, rel)) return `${sha}^`;
  }
  return null;
}

// A file deleted later is fine: design records are append-only, so an entry citing it stays as written (#398, #1522).
async function problemOf(
  projectDir: string,
  rel: string | undefined,
  tracked: Set<string>,
  citedIn: () => Promise<string | null>,
): Promise<EvidenceProblem | undefined> {
  if (rel === undefined) return 'outside';
  if (installedBoardSmithPath(rel) !== undefined) {
    return (await isFile(pathJoin(projectDir, rel))) ? undefined : 'not-in-boardsmith';
  }
  if (!(await isFile(pathJoin(projectDir, rel)))) {
    return (await citedIn()) === null ? 'missing' : undefined;
  }
  if (tracked.has(rel)) return undefined;
  return (await isIgnored(projectDir, rel)) ? 'ignored' : 'untracked';
}

interface CitedCopy {
  key: string;
  text: () => Promise<string>;
  hasLines: (count: number) => string;
}

// A file of the installed BoardSmith is in no commit of the game, so it is read as installed, as claim-quote-check does (#432).
async function citedCopy(
  projectDir: string,
  rel: string,
  citedIn: () => Promise<string | null>,
  pinned: ChunkCommit | undefined,
): Promise<CitedCopy> {
  if (pinned !== undefined) {
    return {
      key: `${pinned.hash}:${rel}`,
      text: () => git(projectDir, ['show', `${pinned.hash}:./${rel}`]),
      hasLines: (n) => `${rel} had ${n} lines at ${commitName(pinned)}`,
    };
  }
  const now = { key: `:${rel}`, text: () => fs.readFile(pathJoin(projectDir, rel), 'utf-8') };
  const library = installedBoardSmithPath(rel);
  if (library !== undefined) return { ...now, hasLines: (n) => `the installed BoardSmith's ${library} has ${n} lines` };
  const sha = await citedIn();
  if (sha !== null) {
    return {
      key: `${sha}:${rel}`,
      text: () => git(projectDir, ['show', `${sha}:./${rel}`]),
      hasLines: (n) => `${rel} had ${n} lines when this line was committed`,
    };
  }
  return { ...now, hasLines: (n) => `${rel} has ${n} lines` };
}

async function citedLinesProblem(
  projectDir: string,
  written: string,
  rel: string,
  range: LineRange,
  citedIn: () => Promise<string | null>,
  lineCounts: Map<string, Promise<number>>,
  pinned: ChunkCommit | undefined,
): Promise<string | undefined> {
  const copy = await citedCopy(projectDir, rel, citedIn, pinned);
  if (!lineCounts.has(copy.key)) lineCounts.set(copy.key, copy.text().then((t) => fileLines(t).length));
  const count = await lineCounts.get(copy.key)!;
  switch (lineRangeProblem(range, count)) {
    case undefined:
      return undefined;
    case 'invalid':
      return `Cites ${written}, which is not a line range. ${LINE_LOCATION_HINT}`;
    case 'past-end':
      return (
        `Cites ${written}, line ${range[1]}, but ${copy.hasLines(count)}. ` +
        `Correct the citation to the lines that were meant. ${CORRECT_IN_PLACE}`
      );
  }
}

type Citation = ReturnType<typeof citedEvidencePaths>[number] & { file: string; rel: string | undefined };

const CHUNK_MD_FILE = new RegExp(`^${CHUNKS_DIR}/([^/]+)/${CHUNK_MD.replace('.', '\\.')}$`);

async function pinnedCommitOf(
  projectDir: string,
  c: Citation & { commit: string },
  pins: Map<string, (ref: string) => Promise<PinnedCommit>>,
): Promise<{ commit: ChunkCommit } | { problem: string }> {
  const written = `${c.path}@${c.commit}`;
  if (c.rel === undefined) return { problem: evidenceDetail(written, c.rel, 'outside') };
  if (installedBoardSmithPath(c.rel) !== undefined) {
    return { problem: `Cites ${written}, but the installed BoardSmith is not in this project's git. Cite it as it is installed, with no @<commit>.` };
  }
  const slug = CHUNK_MD_FILE.exec(c.file)?.[1];
  if (slug === undefined) {
    return {
      problem:
        `Cites ${written}, which pins a commit, and only a chunk's CHUNK.md may: the pin must be in that chunk's history. ` +
        'Cite the file as it is now.',
    };
  }
  if (!pins.has(slug)) pins.set(slug, chunkPins(projectDir, slug));
  const pinned = await pins.get(slug)!(c.commit);
  if (!pinned.ok) return { problem: `Cites ${written}: ${pinned.problem}` };
  if (!(await trackedAt(projectDir, pinned.commit.hash, c.rel))) {
    return { problem: `Cites ${written}, but ${c.rel} was not in git at ${commitName(pinned.commit)}. Pin a commit that has it.` };
  }
  return { commit: pinned.commit };
}

function writtenLocation(path: string, [from, to]: LineRange): string {
  return from === to ? `${path}:${from}` : `${path}:${from}-${to}`;
}

async function unpinnedCitation(
  projectDir: string,
  c: Citation,
  tracked: Set<string>,
  citedIn: () => Promise<string | null>,
): Promise<{ commit: undefined } | { problem: string }> {
  const problem = await problemOf(projectDir, c.rel, tracked, citedIn);
  return problem ? { problem: evidenceDetail(c.path, c.rel, problem) } : { commit: undefined };
}

async function checkCitedEvidence(projectDir: string, sources: EvidenceSource[]): Promise<LedgerFinding[]> {
  const cited: Citation[] = sources.flatMap((source) =>
    citedEvidencePaths(source.text).map((c) => ({ ...c, file: source.file, rel: designRecordPath(projectDir, c.path) })),
  );
  if (cited.length === 0) return [];
  await requireLedgerGitRepo(projectDir, 'checks that every script and capture the design records cite is committed');
  const rels = [...new Set(cited.flatMap((c) => (c.rel === undefined || c.commit !== undefined ? [] : [c.rel])))];
  const tracked = await trackedFiles(projectDir, rels);

  const trackedSources = await trackedFiles(projectDir, sources.map((source) => `${DESIGN_DIR}/${source.file}`));
  const blames = new Map<string, Promise<Array<LineCommit | null>>>();
  const commitOfLine = async (file: string, line: number): Promise<LineCommit | null> => {
    const rel = `${DESIGN_DIR}/${file}`;
    if (!trackedSources.has(rel)) return null;
    if (!blames.has(rel)) blames.set(rel, lineCommits(projectDir, rel));
    return (await blames.get(rel)!)[line] ?? null;
  };

  const lineCounts = new Map<string, Promise<number>>();
  const pins = new Map<string, (ref: string) => Promise<PinnedCommit>>();
  const findings: LedgerFinding[] = [];
  for (const c of cited) {
    const citedIn = async () => (c.rel === undefined ? null : citedCommit(projectDir, c.rel, await commitOfLine(c.file, c.line)));
    const read =
      c.commit === undefined
        ? await unpinnedCitation(projectDir, c, tracked, citedIn)
        : await pinnedCommitOf(projectDir, { ...c, commit: c.commit }, pins);
    if ('problem' in read) {
      findings.push({ ledger: c.file, entry: `line ${c.line}`, kind: 'evidence-not-committed', detail: read.problem });
      continue;
    }
    if (!c.lines || c.rel === undefined) continue;
    const written = writtenLocation(c.commit === undefined ? c.path : `${c.path}@${c.commit}`, c.lines);
    const detail = await citedLinesProblem(projectDir, written, c.rel, c.lines, citedIn, lineCounts, read.commit);
    if (detail) findings.push({ ledger: c.file, entry: `line ${c.line}`, kind: 'cited-lines-missing', detail });
  }
  return findings;
}

const VERIFIED_STATUS = /^Status:[ \t]*verified(?: \(user-waived\))?[ \t]*$/m;

async function verifiedChunks(projectDir: string): Promise<EvidenceSource[]> {
  const sources: EvidenceSource[] = [];
  for (const slug of await chunkSlugs(projectDir)) {
    const text = await readLedger(projectDir, relChunkMdPath(slug));
    if (text !== undefined && VERIFIED_STATUS.test(text)) sources.push({ file: relChunkMdPath(slug), text: withoutVerifiedAgainst(withoutQuotedPassages(text)) });
  }
  return sources;
}

async function readLedger(projectDir: string, file: string): Promise<string | undefined> {
  try {
    return await fs.readFile(designPath(projectDir, file), 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

async function answeredQuestionIds(projectDir: string): Promise<Set<string>> {
  const questions = parseLedgerEntries((await readLedger(projectDir, QUESTIONS_MD)) ?? '', 'Question');
  return new Set(questions.filter((q) => !['', 'pending'].includes(entryField(q, 'Answer')?.value ?? '')).map((q) => q.id));
}

async function checkRunLogs(projectDir: string, command: string, logs: string[], result: LedgerCheckResult): Promise<void> {
  if (logs.length === 0) return;
  await requireLedgerGitRepo(projectDir, 'compares each run log\'s timestamps against the commits that recorded them');
  const config = await readProjectConfig(projectDir, { command, purpose: "check each run log's agents against their roles" });
  const answered = await answeredQuestionIds(projectDir);
  const trackedLogs = await trackedFiles(projectDir, logs.map((log) => `${DESIGN_DIR}/${log}`));
  for (const log of logs) {
    const text = (await readLedger(projectDir, log))!;
    result.checked.push(log);
    const rel = `${DESIGN_DIR}/${log}`;
    const commits = trackedLogs.has(rel) ? await lineCommits(projectDir, rel) : [];
    const verifyOnFile = await verifyResultsOnFile(projectDir, reviewRoundVerifies(text).map((r) => r.commit));
    result.findings.push(...checkRunLog(text, log, (line) => commits[line]?.time ?? null, Math.floor(Date.now() / 1000), verifyOnFile, config, answered));
  }
}

export async function ledgerCheck(projectDir: string, command: string): Promise<LedgerCheckResult> {
  const result: LedgerCheckResult = { checked: [], absent: [], findings: [] };
  // FILINGS.md is not an evidence source: a filing cites BoardSmith's own files, not the game's.
  const evidence: EvidenceSource[] = [];

  for (const { file, kind } of NUMBERED_LEDGERS) {
    const text = await readLedger(projectDir, file);
    if (text === undefined) {
      result.absent.push(file);
      continue;
    }
    result.checked.push(file);
    result.findings.push(...checkNumberedLedger(text, kind, file));
    if (file === FILINGS_MD) result.findings.push(...checkFilingStatus(text));
    else evidence.push({ file, text });
  }

  result.findings.push(...(await provisionalOnMainLine(projectDir)));

  const run = await readLedger(projectDir, RUN_MD);
  if (run === undefined) {
    result.absent.push(RUN_MD);
  } else {
    result.checked.push(RUN_MD);
    result.findings.push(...misplacedRunLog(run));
  }

  result.findings.push(...sharedRunLogs(await chunkSlugs(projectDir)));
  await checkRunLogs(projectDir, command, await runLogFiles(projectDir), result);

  const crossChunk = await readLedger(projectDir, CROSS_CHUNK_MD);
  if (crossChunk === undefined) {
    result.absent.push(CROSS_CHUNK_MD);
  } else {
    result.checked.push(CROSS_CHUNK_MD);
    const slugs = await chunkSlugs(projectDir);
    result.findings.push(
      ...checkCrossChunkLedger(crossChunk, slugs).map((p) => ({
        ledger: CROSS_CHUNK_MD,
        kind: 'cross-chunk-unreviewed' as const,
        ...p,
      })),
    );
  }

  const chunks = await verifiedChunks(projectDir);
  result.checked.push(...chunks.map((c) => c.file));
  result.findings.push(...(await checkCitedEvidence(projectDir, [...evidence, ...chunks])));
  return result;
}

export async function ledgerCheckCommand(
  options: { project?: string; json?: boolean } = {},
): Promise<void> {
  const projectDir = projectDirOption(options.project);
  const result = await ledgerCheck(projectDir, 'boardsmith-pipeline ledger-check');
  if (result.findings.length > 0) process.exitCode = 1;

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (result.checked.length === 0) {
    console.log(`No ledgers in ${DESIGN_DIR}/ yet, so there is nothing to check.`);
    return;
  }
  if (result.findings.length === 0) {
    console.log(`Ledgers consistent: ${result.checked.join(', ')}.`);
    return;
  }
  console.log(`Ledger check found ${result.findings.length} problem(s). Fix each one, then run \`npx --no-install boardsmith-pipeline ledger-check\` again:`);
  for (const f of result.findings) {
    console.log(`  ${describeFinding(f)}`);
  }
}
