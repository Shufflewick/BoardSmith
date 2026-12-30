import { fromMarkdown } from 'mdast-util-from-markdown';
import type { Nodes, Paragraph, Parent } from 'mdast';
import { escapeHtml } from '../cli/lib/project-scaffold.js';

export interface Heading {
  readonly id: string;
  readonly depth: number;
  readonly html: string;
}

export interface Rendered {
  readonly html: string;
  readonly headings: readonly Heading[];
  // The motion graphics this page has a place for.
  readonly motion: readonly string[];
}

const TABLE_RULE = /^\|(?:\s*:?-+:?\s*\|)+$/;

const plainText = (node: Nodes): string => ('value' in node ? node.value : 'children' in node ? node.children.map(plainText).join('') : '');

const cellsOf = (row: string): string[] =>
  row.replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((cell) => cell.trim().replaceAll('\\|', '|'));

// The file's name goes into an error.
export function renderMarkdown(file: string, source: string, linkTo: (href: string) => string): Rendered {
  const headings: Heading[] = [];
  const motion: string[] = [];
  const idsUsed = new Map<string, number>();

  // GitHub's rule, so a link to a heading works on GitHub and here.
  const headingId = (text: string): string => {
    const base = text.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replaceAll(' ', '-');
    const seen = idsUsed.get(base) ?? 0;
    idsUsed.set(base, seen + 1);
    return seen === 0 ? base : `${base}-${seen}`;
  };

  const inside = (node: Parent, between = ''): string => node.children.map((child) => render(child)).filter(Boolean).join(between);

  // The parser reads plain Markdown, where a table is a paragraph of lines that start with a bar.
  const table = (node: Paragraph): string | undefined => {
    const lines = source.slice(node.position!.start.offset, node.position!.end.offset).split('\n').map((line) => line.trim());
    if (lines.length < 2 || !TABLE_RULE.test(lines[1]!)) return undefined;
    const row = (line: string, tag: 'th' | 'td'): string => `<tr>${cellsOf(line).map((cell) => `<${tag}>${cellHtml(cell)}</${tag}>`).join('')}</tr>`;
    return `<div class="table" tabindex="0"><table><thead>${row(lines[0]!, 'th')}</thead><tbody>${lines.slice(2).map((line) => row(line, 'td')).join('')}</tbody></table></div>`;
  };

  const cellHtml = (cell: string): string => {
    const [paragraph] = fromMarkdown(cell).children;
    return paragraph?.type === 'paragraph' ? inside(paragraph) : escapeHtml(cell);
  };

  const comment = (value: string): string | undefined => {
    if (!/^<!--(?:(?!-->)[^])*-->$/.test(value)) return undefined;
    const film = /^<!-- motion: ([a-z-]+) -->$/.exec(value)?.[1];
    if (film === undefined) return '';
    motion.push(film);
    return `<div data-motion="${film}"></div>`;
  };

  const render = (node: Nodes): string => {
    switch (node.type) {
      case 'root': return inside(node, '\n');
      case 'text': return escapeHtml(node.value);
      case 'inlineCode': return `<code>${escapeHtml(node.value)}</code>`;
      case 'code': return `<pre tabindex="0"><code>${escapeHtml(node.value)}</code></pre>`;
      case 'emphasis': return `<em>${inside(node)}</em>`;
      case 'strong': return `<strong>${inside(node)}</strong>`;
      case 'break': return '<br>';
      case 'thematicBreak': return '<hr>';
      case 'blockquote': return `<blockquote>${inside(node, '\n')}</blockquote>`;
      case 'link': return `<a href="${escapeHtml(linkTo(node.url))}">${inside(node)}</a>`;
      case 'paragraph': return table(node) ?? `<p>${inside(node)}</p>`;
      case 'heading': {
        const heading = { id: headingId(plainText(node)), depth: node.depth, html: inside(node) };
        headings.push(heading);
        return `<h${node.depth} id="${heading.id}">${heading.html}</h${node.depth}>`;
      }
      case 'list': {
        const spread = node.spread || node.children.some((item) => item.spread);
        const items = node.children.map((item) => `<li>${item.children.map((child) => (!spread && child.type === 'paragraph' ? inside(child) : render(child))).join('\n')}</li>`);
        const tag = node.ordered ? 'ol' : 'ul';
        return `<${tag}${node.ordered && node.start !== 1 ? ` start="${node.start}"` : ''}>\n${items.join('\n')}\n</${tag}>`;
      }
      case 'html': {
        const shown = comment(node.value);
        if (shown !== undefined) return shown;
      }
    }
    throw new Error(`The site cannot show the ${node.type} on line ${node.position?.start.line} of ${file}. Write it as plain Markdown, or teach src/site/markdown.ts to show it.`);
  };

  return { html: render(fromMarkdown(source)), headings, motion };
}
