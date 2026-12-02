/**
 * `build-manifest.ts` — the single shared parser module for `## Build Manifest`,
 * `## Interpretation`, `## Verified Commit Hash`, and `RULINGS.md`, plus the locked
 * `FINDING_KINDS` enum (172-CONTEXT.md decision 7).
 *
 * WHY THIS IS ONE MODULE, NOT THREE
 *
 * 172-CONTEXT.md decision 1 requires "one parser, one authority" — the Build Manifest is the
 * claim-numbering authority for CHECK-03 and the file list for CHECK-05, so it must be parsed in
 * exactly one place. `trace-check.ts` (172-02) and `drift-check.ts` (172-03) both import from
 * here rather than each re-deriving their own heading-location logic.
 *
 * This is a `commands/`-directory module with NO commander action of its own — the same
 * convention as `chunk-provenance.ts` exporting `resolveCitedSlices` for reuse.
 */

import { designRecordPath } from '../lib/project-paths.js';
import { markdownCitable, parseLedgerEntries, supersessionPatterns } from '../lib/ledger-entries.js';
import { resolve as pathResolve } from 'node:path';
import { escapeRegExp } from '../../utils/regexp.js';

/** The locked finding-kind enum from 172-CONTEXT.md decision 7. Never a hand-written union. */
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

/** Machine fields are `kind`/`chunk`/`subject`; `detail` is prose nothing parses. */
export interface Finding {
  kind: FindingKind;
  chunk: string;
  subject: string;
  detail: string;
}

/**
 * The single heading-location primitive this module exports. Line-anchored (`^...[ \t]*$` with
 * the `m` flag), never a substring search.
 *
 * Carries commit `f73153a3`'s lesson directly: `chunkText.indexOf(heading)` also matches a
 * heading NAME appearing in prose elsewhere in the file (CHUNK.template.md's own required-
 * headings comment names every section heading, ~130 lines above the real sections) — that
 * silently truncated a scan and dropped every citation it should have found. No caller in this
 * phase should ever write `text.indexOf('## ...')`; this is the only heading-location primitive
 * the module exports, and `extractSection` is built directly on top of it.
 *
 * A heading line inside an HTML comment (a template example) or code is not a heading (#1784).
 *
 * Returns the index of the heading LINE (matching `.exec(text).index`), or -1 if absent.
 */
export function findHeadingIndex(text: string, heading: string): number {
  return headingIndexIn(markdownCitable(text).text, heading);
}

/**
 * Where the machine-owned body of the section under `heading` lies: from just past its `begin`
 * fence to its `end` fence. 'absent' when there is no such heading; 'unfenced' when a fence after
 * it is missing or the two are the wrong way round.
 */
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

/** Markdown text with its HTML comments (template guidance, examples) removed. */
export function stripHtmlComments(text: string): string {
  return text.replace(/<!--[\s\S]*?-->/g, '');
}

/**
 * The body from just after the heading LINE to the next `^## ` line (or EOF). Bounded on `^## `
 * specifically, never `^#+ ` — a `## Interpretation` section legitimately contains
 * `### Corrections from Redteam Round N` subheadings, and bounding on any `#` would truncate the
 * body before those corrections, silently dropping every claim inside them.
 *
 * Returns `undefined` if the heading is absent — never a partial body.
 */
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

// ---------------------------------------------------------------------------------------------
// parseBuildManifest
// ---------------------------------------------------------------------------------------------

export interface ManifestEntry {
  path: string;
  /** Raw status-cell prose, verbatim. */
  status: string;
  /** true when the status cell marks this file NEW/written rather than edited/extended/rewritten/tightened. */
  authoring: boolean;
}

export interface ParsedManifest {
  /** false when the `## Build Manifest` section exists but has no `| File | Status |` table at all. */
  tabular: boolean;
  entries: ManifestEntry[];
  /** 1-based indexes of table rows whose first cell yielded zero path tokens. */
  pathlessRowIndexes: number[];
}

/**
 * Path-shaped tokens: a run of path characters ending in a dot-extension. Letters, combining marks
 * and digits of any script count, so `règles/a.ts` is read whole, never as `gles/a.ts` (#1113).
 */
const PATH_TOKEN = /[\p{L}\p{M}\p{N}_./-]+\.[\p{L}\p{M}\p{N}]+/gu;

/** A backticked span ending in `name.ext` is a path, read exactly as written (#1116). */
const ENDS_IN_EXTENSION = /[^/.]\.[\p{L}\p{M}\p{N}]+$/u;

/** Characters that make a path a pattern, which nothing expands. */
const PATTERN = /[*?[\]{}]/;

/** Where a note about a path begins: an opening bracket, a dash, `+` or `;`. */
const NOTE_START = /[(—–+;]| - /;

/** Stands in for the backticked span numbered `n` while the cell's notes are cut away. */
const SPAN_MARK = /\0(\d+)\0/g;

/** A word with its surrounding punctuation and emphasis removed. */
function bareWord(word: string): string {
  return word.replace(/^[([{"'*_]+/, '').replace(/[)\]}"'*_,;:.!?]+$/, '');
}

/** Emphasis or brackets wrapped around a whole word, like `**a.ts**` or `[a.ts]`. */
const WRAPPED = /^(?:(\*+)(.+)\1|\[(.+)\]|\{(.+)\})$/;

/** A word with its quotes, closing punctuation and any emphasis or brackets wrapped around all of it removed. */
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

/** A path read exactly as written must be in composed form (NFC), the form git reports names in (#1117). */
function composed(path: string, refuse: Refuse): string {
  if (path !== path.normalize('NFC')) throw refuse(path, DECOMPOSED);
  return path;
}

/** One word of a cell's path list: the path it names, if any, or a refusal. */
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

/**
 * A File cell's paths, in order. The notes about them (in brackets, or after a dash, `+` or `;`)
 * are cut away first, backticks and all, so nothing in a note is checked or read. A backticked
 * path is read whole; a bare one by PATH_TOKEN, and refused when that would read only part of it
 * (`@scope/x.ts`, or `my file.ts` read as `file.ts`).
 */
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

/**
 * Resolves a manifest-supplied relative path against `projectDir`, rejecting any escape.
 *
 * Manifest paths are semi-trusted input (they come from a project's CHUNK.md, which a session
 * wrote), so a `../../etc/passwd` entry must not reach a disk read. Lives here, beside the parser
 * that produces the paths, because BOTH `trace-check` and `drift-check` consume them — this module
 * is the phase's single authority, and a security guard is the last thing that should exist in two
 * copies free to drift apart.
 *
 * A manifest row may name a design artifact rather than source — real chunks list `DECISIONS.md`
 * or `RULINGS.md` beside `src/rules/game.ts`. Those are written the way every path inside a design
 * doc is written, relative to `design/`; source paths (`src/…`, `tests/…`) resolve against the
 * project root. Without this split, every ledger row in every existing manifest reads as a deleted
 * file. The split is the one rule every reader of a design record shares, `designRecordPath`
 * (project-paths.ts, #409).
 *
 * Returns the absolute resolved path, or the sentinel `'escapes'` for a path that leaves
 * `projectDir`. Callers report the escape as a finding rather than throwing — one bad manifest row
 * must not abort the whole sweep.
 */
export function resolveManifestPath(projectDir: string, relPathStr: string): string | 'escapes' {
  const rel = designRecordPath(projectDir, relPathStr);
  return rel === undefined ? 'escapes' : pathResolve(projectDir, rel);
}

/**
 * Verb classification for a manifest row's status cell.
 *
 * Both tests run against the cell's LEADING VERB ONLY (`leadingVerb()`), never the whole cell.
 * Real status cells are `<verb> — <free prose>` or `<verb> (<note>) — <free prose>`, and that
 * prose routinely contains "new"/"written" while describing something the chunk did NOT author
 * ("updated — new coverage added…", "touched — depends on the new helper written in game.ts").
 * Matching anywhere in the cell classified those as authoring — the dangerous direction, because
 * rung 3 of the CONTEXT.md decision-3 ladder narrows TO the authoring chunk, so a false authoring
 * silently attributes a claim citation to a chunk that merely touched the file. Found by
 * `172-PROOF.md`'s hand-walk of the ladder.
 *
 * Anchoring to the leading verb makes this a strict allow-list: authoring is asserted ONLY by a
 * leading `new`/`written`, and every other verb — `edited`, `extended`, `rewritten`, `tightened`,
 * `unchanged`, `updated`, or anything future authors invent — is non-authoring by default. No
 * companion editing-verb blocklist is needed (a leading verb cannot be in both), and a blocklist
 * would be the wrong shape anyway: it must be exhaustive to be correct, and the live data already
 * contains verbs it would have missed. "edited, then NEW again" resolves to `edited` and stays
 * non-authoring for the same reason.
 */
const AUTHORING_VERBS = /^(new|written)$/i;

/**
 * The status cell's leading verb: the first word, with surrounding markdown emphasis (`**`, `*`,
 * `_`, backticks) stripped — bolded leading verbs are real in live manifest data. Returns '' for an
 * empty cell, which classifies as non-authoring.
 */
function leadingVerb(status: string): string {
  const firstWord = status.trimStart().split(/[\s,(—-]/, 1)[0] ?? '';
  return firstWord.replace(/^[*_`]+/, '').replace(/[*_`]+$/, '');
}

/**
 * Parses the `## Build Manifest` section per 172-CONTEXT.md decision 11.
 *
 * Table rows are lines starting with `|` that are not the header row (`| File | Status |`) or the
 * separator row (`|---|---|`). If zero table rows are found but the section body has non-
 * whitespace content, the manifest is reported `tabular: false` — a bulleted prose list, distinct
 * from a table whose body is legitimately empty (`tabular: true`, zero entries). Callers must be
 * able to tell "could not parse" from "parsed, and there are none".
 */
export function parseBuildManifest(chunkText: string): ParsedManifest {
  const body = extractSection(chunkText, '## Build Manifest');
  if (body === undefined) {
    return { tabular: false, entries: [], pathlessRowIndexes: [] };
  }

  const lines = body.split('\n');
  const isSeparatorRow = (trimmed: string) => /^[|\-:\s]+$/.test(trimmed) && trimmed.includes('-');
  const isHeaderRow = (trimmed: string) => /^file$/i.test(trimmed.split('|')[1]?.trim() ?? '');

  // Table STRUCTURE is present if a header row or a separator row (`|---|---|`) exists anywhere
  // in the body, independent of whether any DATA row follows — this is what distinguishes a real
  // table with a legitimately empty body from a bulleted prose list, which has neither shape.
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
    // cells[0] is '' (before the leading |), cells[1] is the first content cell.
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

// ---------------------------------------------------------------------------------------------
// parseInterpretationClaims
// ---------------------------------------------------------------------------------------------

/**
 * WHAT A CLAIM IS (#290, #402). This is the one rule every reader of `## Interpretation` shares
 * (`parseInterpretationClaims` here, `claim-quote-check`, and through it the gate transition), so
 * they can never disagree about which claims a chunk has.
 *
 * A claim is a line that starts, at column 0, with its number, a dot, a space, and its text:
 * `1. **Claim text.**` or `1. Claim text — cites ...`. Bold is optional. The CHUNK template writes
 * bold, older chunks do not, and requiring `**` let every plain claim skip the claim-set checks
 * (#290) and the quote gate (#402). HTML comments are not part of the section, so a numbered line
 * inside one is never a claim. An item whose text begins with a comment, like the template's
 * unfilled `1. **<!-- claim text -->**`, is the placeholder: it ends the claim above it, and it is
 * not a claim.
 */
const CLAIM_ITEM = /^(\d+)\.[ \t]+(?!(?:\*\*)?<!--)\S/;
const PLACEHOLDER_ITEM = /^\d+\.[ \t]+(?:\*\*)?<!--/;

export interface InterpretationLine {
  /** The line with its HTML comments removed. */
  text: string;
  /** 1-based line of the chunk file this line is on. */
  line: number;
  /** The number of the claim this line starts, if it starts one. */
  claim?: number;
  /** This line starts the template's unfilled placeholder item. */
  placeholder: boolean;
}

/** Removes the HTML comments from one line, given whether it starts inside one. */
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

/**
 * The `## Interpretation` body line by line, with HTML comments removed and each line that starts a
 * claim marked by the rule above. `undefined` when the section is absent.
 */
export function interpretationLines(chunkText: string): InterpretationLine[] | undefined {
  const body = extractSection(chunkText, '## Interpretation');
  if (body === undefined) return undefined;
  const headingLine = chunkText.slice(0, findHeadingIndex(chunkText, '## Interpretation')).split('\n').length;
  let inComment = false;
  return body.split('\n').map((raw, index) => {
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

/**
 * The LIVE claim set: the numbers of the claims (see WHAT A CLAIM IS) inside the
 * `## Interpretation` body only. A numbered list in another section (e.g.
 * `## Playtest Test Script`'s own `6. **Regression ...**` step) contributes nothing.
 *
 * Non-contiguous starts are preserved verbatim, never normalised to `1..max`.
 */
export function parseInterpretationClaims(chunkText: string): number[] {
  const claims = new Set<number>();
  for (const line of interpretationLines(chunkText) ?? []) {
    if (line.claim !== undefined) claims.add(line.claim);
  }
  return [...claims].sort((a, b) => a - b);
}

/**
 * WHICH CLAIMS ARE SUPERSEDED (#290, #410). The one rule, beside WHAT A CLAIM IS, that every reader
 * of `## Interpretation` asks (claim-quote-check, the gate transition, test-step-check, trace-check
 * and verify-classify's citation anchors), so a claim is never retired for one gate and live for
 * another.
 *
 * Correction is append-only (investigate.md: a new claim "supersedes claim 7 per redteam
 * objection"; redteam.md marks the old one `7. [superseded by claim 12 — do not review]`), so a
 * superseded claim keeps its number in `parseInterpretationClaims` and is left out by
 * `claimsInForce`. Only a WHOLE supersession retires a claim: "supersedes claim 7 per redteam
 * objection", "in full", "entirely", "wholly", "wholesale", or the end of the sentence. "Supersedes claim 8's closing sentence" and
 * "supersedes claim 9 on the gem count" correct part of a claim, and the rest of it still stands;
 * so does any wording this rule does not know ("supersedes claim 4 — corrected: ..."), because a
 * claim wrongly kept in force owes a quote and a test and says so, while a claim wrongly retired
 * skips both silently. Write "in full" to retire one.
 * Like the claim set, it reads only the section's text outside HTML comments.
 */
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

/** The Interpretation's claims less the ones a later claim supersedes (see WHICH CLAIMS ARE SUPERSEDED). */
export function claimsInForce(chunkText: string): number[] {
  const superseded = new Set(parseSupersededClaims(chunkText));
  return parseInterpretationClaims(chunkText).filter((c) => !superseded.has(c));
}

// ---------------------------------------------------------------------------------------------
// extractVerifiedCommitHash
// ---------------------------------------------------------------------------------------------

/** A hash in backticks, or leading its line (bare or in the template's `<!-- -->` slot); a hex run mid-prose (a date) is not one. */
const HASH_TOKEN = /`([0-9a-f]{7,40})`|^[ \t]*(?:<!--[ \t]*)?([0-9a-f]{7,40})\b/m;

/**
 * Extracts the `## Verified Commit Hash` section's hash, per RESEARCH.md's five measured real
 * formats: bare/backtick-wrapped, 7-char/40-char, and prose-prefixed (the hash is not the first
 * line — two sentences may precede it). When a section contains two hashes, the FIRST match after
 * the heading is returned, deterministically.
 */
export function extractVerifiedCommitHash(chunkText: string): string | undefined {
  const body = extractSection(chunkText, '## Verified Commit Hash');
  if (body === undefined) return undefined;
  const match = HASH_TOKEN.exec(body);
  return match?.[1] ?? match?.[2];
}

// ---------------------------------------------------------------------------------------------
// parseRulings
// ---------------------------------------------------------------------------------------------

export interface ParsedRuling {
  /** The ruling's id as its heading writes it: `12`, or provisional `@trading.1` on a chunk branch. */
  id: string;
  /** Set only for the explicit supersede verbs, direction-resolved: the superseding ruling's id. */
  supersededBy?: string;
  /** Supersede-verb sentences whose target number or direction could not be resolved. */
  unparsedSupersession: string[];
  /**
   * This ruling's full entry body — everything after its `### Ruling N` heading line up to (but
   * not including) the next `### Ruling` heading, or end-of-file for the last entry. Populated
   * from the SAME `body` local the supersession scan already computes (176-CONTEXT.md decision
   * 18) — no second slice of `rulingsText`, no second `### Ruling (\d+)` regex. Added so a
   * judgment subagent (CHECK-01) can read a ruling's Decision/Citation/Rationale text without
   * this function being forked or re-parsed a second time.
   */
  body: string;
}

/**
 * ONLY these two explicit supersede-verb shapes are read as a chain. RESEARCH.md enumerated all
 * 62 rulings across both reference games: exactly 3 occurrences are real supersession, and every
 * other cross-ruling verb ("reconciles", "extends", "UPHOLDS", "resolves OQ-N", "overrides
 * DECISIONS.md Decision N") is a citation to a live, non-obsoleted ruling. Broadening this verb
 * list is the single highest-yield way to make this check fire on correct work, which is how a
 * check gets waived — do not "helpfully" widen it later.
 */
const { supersededBy: SUPERSEDED_BY, supersedes: SUPERSEDES_RULING } = supersessionPatterns('Ruling');
/** Any other supersede-verb occurrence — recorded verbatim in `unparsedSupersession`. */
const SUPERSEDE_VERB = /supersede[sd]?/i;

/** Splits an entry body into individual sentences, for verbatim reporting of unparsed shapes. */
function sentences(body: string): string[] {
  return body
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Parses `RULINGS.md`'s `### Ruling N` entries with narrow, direction-aware supersession per
 * 172-CONTEXT.md decision (specifics section) and RESEARCH.md's measured verb shapes:
 *
 * - `supersedes Ruling M` on entry N's own body means M is superseded by N (the sentence names
 *   the superseded target; the entry names the superseder).
 * - `superseded by Ruling M` on entry N's own body means N is superseded by M (the reversed
 *   direction — a parser assuming "the number after 'Ruling' is the superseder" gets this
 *   backwards).
 * - A supersede verb whose object is not a resolvable `Ruling M` (e.g. "supersedes the RATIONALE
 *   of Ruling 3" — the object is a sub-part, not the ruling itself) is recorded verbatim in
 *   `unparsedSupersession`, never assumed as a chain.
 */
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
        // "superseded by Ruling M" on entry N's own body -> N is superseded by M.
        entry.supersededBy = backward[1];
        continue;
      }

      const forward = SUPERSEDES_RULING.exec(sentence);
      if (forward) {
        // "supersedes Ruling M" on entry N's own body -> M is superseded by N, IF the sentence
        // names the ruling directly (not a sub-part like "the RATIONALE of Ruling M").
        const target = byId.get(forward[1]);
        if (target) {
          target.supersededBy = h.id;
          continue;
        }
      }

      // Supersede verb present, but neither shape resolved cleanly (e.g. the object is a
      // sub-part like "the RATIONALE of Ruling N", or no ruling number is present at all).
      entry.unparsedSupersession.push(sentence);
    }
  }

  return headings.map((h) => byId.get(h.id)!);
}
