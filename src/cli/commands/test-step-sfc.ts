import { createRequire } from 'node:module';
import type * as CompilerSfc from 'vue/compiler-sfc';

// Loaded on first use: Node keeps the first Vue compiler build it loads, and a boardsmith build here needs the production one (#1817).
const parseSfc: typeof CompilerSfc.parse = (source, options) => (createRequire(import.meta.url)('vue/compiler-sfc') as typeof CompilerSfc).parse(source, options);

export type Edit = [from: number, to: number, replacement: string];

interface CodeRegion {
  text: string;
  firstLine: number;
  // The line in the file, and the column Vue's source map gives, which counts an entity as the character it stands for.
  positionOf: (offset: number) => { line: number; column: number };
  // Turns an edit of `text` into the edit of the file that makes it.
  inFile: (edit: Edit) => Edit;
}

// Vue's NodeTypes values, which vue/compiler-sfc does not export.
const ELEMENT = 1;
const INTERPOLATION = 5;
const DIRECTIVE = 7;

const VALUE_DIRECTIVES = new Set(['bind', 'if', 'else-if', 'show', 'text', 'html']);

interface ExpressionLike {
  content?: unknown;
  loc: { start: { offset: number }; end: { offset: number } };
}

interface TemplateNode {
  type: number;
  props?: ReadonlyArray<{ type: number; name: string; exp?: ExpressionLike }>;
  children?: readonly unknown[];
  content?: unknown;
}

function isTemplateNode(value: unknown): value is TemplateNode {
  return typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'number';
}

const isComponent = (file: string) => file.endsWith('.vue');

const newlinesIn = (text: string) => [...text.matchAll(/\n/g)].map((match) => match.index);

function positionsFrom(source: string, start: number, newlines: readonly number[]): Pick<CodeRegion, 'firstLine' | 'positionOf'> {
  const before = source.slice(0, start).split('\n');
  const firstLine = before.length;
  const firstLineStart = -before[before.length - 1].length;
  return {
    firstLine,
    positionOf: (offset) => {
      const passed = newlines.filter((newline) => newline < offset);
      return { line: firstLine + passed.length, column: offset - (passed.length === 0 ? firstLineStart : passed[passed.length - 1] + 1) };
    },
  };
}

const shiftedBy = (offset: number, [from, to, replacement]: Edit): Edit => [offset + from, offset + to, replacement];

const scriptRegion = (source: string, text: string, start: number): CodeRegion => ({
  text,
  ...positionsFrom(source, start, newlinesIn(text)),
  inFile: (edit) => shiftedBy(start, edit),
});

function describeComponent(file: string, source: string) {
  const { descriptor, errors } = parseSfc(source, { filename: file });
  if (errors.length > 0) {
    throw new Error(
      `Could not read ${file} as a Vue component: ${errors[0].message}\n` +
        'Fix the component (run `boardsmith typecheck`) and run this check again.',
    );
  }
  return descriptor;
}

export function scriptRegions(file: string, source: string): CodeRegion[] {
  if (!isComponent(file)) return [scriptRegion(source, source, 0)];
  const descriptor = describeComponent(file, source);
  return [descriptor.script, descriptor.scriptSetup]
    .filter((block) => block !== null)
    .sort((a, b) => a.loc.start.offset - b.loc.start.offset)
    .map((block) => scriptRegion(source, block.content, block.loc.start.offset));
}

// Every character that could end the attribute or `{{ }}` around the expression, or start an entity in it.
const encodeEntities = (text: string) => text.replace(/[\s&<>"'`=}]/g, (char) => `&#${char.charCodeAt(0)};`);

const NEWLINE_OR_ITS_ENTITY = /\n|&#0*10(?!\d)|&#[xX]0*[aA](?![\da-fA-F])|&NewLine;/g;

function expressionRegion(file: string, source: string, exp: ExpressionLike): CodeRegion | undefined {
  if (typeof exp.content !== 'string' || exp.content.trim() === '') return undefined;
  const { content } = exp;
  const [start, end] = [exp.loc.start.offset, exp.loc.end.offset];
  const written = source.slice(start, end);
  const hasEntities = written !== content;
  if (hasEntities && !written.includes('&')) {
    throw new Error(
      `Vue placed the template expression "${content}" at a part of ${file} that does not hold it, so this ` +
        'check cannot mutate it. This is a BoardSmith bug: file an issue with the component attached.',
    );
  }
  const startsFileLine = (written.match(NEWLINE_OR_ITS_ENTITY) ?? []).map((newline) => newline === '\n');
  const { firstLine, positionOf } = positionsFrom(source, start, newlinesIn(content).filter((_, i) => startsFileLine[i]));
  return {
    // In parentheses so an object literal reads as an expression, which puts each offset one past its place in the expression.
    text: `(${content})`,
    firstLine,
    positionOf: (offset) => positionOf(offset - 1),
    inFile: (edit) => {
      const [from, to, replacement] = shiftedBy(-1, edit);
      const edited = content.slice(0, from) + replacement + content.slice(to);
      // Vue reads `&lt` as an entity even with no semicolon, so `ok&&!lt` cannot just lose its `!`.
      return hasEntities || /&\w/.test(edited) ? [start, end, encodeEntities(edited)] : shiftedBy(start - 1, edit);
    },
  };
}

function templateRegions(file: string, source: string): CodeRegion[] {
  const template = describeComponent(file, source).template;
  if (!template?.ast) return [];
  const regions: CodeRegion[] = [];
  const add = (exp: ExpressionLike | undefined) => {
    const found = exp && expressionRegion(file, source, exp);
    if (found) regions.push(found);
  };
  const visit = (node: TemplateNode) => {
    if (node.type === ELEMENT) {
      for (const prop of node.props ?? []) {
        if (prop.type === DIRECTIVE && VALUE_DIRECTIVES.has(prop.name)) add(prop.exp);
      }
    }
    if (node.type === INTERPOLATION && isExpression(node.content)) add(node.content);
    (node.children ?? []).filter(isTemplateNode).forEach(visit);
  };
  visit(template.ast);
  return regions;
}

function isExpression(value: unknown): value is ExpressionLike {
  return typeof value === 'object' && value !== null && 'loc' in value && 'content' in value;
}

export function codeRegions(file: string, source: string): CodeRegion[] {
  return isComponent(file) ? [...scriptRegions(file, source), ...templateRegions(file, source)] : scriptRegions(file, source);
}
