// Every ledger reader goes through this one heading grammar, so no two tools can disagree about what a ledger says (#436).
import { fromMarkdown } from 'mdast-util-from-markdown';
import { escapeRegExp } from '../../utils/regexp.js';

const SLUG = '[A-Za-z0-9_-]+';
export const PROVISIONAL_NUMBER = `@${SLUG}\\.\\d+`;
export const ENTRY_NUMBER = `(?:\\d+|${PROVISIONAL_NUMBER})`;

export function entryHeadingPattern(kind: string, sep: string, number: string): RegExp {
  return new RegExp(`^### ${escapeRegExp(kind)}${sep}(${number})[ \\t]*$`, 'gm');
}

export interface MalformedHeading {
  line: number;
  heading: string;
  expected: string;
}

// A heading meant as an entry that the strict pattern rejects would otherwise be skipped without a word (#1967).
export function malformedEntryHeadings(text: string, kind: string, sep: string): MalformedHeading[] {
  const strict = new RegExp(entryHeadingPattern(kind, sep, ENTRY_NUMBER).source);
  const attempt = new RegExp(`^[ \\t]*#+[ \\t]*${escapeRegExp(kind)}${sep}[ \\t]*[\\d@<]`);
  return blankComments(text)
    .split(/\r?\n/)
    .flatMap((heading, index) =>
      attempt.test(heading) && !strict.test(heading)
        ? [{ line: index + 1, heading, expected: `### ${kind}${sep}<n>` }]
        : [],
    );
}

export function allocatedNumber(kind: string, id: string): number {
  if (/^\d+$/.test(id)) return Number(id);
  throw new Error(
    `${kind} ${id} is a provisional id, which only a chunk branch holds until \`npx --no-install boardsmith-pipeline chunk-merge\` ` +
      `gives it a real number. Run this on the game's main checkout after the chunk is merged with ` +
      `\`npx --no-install boardsmith-pipeline chunk-merge\`.`,
  );
}

export interface LedgerEntry {
  id: string;
  line: number;
  bodyLine: number;
  body: string;
}

const blank = (quoted: string): string => quoted.replace(/[^\n]/g, ' ');
const COMMENT = /<!--[\s\S]*?-->/g;

export function blankComments(text: string): string {
  return text.replace(COMMENT, blank);
}

export interface Citable {
  text: string;
  blocks: Array<[number, number]>;
}

type MarkdownNode = ReturnType<typeof fromMarkdown> | ReturnType<typeof fromMarkdown>['children'][number];
const CONTAINERS = new Set(['root', 'blockquote', 'list', 'listItem']);
// In an HTML block, a comment whose container ends before its `-->` runs to the block's end.
const HTML_COMMENT = /<!--(?:[\s\S]*?-->|[\s\S]*)/g;

// In Markdown an id in a comment or code is quoted, not cited (#437); blanking keeps offsets and lines true to the real file.
export function citableText(path: string, text: string): Citable {
  return path.endsWith('.md') ? markdownCitable(text) : { text, blocks: [[0, text.length]] };
}

export function markdownCitable(text: string): Citable {
  const blocks: Array<[number, number]> = [];
  let citable = '';
  let from = 0;
  const visit = (node: MarkdownNode, leafBlock: boolean): void => {
    const start = node.position!.start.offset!;
    const end = node.position!.end.offset!;
    if (leafBlock) blocks.push([start, end]);
    if (node.type === 'code' || node.type === 'inlineCode' || node.type === 'html') {
      const quoted = text.slice(start, end);
      citable += text.slice(from, start) + (node.type === 'html' ? quoted.replace(HTML_COMMENT, blank) : blank(quoted));
      from = end;
    }
    if (!('children' in node)) return;
    for (const child of node.children) visit(child, CONTAINERS.has(node.type) && !CONTAINERS.has(child.type));
  };
  visit(fromMarkdown(text), false);
  return { text: citable + text.slice(from), blocks };
}

export function markdownComments(text: string): Array<{ index: number; text: string }> {
  const comments: Array<{ index: number; text: string }> = [];
  const visit = (node: MarkdownNode): void => {
    if (node.type === 'html') {
      const start = node.position!.start.offset!;
      for (const match of text.slice(start, node.position!.end.offset!).matchAll(HTML_COMMENT)) {
        comments.push({ index: start + match.index, text: match[0] });
      }
    }
    if ('children' in node) for (const child of node.children) visit(child);
  };
  visit(fromMarkdown(text));
  return comments;
}

export function lineOf(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

export interface EntryField {
  value: string;
  line: number;
}

function fieldLines(body: string, field: string): Array<{ value: string; index: number }> {
  const pattern = new RegExp(`^\\s*-\\s*${escapeRegExp(field)}:[ \\t]*(.*?)\\s*$`);
  return body.split('\n').flatMap((line, index) => {
    const match = pattern.exec(line);
    return match ? [{ value: match[1], index }] : [];
  });
}

export function entryField(entry: LedgerEntry, field: string): EntryField | undefined {
  const found = fieldLines(entry.body, field)[0];
  return found && { value: found.value, line: entry.bodyLine + found.index };
}

export function bodyField(body: string, field: string): string | undefined {
  return fieldLines(body, field)[0]?.value;
}

export function bodyFields(body: string, field: string): string[] {
  return fieldLines(body, field).map((f) => f.value);
}

// Duplicated ids stay separate entries, so a caller sees an id used twice instead of one silently replacing the other.
export function parseLedgerEntries(text: string, kind: string): LedgerEntry[] {
  const visible = blankComments(text);
  const found: Array<{ id: string; index: number; bodyStart: number }> = [];
  for (const match of visible.matchAll(entryHeadingPattern(kind, ' ', ENTRY_NUMBER))) {
    const lineEnd = visible.indexOf('\n', match.index);
    found.push({
      id: match[1],
      index: match.index,
      bodyStart: lineEnd === -1 ? visible.length : lineEnd + 1,
    });
  }
  return found.map((h, i) => {
    const line = lineOf(visible, h.index);
    return {
      id: h.id,
      line,
      bodyLine: line + 1,
      body: visible.slice(h.bodyStart, i + 1 < found.length ? found[i + 1].index : visible.length),
    };
  });
}

// Keep this list narrow: a check that fires on correct work is a check that gets waived.
export function supersessionPatterns(kind: string): { supersededBy: RegExp; supersedes: RegExp } {
  return {
    supersededBy: new RegExp(`supersede[sd]?\\s+by:?\\s+${kind}\\s+(${ENTRY_NUMBER})`, 'i'),
    supersedes: new RegExp(`\\bsupersedes\\s+${kind}\\s+(${ENTRY_NUMBER})`, 'i'),
  };
}
