import { designRecordPath } from '../lib/project-paths.js';
import { markdownCitable, parseLedgerEntries, supersessionPatterns } from '../lib/ledger-entries.js';
import { resolve as pathResolve } from 'node:path';
import { escapeRegExp } from '../../utils/regexp.js';

export const FINDING_KINDS = Object.freeze([
  'claim-untested',
  'ruling-untested',
  'test-unlinked',
  'unassociated-test',
  'ambiguous-claim-ref',
  'unresolved-claim-ref',
  'manifest-file-missing',
  'chunk-code-drifted',
  'drift-unknown',
] as const);

export type FindingKind = (typeof FINDING_KINDS)[number];

export interface Finding {
  kind: FindingKind;
  chunk: string;
  subject: string;
  detail: string;
}

// Line-anchored, never indexOf: a heading name in prose (the template's guidance comment) once truncated the scan.
export function findHeadingIndex(text: string, heading: string): number {
  return headingIndexIn(markdownCitable(text).text, heading);
}

export function fencedSectionBody(
  text: string,
  heading: string,
  begin: string,
  end: string,
): { start: number; end: number } | 'absent' | 'unfenced' {
  const headingIdx = findHeadingIndex(text, heading);
  if (headingIdx === -1) return 'absent';
  const beginIdx = text.indexOf(begin, headingIdx);
  const endIdx = text.indexOf(end, headingIdx);
  if (beginIdx === -1 || endIdx < beginIdx) return 'unfenced';
  return { start: beginIdx + begin.length, end: endIdx };
}

function headingIndexIn(visible: string, heading: string): number {
  const match = new RegExp(`^${escapeRegExp(heading)}[ \\t]*$`, 'm').exec(visible);
  return match ? match.index : -1;
}

export function stripHtmlComments(text: string): string {
  return text.replace(/<!--[\s\S]*?-->/g, '');
}

// Bounded on `## ` only: Interpretation holds `###` correction subheadings, and stopping there would drop their claims.
export function extractSection(text: string, heading: string): string | undefined {
  const visible = markdownCitable(text).text;
  const headingIdx = headingIndexIn(visible, heading);
  if (headingIdx === -1) return undefined;

  const headingLineEnd = text.indexOf('\n', headingIdx);
  const bodyStart = headingLineEnd === -1 ? text.length : headingLineEnd + 1;

  const nextHeadingMatch = /^## /m.exec(visible.slice(bodyStart));
  const bodyEnd = nextHeadingMatch ? bodyStart + nextHeadingMatch.index : text.length;

  return text.slice(bodyStart, bodyEnd);
}

export interface ManifestEntry {
  path: string;
  status: string;
  authoring: boolean;
}

export interface ParsedManifest {
  tabular: boolean;
  entries: ManifestEntry[];
  pathlessRowIndexes: number[];
}

const PATH_TOKEN = /[\p{L}\p{M}\p{N}_./-]+\.[\p{L}\p{M}\p{N}]+/gu;

const ENDS_IN_EXTENSION = /[^/.]\.[\p{L}\p{M}\p{N}]+$/u;

const PATTERN = /[*?[\]{}]/;

const NOTE_START = /[(—–+;]| - /;

const SPAN_MARK = /\0(\d+)\0/g;

function bareWord(word: string): string {
  return word.replace(/^[([{"'*_]+/, '').replace(/[)\]}"'*_,;:.!?]+$/, '');
}

const WRAPPED = /^(?:(\*+)(.+)\1|\[(.+)\]|\{(.+)\})$/;

function unwrappedWord(word: string): string {
  let unwrapped = word.replace(/^["']+/, '').replace(/[.:!"']+$/, '');
  for (let m = WRAPPED.exec(unwrapped); m; m = WRAPPED.exec(unwrapped)) unwrapped = m[2] ?? m[3] ?? m[4]!;
  return unwrapped;
}

type Refuse = (fragment: string, why: string) => Error;

const WRAP = (fragment: string) => `which cannot be read as a path. Wrap the path in backticks: \`${fragment}\`.`;
const NOT_A_PATH =
  'which is not a file path (a path ends in a name and an extension, like `src/rules/game.ts`). ' +
  'Put notes about a file in brackets or after a dash.';
const A_PATTERN = 'a pattern. Patterns are not expanded: list each file in its own backticks.';
const DECOMPOSED =
  'whose accented letters are written in decomposed form, so it never matches the file name git reports. ' +
  'Retype the path with composed letters (one character per accented letter, like `r\u00e8gles/a.ts`).';

function composed(path: string, refuse: Refuse): string {
  if (path !== path.normalize('NFC')) throw refuse(path, DECOMPOSED);
  return path;
}

function wordPath(word: string, spans: string[], refuse: Refuse): string | undefined {
  const mark = /^\0(\d+)\0$/.exec(word);
  if (mark) {
    const span = spans[Number(mark[1])]!;
    if (PATTERN.test(span)) throw refuse(span, A_PATTERN);
    if (!ENDS_IN_EXTENSION.test(span)) throw refuse(span, NOT_A_PATH);
    return composed(span, refuse);
  }
  const unwrapped = unwrappedWord(word);
  // Not bareWord: it strips a leading or trailing `*`, `?`, `]` or `}` that belongs to the pattern (#1540).
  if (PATTERN.test(unwrapped) && /[/.]/.test(unwrapped)) throw refuse(unwrapped, A_PATTERN);
  const bare = bareWord(word);
  const found = bare.match(PATH_TOKEN);
  if (found === null) return undefined;
  if (found.length > 1 || found[0] !== bare) throw refuse(bare, WRAP(bare));
  return composed(bare, refuse);
}

function cellPaths(cell: string, row: number): string[] {
  const spans: string[] = [];
  const masked = cell.replace(/`([^`]*)`/g, (_, span: string) => `\0${spans.push(span.trim()) - 1}\0`);
  const unmask = (text: string) => text.replace(SPAN_MARK, (_, n: string) => `\`${spans[Number(n)]}\``);
  const refuse: Refuse = (fragment, why) =>
    new Error(`Build Manifest row ${row}: the File cell "${cell.trim()}" has "${fragment}", ${why}`);
  const pathList = masked.replace(/\([^)]*\)/g, ' ').split(NOTE_START, 1)[0] ?? '';
  return pathList.split(',').flatMap((item) => {
    const words = item.replace(SPAN_MARK, ' $& ').trim().split(/\s+/).filter(Boolean);
    const paths = words.map((word) => wordPath(word, spans, refuse));
    if (paths.length > 1 && paths[0] === undefined && paths.some(Boolean)) {
      const fragment = unmask(words.join(' '));
      throw refuse(fragment, WRAP(fragment));
    }
    return paths.filter((path) => path !== undefined);
  });
}

// Manifest paths come from a session-written CHUNK.md, so an escape is returned as a finding rather than thrown, keeping the sweep going.
export function resolveManifestPath(projectDir: string, relPathStr: string): string | 'escapes' {
  const rel = designRecordPath(projectDir, relPathStr);
  return rel === undefined ? 'escapes' : pathResolve(projectDir, rel);
}

// Leading verb only: status prose often says new or written about work the chunk did not author, and a false authoring misattributes claims.
const AUTHORING_VERBS = /^(new|written)$/i;

function leadingVerb(status: string): string {
  const firstWord = status.trimStart().split(/[\s,(—-]/, 1)[0] ?? '';
  return firstWord.replace(/^[*_`]+/, '').replace(/[*_`]+$/, '');
}

export function parseBuildManifest(chunkText: string): ParsedManifest {
  const body = extractSection(chunkText, '## Build Manifest');
  if (body === undefined) {
    return { tabular: false, entries: [], pathlessRowIndexes: [] };
  }

  const lines = body.split('\n');
  const isSeparatorRow = (trimmed: string) => /^[|\-:\s]+$/.test(trimmed) && trimmed.includes('-');
  const isHeaderRow = (trimmed: string) => /^file$/i.test(trimmed.split('|')[1]?.trim() ?? '');

  const hasTableStructure = lines.some((line) => {
    const trimmed = line.trim();
    return trimmed.startsWith('|') && (isSeparatorRow(trimmed) || isHeaderRow(trimmed));
  });

  const rowLines = lines.filter((line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('|')) return false;
    if (isSeparatorRow(trimmed)) return false;
    if (isHeaderRow(trimmed)) return false;
    return true;
  });

  if (rowLines.length === 0) {
    if (hasTableStructure) {
      return { tabular: true, entries: [], pathlessRowIndexes: [] };
    }
    const hasContent = body.trim().length > 0;
    return { tabular: !hasContent, entries: [], pathlessRowIndexes: [] };
  }

  const entries: ManifestEntry[] = [];
  const pathlessRowIndexes: number[] = [];

  rowLines.forEach((line, i) => {
    const cells = line.trim().split('|');
    const firstCell = cells[1] ?? '';
    const statusCell = cells[2] ?? '';

    const paths = cellPaths(firstCell, i + 1);
    if (paths.length === 0) {
      pathlessRowIndexes.push(i + 1);
      return;
    }

    const status = statusCell.trim();
    const isAuthoring = AUTHORING_VERBS.test(leadingVerb(status));

    for (const path of paths) {
      entries.push({ path, status, authoring: isAuthoring });
    }
  });

  return { tabular: true, entries, pathlessRowIndexes };
}

// Bold is optional: older chunks write plain claims, and requiring ** let them skip the claim checks and quote gate (#290, #402).
const CLAIM_ITEM = /^(\d+)\.[ \t]+(?!(?:\*\*)?<!--)\S/;
const PLACEHOLDER_ITEM = /^\d+\.[ \t]+(?:\*\*)?<!--/;

export interface InterpretationLine {
  text: string;
  line: number;
  claim?: number;
  placeholder: boolean;
}

function uncomment(line: string, inComment: boolean): { text: string; inComment: boolean } {
  let text = '';
  let rest = line;
  let open = inComment;
  while (rest.length > 0) {
    const marker = rest.indexOf(open ? '-->' : '<!--');
    if (marker === -1) {
      if (!open) text += rest;
      break;
    }
    if (!open) text += rest.slice(0, marker);
    rest = rest.slice(marker + (open ? 3 : 4));
    open = !open;
  }
  return { text, inComment: open };
}

export function interpretationLines(chunkText: string): InterpretationLine[] | undefined {
  const body = extractSection(chunkText, '## Interpretation');
  if (body === undefined) return undefined;
  const headingLine = chunkText.slice(0, findHeadingIndex(chunkText, '## Interpretation')).split('\n').length;
  let inComment = false;
  return body.split(/\r?\n/).map((raw, index) => {
    const startsInComment = inComment;
    const uncommented = uncomment(raw, inComment);
    inComment = uncommented.inComment;
    const claim = startsInComment ? null : CLAIM_ITEM.exec(raw);
    return {
      text: uncommented.text,
      line: headingLine + 1 + index,
      claim: claim ? Number(claim[1]) : undefined,
      placeholder: !startsInComment && PLACEHOLDER_ITEM.test(raw),
    };
  });
}

export function parseInterpretationClaims(chunkText: string): number[] {
  const claims = new Set<number>();
  for (const line of interpretationLines(chunkText) ?? []) {
    if (line.claim !== undefined) claims.add(line.claim);
  }
  return [...claims].sort((a, b) => a - b);
}

// Only a whole supersession retires a claim: one wrongly kept owes a quote and a test, one wrongly retired skips both silently.
export function parseSupersededClaims(chunkText: string): number[] {
  const lines = interpretationLines(chunkText) ?? [];
  const superseded = new Set<number>();
  const text = lines.map((line) => line.text).join('\n');
  const whole = /\bsupersedes claims? (\d+(?:\s*(?:,|and)\s*\d+)*)(?=\s+(?:per|in full|entirely|wholly|wholesale)\b|\s*[.*:;,)]|\s*$)/gim;
  for (const match of text.matchAll(whole)) {
    for (const n of match[1].matchAll(/\d+/g)) superseded.add(Number(n[0]));
  }
  for (const line of lines) {
    if (line.claim !== undefined && /^\d+\.[ \t]+\[superseded by claim/i.test(line.text)) superseded.add(line.claim);
  }
  return [...superseded].sort((a, b) => a - b);
}

export function claimsInForce(chunkText: string): number[] {
  const superseded = new Set(parseSupersededClaims(chunkText));
  return parseInterpretationClaims(chunkText).filter((c) => !superseded.has(c));
}

const HASH_TOKEN = /`([0-9a-f]{7,40})`|^[ \t]*(?:<!--[ \t]*)?([0-9a-f]{7,40})\b/m;

export function extractVerifiedCommitHash(chunkText: string): string | undefined {
  const body = extractSection(chunkText, '## Verified Commit Hash');
  if (body === undefined) return undefined;
  const match = HASH_TOKEN.exec(body);
  return match?.[1] ?? match?.[2];
}

export interface ParsedRuling {
  id: string;
  supersededBy?: string;
  unparsedSupersession: string[];
  body: string;
}

// Do not widen these verbs: every other cross-ruling verb in real ledgers is a live citation, and a check firing on correct work gets waived.
const { supersededBy: SUPERSEDED_BY, supersedes: SUPERSEDES_RULING } = supersessionPatterns('Ruling');
const SUPERSEDE_VERB = /supersede[sd]?/i;

function sentences(body: string): string[] {
  return body
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function parseRulings(rulingsText: string): ParsedRuling[] {
  const headings = parseLedgerEntries(rulingsText, 'Ruling');

  const byId = new Map<string, ParsedRuling>();
  for (const h of headings) {
    byId.set(h.id, { id: h.id, unparsedSupersession: [], body: '' });
  }

  for (const h of headings) {
    const body = h.body;
    const entry = byId.get(h.id)!;
    entry.body = body;

    for (const sentence of sentences(body)) {
      if (!SUPERSEDE_VERB.test(sentence)) continue;

      const backward = SUPERSEDED_BY.exec(sentence);
      if (backward) {
        entry.supersededBy = backward[1];
        continue;
      }

      const forward = SUPERSEDES_RULING.exec(sentence);
      if (forward) {
        const target = byId.get(forward[1]);
        if (target) {
          target.supersededBy = h.id;
          continue;
        }
      }

      entry.unparsedSupersession.push(sentence);
    }
  }

  return headings.map((h) => byId.get(h.id)!);
}
