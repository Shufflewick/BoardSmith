import { createRequire } from 'node:module';
import type * as CompilerSfc from 'vue/compiler-sfc';

// Loaded on first use: Node keeps the first Vue compiler build it loads, and a boardsmith build here needs the production one (#1817).
const parseSfc: typeof CompilerSfc.parse = (source, options) => (createRequire(import.meta.url)('vue/compiler-sfc') as typeof CompilerSfc).parse(source, options);

interface CodeRegion {
  text: string;
  offset: number;
  firstLine: number;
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

function lineAt(source: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset; i++) if (source.charCodeAt(i) === 10) line++;
  return line;
}

function region(source: string, text: string, offset: number): CodeRegion {
  return { text, offset, firstLine: lineAt(source, offset) };
}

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
  if (!isComponent(file)) return [{ text: source, offset: 0, firstLine: 1 }];
  const descriptor = describeComponent(file, source);
  return [descriptor.script, descriptor.scriptSetup]
    .filter((block) => block !== null)
    .sort((a, b) => a.loc.start.offset - b.loc.start.offset)
    .map((block) => region(source, block.content, block.loc.start.offset));
}

function expressionAt(file: string, source: string, exp: ExpressionLike): { text: string; start: number } | undefined {
  if (typeof exp.content !== 'string' || exp.content.trim() === '') return undefined;
  // A directive's location includes its quotes; the expression is the content inside them.
  const within = source.slice(exp.loc.start.offset, exp.loc.end.offset).indexOf(exp.content);
  if (within < 0) {
    throw new Error(
      `Vue placed the template expression "${exp.content}" at a part of ${file} that does not hold it, so this ` +
        'check cannot mutate it. This is a BoardSmith bug: file an issue with the component attached.',
    );
  }
  return { text: exp.content, start: exp.loc.start.offset + within };
}

// The offset sits one character before the expression to account for the added `(`, so offsets inside it match the file.
function templateRegions(file: string, source: string): CodeRegion[] {
  const template = describeComponent(file, source).template;
  if (!template?.ast) return [];
  const regions: CodeRegion[] = [];
  const add = (exp: ExpressionLike | undefined) => {
    const found = exp && expressionAt(file, source, exp);
    if (found) regions.push({ text: `(${found.text})`, offset: found.start - 1, firstLine: lineAt(source, found.start) });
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
