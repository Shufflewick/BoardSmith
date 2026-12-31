import { createRequire } from 'node:module';
import type * as CompilerSfc from 'vue/compiler-sfc';

// Loaded on first use: Node keeps the first Vue compiler build it loads, and a boardsmith build here needs the production one (#1817).
const parseSfc: typeof CompilerSfc.parse = (source, options) => (createRequire(import.meta.url)('vue/compiler-sfc') as typeof CompilerSfc).parse(source, options);

export type Edit = [from: number, to: number, replacement: string];

interface CodeRegion {
  text: string;
  firstLine: number;
  firstColumn: number;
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

function positionAt(source: string, offset: number): Pick<CodeRegion, 'firstLine' | 'firstColumn'> {
  const before = source.slice(0, offset).split('\n');
  return { firstLine: before.length, firstColumn: before[before.length - 1].length };
}

const shiftedBy = (offset: number): CodeRegion['inFile'] => ([from, to, replacement]) => [offset + from, offset + to, replacement];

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
  if (!isComponent(file)) return [{ text: source, firstLine: 1, firstColumn: 0, inFile: shiftedBy(0) }];
  const descriptor = describeComponent(file, source);
  return [descriptor.script, descriptor.scriptSetup]
    .filter((block) => block !== null)
    .sort((a, b) => a.loc.start.offset - b.loc.start.offset)
    .map((block) => ({ text: block.content, ...positionAt(source, block.loc.start.offset), inFile: shiftedBy(block.loc.start.offset) }));
}

// Every character that could end the attribute or `{{ }}` around the expression, or start an entity in it.
const encodeEntities = (text: string) => text.replace(/[&<>"'`=}]/g, (char) => `&#${char.charCodeAt(0)};`);

// The region adds parentheses, so an object literal reads as an expression: positions in it are one past those in the expression.
function expressionRegion(file: string, source: string, exp: ExpressionLike): CodeRegion | undefined {
  if (typeof exp.content !== 'string' || exp.content.trim() === '') return undefined;
  const text = `(${exp.content})`;
  const [start, end] = [exp.loc.start.offset, exp.loc.end.offset];
  const { firstLine, firstColumn } = positionAt(source, start);
  const at = { text, firstLine, firstColumn: firstColumn - 1 };
  const written = source.slice(start, end);
  if (written === exp.content) return { ...at, inFile: shiftedBy(start - 1) };
  if (!written.includes('&')) {
    throw new Error(
      `Vue placed the template expression "${exp.content}" at a part of ${file} that does not hold it, so this ` +
        'check cannot mutate it. This is a BoardSmith bug: file an issue with the component attached.',
    );
  }
  // Vue decoded the expression's HTML entities, so an edit of it rewrites the whole expression in the file (#2259).
  return { ...at, inFile: ([from, to, replacement]) => [start, end, encodeEntities((text.slice(0, from) + replacement + text.slice(to)).slice(1, -1))] };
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
