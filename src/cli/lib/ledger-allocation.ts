// Parallel branches write provisional ids that chunk-merge numbers under a lock, since both would take the same next number (#294).
import { type Citable, PROVISIONAL_NUMBER, blankComments, citableText, entryHeadingPattern, lineOf } from './ledger-entries.js';
import { escapeRegExp } from '../../utils/regexp.js';
import { CONSTRAINTS_MD, DECISIONS_MD, FILINGS_MD, QUESTIONS_MD, RULINGS_MD } from './project-paths.js';

interface NumberedLedgerSpec {
  file: string;
  kind: string;
  sep: string;
}

// A kind missing here could collide across branches.
export const NUMBERED_LEDGER_SPECS: readonly NumberedLedgerSpec[] = [
  { file: RULINGS_MD, kind: 'Ruling', sep: ' ' },
  { file: DECISIONS_MD, kind: 'Decision', sep: ' ' },
  { file: FILINGS_MD, kind: 'Filing', sep: ' ' },
  { file: QUESTIONS_MD, kind: 'Question', sep: ' ' },
  { file: CONSTRAINTS_MD, kind: 'C', sep: '' },
  { file: CONSTRAINTS_MD, kind: 'G', sep: '' },
];

function plainNumbers(text: string, spec: NumberedLedgerSpec): number[] {
  return [...blankComments(text).matchAll(entryHeadingPattern(spec.kind, spec.sep, '\\d+'))].map((m) => Number(m[1]));
}

export function provisionalHeadings(text: string, spec: NumberedLedgerSpec): string[] {
  return [...blankComments(text).matchAll(entryHeadingPattern(spec.kind, spec.sep, PROVISIONAL_NUMBER))].map(
    (m) => `${spec.kind}${spec.sep}${m[1]}`,
  );
}

const WORD_KINDS = NUMBERED_LEDGER_SPECS.filter((s) => s.sep === ' ').map((s) => escapeRegExp(s.kind));
const LETTER_KINDS = NUMBERED_LEDGER_SPECS.filter((s) => s.sep === '').map((s) => escapeRegExp(s.kind));
const SHORTHAND = '\\.\\d+';
function citationGrammar(gap: string) {
  const listItem = (named: boolean, first: boolean): string => {
    const group = (name: string) => (named ? `?<${name}>` : '?:');
    const kind = `(?:\\b(${group('word')}${WORD_KINDS.join('|')})s?(?=\\s)${gap}|\\b(${group('letter')}${LETTER_KINDS.join('|')}))`;
    const id = `${kind}${first ? '' : '?'}(${group('number')}\\d+|${PROVISIONAL_NUMBER})`;
    return `(?:${first ? id : `${id}|(${group('short')}${SHORTHAND})`})(?!\\d)`;
  };
  const listJoin = `${gap}(?:,${gap}(?:(?:and|or)(?=\\s)${gap})?|(?:and|or|&)(?=\\s)${gap})`;
  // Only before a provisional or shorthand id, so `Ruling @a.1 to 3 players` is not read as a range.
  const rangeJoin = (named: boolean) =>
    `(?:${gap}(${named ? '?<range>' : '?:'}to|through)(?=\\s)${gap}|[ \\t]*(${named ? '?<dash>' : '?:'}[-–])${gap})(?=@|${SHORTHAND})`;
  return {
    list: new RegExp(`${listItem(false, true)}(?:(?:${rangeJoin(false)}|${listJoin})${listItem(false, false)})*`, 'gm'),
    firstItem: new RegExp(listItem(true, true), 'ym'),
    nextItem: new RegExp(`(?:${rangeJoin(true)}|${listJoin})${listItem(true, false)}`, 'ym'),
    dashThenNumber: new RegExp(`(?<![\\w@.])(${PROVISIONAL_NUMBER}[ \\t]*[-–])(${gap})(\\d+)(?!\\d)`, 'gm'),
    shorthandAfterKind: new RegExp(`\\b((?:${WORD_KINDS.join('|')})s?)(?=\\s)${gap}(${SHORTHAND})(?!\\d)`, 'gm'),
  };
}
const CODE_GRAMMAR = citationGrammar('[ \\t]*(?:\\r?\\n[ \\t]*(?:(?:\\*|//|#|>)[ \\t]*)?)?');
// In Markdown a citation is read within one block (`citableText`), whose wrapped lines open only with quote markers (#1398).
const MARKDOWN_GRAMMAR = citationGrammar('[ \\t]*(?:\\r?\\n[ \\t>]*)?');
type CitationGrammar = ReturnType<typeof citationGrammar>;
const grammarOf = (path: string) => (path.endsWith('.md') ? MARKDOWN_GRAMMAR : CODE_GRAMMAR);
const BARE_PROVISIONAL = new RegExp(`(?<![\\w@.])${PROVISIONAL_NUMBER}(?!\\d)`, 'g');

function blockMatches({ text, blocks }: Citable, pattern: RegExp): RegExpExecArray[] {
  return blocks.flatMap(([start, end]) =>
    [...text.slice(start, end).matchAll(pattern)].map((m) => Object.assign(m, { index: m.index + start })),
  );
}

interface ListItem {
  index: number;
  written: string;
  kind: string;
  provisional: string | undefined;
}

interface ProvisionalCitation {
  index: number;
  written: string;
  id: string | undefined;
}

interface ProvisionalRange {
  from: ListItem;
  to: ListItem;
  written: string;
}

function* listMatches(
  grammar: CitationGrammar,
  citable: string,
  at: number,
  end: number,
): Generator<{ groups: ItemGroups; end: number }> {
  let pattern = grammar.firstItem;
  let pos = at;
  while (pos < end) {
    pattern.lastIndex = pos;
    const m = pattern.exec(citable);
    if (!m || m.index + m[0].length > end) return;
    pos = m.index + m[0].length;
    pattern = grammar.nextItem;
    yield { groups: m.groups!, end: pos };
  }
}

function provisionalOf(number: string | undefined, short: string | undefined, slug: string | undefined): string | undefined {
  if (number?.startsWith('@')) return number;
  return short !== undefined && slug !== undefined ? `@${slug}${short}` : undefined;
}

type ItemGroups = Record<string, string | undefined>;

function itemOf(groups: ItemGroups, end: number, kind: string, provisional: string | undefined): ListItem | undefined {
  if (groups.number === undefined && provisional === undefined) return undefined;
  const written = groups.number ?? groups.short!;
  return { index: end - written.length, written, kind, provisional };
}

function rangeTo(previous: ListItem | undefined, item: ListItem, groups: ItemGroups, written: string): ProvisionalRange | undefined {
  if ((groups.range ?? groups.dash) === undefined || previous === undefined) return undefined;
  return (previous.provisional ?? item.provisional) === undefined ? undefined : { from: previous, to: item, written };
}

function readList(
  grammar: CitationGrammar,
  citable: string,
  at: number,
  length: number,
): { items: ListItem[]; ranges: ProvisionalRange[] } {
  const items: ListItem[] = [];
  const ranges: ProvisionalRange[] = [];
  let kind = '';
  let slug: string | undefined;
  for (const { groups, end } of listMatches(grammar, citable, at, at + length)) {
    kind = groups.word !== undefined ? `${groups.word} ` : (groups.letter ?? kind);
    const provisional = provisionalOf(groups.number, groups.short, slug);
    slug = provisional?.slice(1, provisional.lastIndexOf('.'));
    const item = itemOf(groups, end, kind, provisional);
    if (item === undefined) continue;
    const range = rangeTo(items.at(-1), item, groups, citable.slice(at, end));
    if (range) ranges.push(range);
    items.push(item);
  }
  return { items, ranges };
}

function provisionalCitations(
  path: string,
  text: string,
): { citable: Citable; citations: ProvisionalCitation[]; ranges: ProvisionalRange[] } {
  const citable = citableText(path, text);
  const citations: ProvisionalCitation[] = [];
  const ranges: ProvisionalRange[] = [];
  const attributed = new Set<number>();
  const grammar = grammarOf(path);
  for (const list of blockMatches(citable, grammar.list)) {
    const read = readList(grammar, citable.text, list.index, list[0].length);
    ranges.push(...read.ranges);
    for (const item of read.items) {
      if (item.provisional === undefined) continue;
      attributed.add(item.index);
      citations.push({ index: item.index, written: item.written, id: `${item.kind}${item.provisional}` });
    }
  }
  for (const m of citable.text.matchAll(BARE_PROVISIONAL)) {
    if (!attributed.has(m.index)) citations.push({ index: m.index, written: m[0], id: undefined });
  }
  return { citable, citations: citations.sort((a, b) => a.index - b.index), ranges };
}

export function provisionalReferences(path: string, text: string): string[] {
  return [...new Set(provisionalCitations(path, text).citations.map((c) => c.id ?? c.written))];
}

export interface UnreadableShorthand {
  written: string;
  firstLine: number;
  lastLine: number;
}

export function unreadableShorthand(path: string, text: string): UnreadableShorthand[] {
  const citable = citableText(path, text);
  const grammar = grammarOf(path);
  const at = (m: RegExpExecArray, written: string) => ({
    index: m.index,
    written,
    firstLine: lineOf(citable.text, m.index),
    lastLine: lineOf(citable.text, m.index + m[0].length),
  });
  return [
    ...blockMatches(citable, grammar.dashThenNumber)
      .filter((m) => oneParagraph(path, citable, m.index + m[1].length, m.index + m[1].length + m[2].length))
      .map((m) => at(m, `${m[1]}${m[2].includes('\n') ? ' ' : m[2]}${m[3]}`)),
    ...blockMatches(citable, grammar.shorthandAfterKind).map((m) => at(m, `${m[1]} ${m[2]}`)),
  ]
    .sort((a, b) => a.index - b.index)
    .map(({ written, firstLine, lastLine }) => ({ written, firstLine, lastLine }));
}

export function plainNumbersAdded(base: string, tip: string, spec: NumberedLedgerSpec): string[] {
  const before = new Set(plainNumbers(base, spec));
  return plainNumbers(tip, spec)
    .filter((n) => !before.has(n))
    .map((n) => `${spec.kind}${spec.sep}${n}`);
}

interface AllocationProblem {
  path: string;
  ids: string[];
  detail: string;
}

const numberOf = (id: string): number => Number(/\d+$/.exec(id)![0]);
const plural = (kind: string): string => (kind.endsWith(' ') ? `${kind.trimEnd()}s ` : kind);
const listed = (parts: string[]): string =>
  parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;

function rangeProblem(range: ProvisionalRange, mapping: Record<string, string>): string | undefined {
  const { from, to } = range;
  if (![from, to].some((item) => item.provisional !== undefined && `${item.kind}${item.provisional}` in mapping)) {
    return undefined;
  }
  const quoted = `cites the range "${range.written}"`;
  if (from.provisional === undefined || to.provisional === undefined) {
    return `${quoted}, which runs from a real number to a provisional id, so no allocated number can stand for its end. ${listFix(to.kind, [from.provisional ?? from.written, to.provisional ?? to.written])}`;
  }
  const problem = runProblem(from.kind, from.provisional, to.provisional, from.kind === to.kind, mapping);
  return problem === undefined ? undefined : `${quoted}${problem}`;
}

function listFix(kind: string, ids: string[]): string {
  return `Write each id out as a list on the branch (for example "${plural(kind)}${listed(ids)}"), and merge again.`;
}

function runProblem(
  kind: string,
  first: string,
  last: string,
  sameKind: boolean,
  mapping: Record<string, string>,
): string | undefined {
  const slug = first.slice(0, first.lastIndexOf('.'));
  const lo = numberOf(first);
  const hi = numberOf(last);
  if (!sameKind || last.slice(0, last.lastIndexOf('.')) !== slug || hi <= lo) {
    return `, which is not a run of one chunk's ids of one kind, in order. ${listFix(kind, [first, last])}`;
  }
  const ids = Array.from({ length: hi - lo + 1 }, (_, i) => `${slug}.${lo + i}`);
  const missing = ids.filter((id) => !(`${kind}${id}` in mapping));
  if (missing.length) {
    return `, but no entry is headed ${listed(missing.map((id) => `${kind}${id}`))}. ${listFix(kind, ids)}`;
  }
  const became = ids.map((id) => numberOf(mapping[`${kind}${id}`]));
  if (became.every((n, i) => n === became[0] + i)) return undefined;
  return `, but those ids became ${plural(kind)}${listed(became.map(String))}, which are not one unbroken run of numbers. ${listFix(kind, ids)}`;
}

const LONE_SHORTHAND = new RegExp(`(?<![\\w@.)\\]'"\`\\\\])${SHORTHAND}(?!\\w)`, 'g');
const LETTER_SHORTHAND = new RegExp(`\\b(${LETTER_KINDS.join('|')})(${SHORTHAND})(?!\\w|\\.\\d)`, 'g');
const PARAGRAPH_BREAK = /\n[ \t\r]*(?:\*|\/\/|#)?[ \t\r]*\n/;
const CODE_LINE = /\n(?![ \t]*(?:\*|\/\/|#))/;

function oneParagraph(path: string, { text, blocks }: Citable, from: number, to: number): boolean {
  if (path.endsWith('.md')) return blocks.some(([start, end]) => start <= from && to <= end);
  const between = text.slice(from, to);
  return !PARAGRAPH_BREAK.test(between) && !CODE_LINE.test(between);
}

// A stray .N reads like prose ("Appendix G.2"), so it is refused only when the slug's id N was allocated (#1363).
function strayShorthand(
  path: string,
  citable: Citable,
  citations: ProvisionalCitation[],
  mapping: Record<string, string>,
): AllocationProblem[] {
  const read = new Set(citations.map((c) => c.index));
  const afterKind = new Set(blockMatches(citable, grammarOf(path).shorthandAfterKind).map((m) => m.index + m[0].length));
  const lone = [...citable.text.matchAll(LONE_SHORTHAND)]
    .filter((m) => !read.has(m.index) && !afterKind.has(m.index + m[0].length))
    .map((m) => ({ index: m.index, written: m[0], letter: undefined, short: m[0] }));
  const afterLetter = [...citable.text.matchAll(LETTER_SHORTHAND)].map((m) => ({ index: m.index, written: m[0], letter: m[1], short: m[2] }));
  const problems: AllocationProblem[] = [];
  for (const { index, written, letter, short } of [...lone, ...afterLetter].sort((a, b) => a.index - b.index)) {
    const before = citations.filter((c) => c.index < index).at(-1);
    if (before === undefined || !oneParagraph(path, citable, before.index, index)) continue;
    const after = before.id ?? before.written;
    const slug = after.slice(0, after.lastIndexOf('.'));
    const id = letter === undefined ? `${slug}${short}` : `${letter}${slug.slice(slug.indexOf('@'))}${short}`;
    if (!(id in mapping)) continue;
    const why = letter === undefined ? 'not in a list with it' : 'a shortened id is never read after a constraint letter';
    problems.push({
      path,
      ids: [],
      detail:
        `writes "${written}" after ${after}, but ${why}, so the merge cannot read it as ${id} and would ` +
        `leave it naming nothing. Write the id in full on the branch (for example "${id}"), and merge again.`,
    });
  }
  return problems;
}

function rewriteCitations(
  path: string,
  text: string,
  mapping: Record<string, string>,
): { text: string; problems: AllocationProblem[] } {
  const { citable, citations, ranges } = provisionalCitations(path, text);
  const problems = strayShorthand(path, citable, citations, mapping);
  const kept = new Set<number>();
  for (const range of ranges) {
    const detail = rangeProblem(range, mapping);
    if (detail === undefined) continue;
    const ends = [range.from, range.to].filter((item) => item.provisional !== undefined);
    for (const item of ends) kept.add(item.index);
    problems.push({ path, ids: ends.map((item) => `${item.kind}${item.provisional}`), detail });
  }
  let out = '';
  let from = 0;
  for (const { index, written, id } of citations) {
    if (id === undefined || !(id in mapping) || kept.has(index)) continue;
    out += text.slice(from, index) + numberOf(mapping[id]);
    from = index + written.length;
  }
  return { text: out + text.slice(from), problems };
}

interface AllocationResult {
  files: Record<string, string>;
  mapping: Record<string, string>;
  problems: AllocationProblem[];
}

function provisionalBeforeNumbered(path: string, text: string, spec: NumberedLedgerSpec): AllocationProblem[] {
  const blanked = blankComments(text);
  const last = [...blanked.matchAll(entryHeadingPattern(spec.kind, spec.sep, '\\d+'))].at(-1);
  if (last === undefined) return [];
  return [...blanked.matchAll(entryHeadingPattern(spec.kind, spec.sep, PROVISIONAL_NUMBER))]
    .filter((m) => m.index < last.index)
    .map((m) => ({
      path,
      ids: [],
      detail:
        `puts ${spec.kind}${spec.sep}${m[1]} before ${spec.kind}${spec.sep}${last[1]}, so its new number would not match ` +
        `its place. Merge the main line into the branch, move the entry to just after the whole of ` +
        `${spec.kind}${spec.sep}${last[1]}, the last numbered entry of its kind, commit, and merge again.`,
    }));
}

export function allocateProvisional(
  files: Record<string, string>,
  ledgers: ReadonlyArray<{ spec: NumberedLedgerSpec; path: string }>,
): AllocationResult {
  const mapping: Record<string, string> = {};
  const problems: AllocationProblem[] = [];
  for (const { spec, path } of ledgers) {
    const text = files[path];
    if (text === undefined) continue;
    problems.push(...provisionalBeforeNumbered(path, text, spec));
    let next = Math.max(0, ...plainNumbers(text, spec)) + 1;
    for (const id of provisionalHeadings(text, spec)) {
      if (!(id in mapping)) mapping[id] = `${spec.kind}${spec.sep}${next++}`;
    }
  }
  if (Object.keys(mapping).length === 0) return { files: { ...files }, mapping, problems };
  const rewritten: Record<string, string> = {};
  for (const [path, text] of Object.entries(files)) {
    const result = rewriteCitations(path, text, mapping);
    rewritten[path] = result.text;
    problems.push(...result.problems);
  }
  return { files: rewritten, mapping, problems };
}
