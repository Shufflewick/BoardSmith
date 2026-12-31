import { isBuiltin } from 'node:module';
import { posix } from 'node:path';
import { parse, parseForESLint } from '@typescript-eslint/parser';
import ts from 'typescript';
import { scanTestCitations } from './trace-check.js';

export interface AstNode {
  type: string;
  range: [number, number];
  loc: { start: { line: number }; end: { line: number } };
  [key: string]: unknown;
}

interface Comment {
  type: 'Line' | 'Block';
  value: string;
  range: [number, number];
  loc: { start: { line: number }; end: { line: number } };
}

export interface ParsedSource {
  ast: AstNode;
  comments: Comment[];
  tokens: Array<{ type: string; value: string; range: [number, number] }>;
}

export class UnreadableSourceError extends Error {
  constructor(
    message: string,
    readonly reason: string,
  ) {
    super(message);
    this.name = 'UnreadableSourceError';
  }
}

const PARSE_OPTIONS = Object.freeze({
  comment: true,
  tokens: true,
  loc: true,
  range: true,
  ecmaVersion: 'latest',
  sourceType: 'module',
} as const);

function parseOrExplain<T>(run: () => T, file: string): T {
  try {
    return run();
  } catch (err) {
    if (err instanceof RangeError) {
      throw new UnreadableSourceError(
        `${file} is nested too deeply for this check to read (usually a very long chain such as ` +
          "`a + b + c + ...`). Build the value another way, for example an array of parts joined with " +
          "`.join('')`, and run this check again.",
        'nested too deeply for the parser',
      );
    }
    throw new UnreadableSourceError(
      `Could not parse ${file} as TypeScript: ${(err as Error).message}\n` +
        'Fix the syntax error (run `boardsmith typecheck`) and run this check again.',
      'not parseable as TypeScript',
    );
  }
}

export function parseSource(source: string, file = 'this file'): ParsedSource {
  const program = parseOrExplain(() => parse(source, PARSE_OPTIONS), file);
  return {
    ast: program as unknown as AstNode,
    comments: (program.comments ?? []) as unknown as Comment[],
    tokens: (program.tokens ?? []) as unknown as ParsedSource['tokens'],
  };
}

function isNode(value: unknown): value is AstNode {
  return typeof value === 'object' && value !== null && typeof (value as AstNode).type === 'string';
}

export function walk(node: AstNode, visit: (node: AstNode, ancestors: AstNode[]) => void): void {
  const stack: AstNode[] = [];
  const go = (current: AstNode): void => {
    visit(current, stack);
    stack.push(current);
    for (const [key, value] of Object.entries(current)) {
      if (key === 'parent') continue;
      if (Array.isArray(value)) value.filter(isNode).forEach(go);
      else if (isNode(value)) go(value);
    }
    stack.pop();
  };
  go(node);
}

function literalText(node: unknown): string | undefined {
  if (!isNode(node)) return undefined;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral' && (node.expressions as unknown[]).length === 0) {
    return ((node.quasis as Array<{ value: { cooked: string } }>)[0]?.value.cooked) ?? undefined;
  }
  return undefined;
}

function titleText(node: unknown): string {
  const text = literalText(node);
  if (text !== undefined) return text;
  if (isNode(node) && node.type === 'TemplateLiteral') {
    return (node.quasis as Array<{ value: { cooked: string } }>).map((q) => q.value.cooked).join('${}');
  }
  return '';
}

function calleeName(callee: AstNode): string | undefined {
  if (callee.type === 'Identifier') return callee.name as string;
  if (callee.type === 'MemberExpression' && !callee.computed && isNode(callee.property)) {
    return (callee.property as AstNode).name as string;
  }
  return undefined;
}

export interface TestBlock {
  title: string;
  line: number;
  endLine: number;
  claims: number[];
  skipped: boolean;
}

const TEST_NAMES = new Set(['it', 'test', 'xit', 'xtest']);
const SUITE_NAMES = new Set(['describe', 'suite', 'xdescribe']);
const SKIPPED_NAMES = new Set(['xit', 'xtest', 'xdescribe']);
const SKIPPING_MODIFIERS = new Set(['skip', 'todo', 'fails', 'skipIf', 'runIf']);

function calleeChain(call: AstNode): { root: string | undefined; modifiers: string[] } {
  const modifiers: string[] = [];
  let callee = call.callee as AstNode;
  for (;;) {
    if (callee.type === 'CallExpression') callee = callee.callee as AstNode;
    else if (callee.type === 'MemberExpression' && !callee.computed) {
      modifiers.push((callee.property as AstNode).name as string);
      callee = callee.object as AstNode;
    } else break;
  }
  return { root: callee.type === 'Identifier' ? (callee.name as string) : undefined, modifiers };
}

function classifyCall(call: AstNode): { kind: 'test' | 'suite'; skipped: boolean } | undefined {
  const { root, modifiers } = calleeChain(call);
  if (root === undefined) return undefined;
  const kind = TEST_NAMES.has(root) ? 'test' : SUITE_NAMES.has(root) ? 'suite' : undefined;
  if (kind === undefined) return undefined;
  return { kind, skipped: SKIPPED_NAMES.has(root) || modifiers.some((m) => SKIPPING_MODIFIERS.has(m)) };
}

function leadingCommentText(comments: Comment[], line: number): string {
  const parts: string[] = [];
  let cursor = line;
  for (let i = comments.length - 1; i >= 0; i--) {
    const c = comments[i];
    if (c.loc.end.line >= line) continue;
    if (c.loc.end.line !== cursor - 1) break;
    parts.unshift(c.value);
    cursor = c.loc.start.line;
  }
  return parts.join('\n');
}

interface Row {
  title: string;
  citationText: string;
}

interface RawBlock {
  kind: 'test' | 'suite';
  line: number;
  endLine: number;
  range: [number, number];
  skipped: boolean;
  rows: Row[];
}

function collectBlocks(source: ScopedSource): RawBlock[] {
  const blocks: RawBlock[] = [];
  walk(source.ast, (node, ancestors) => {
    if (node.type !== 'CallExpression') return;
    // In it.each(table)(title, fn) and it.skipIf(cond)(title, fn) the inner call only builds the test; the outer call carries the title.
    const parent = ancestors[ancestors.length - 1];
    if (parent?.type === 'CallExpression' && parent.callee === node) return;
    const info = classifyCall(node);
    if (!info) return;
    const template = titleText(argAt(node, 0));
    const table = eachTable(node, TABLE_METHODS);
    const rows = table === undefined ? undefined : tableRows(source, table);
    const titles = rows === undefined ? [{ title: template, citation: template }] : rows.map((row, index) => rowTitle(source, template, row, index));
    const line = node.loc.start.line;
    const comment = leadingCommentText(source.comments, line);
    blocks.push({
      kind: info.kind,
      line,
      endLine: node.loc.end.line,
      range: node.range,
      skipped: info.skipped,
      rows: titles.map(({ title, citation }) => ({ title, citationText: `${citation}\n${comment}` })),
    });
  });
  return blocks;
}

const TS_WRAPPERS = new Set(['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'TSTypeAssertion']);

function constantNode(source: ScopedSource, node: unknown, depth = 0): AstNode | undefined {
  if (!isNode(node) || depth > MAX_PATH) return undefined;
  if (TS_WRAPPERS.has(node.type)) return constantNode(source, node.expression, depth + 1);
  return node.type === 'Identifier' ? constantNode(source, constantInit(source, node), depth + 1) : node;
}

function constantInit(source: ScopedSource, id: AstNode): unknown {
  const def = stableVariable(source, id)?.defs[0];
  if (def?.type !== 'Variable') return undefined;
  const declarator = def.node as unknown as AstNode;
  return identifierName(declarator.id) === undefined ? undefined : declarator.init;
}

function tableRows(source: ScopedSource, table: unknown, depth = 0): Array<AstNode | undefined> | undefined {
  const array = constantNode(source, table);
  if (array?.type !== 'ArrayExpression' || depth > MAX_PATH) return undefined;
  const rows: Array<AstNode | undefined> = [];
  for (const element of array.elements as Array<AstNode | null>) {
    if (element?.type !== 'SpreadElement') rows.push(element ?? undefined);
    else {
      const spread = tableRows(source, element.argument, depth + 1);
      if (spread === undefined) return undefined;
      rows.push(...spread);
    }
  }
  return rows;
}

function pathNode(source: ScopedSource, start: AstNode | undefined, keys: string[]): AstNode | undefined {
  let node = start;
  for (const key of keys) {
    const at = constantNode(source, node);
    if (at?.type === 'ArrayExpression') node = elementAt(at, key);
    else if (at?.type === 'ObjectExpression') {
      const property = (at.properties as AstNode[]).find((p) => p.type === 'Property' && staticKey(p.key, p.computed) === key);
      node = property?.value as AstNode | undefined;
    } else return undefined;
  }
  return node;
}

function primitive(source: ScopedSource, node: unknown): string | number | boolean | null | undefined {
  const at = constantNode(source, node);
  if (at?.type === 'UnaryExpression' && at.operator === '-') {
    const n = primitive(source, at.argument);
    return typeof n === 'number' ? -n : undefined;
  }
  if (at?.type === 'Literal' && (at.value === null || ['string', 'number', 'boolean'].includes(typeof at.value))) {
    return at.value as string | number | boolean | null;
  }
  return literalText(at);
}

const RENDER: Readonly<Record<string, (value: string | number | boolean | null) => string | undefined>> = Object.freeze({
  s: String,
  d: (v) => (typeof v === 'number' ? String(v) : undefined),
  f: (v) => (typeof v === 'number' ? String(v) : undefined),
  i: (v) => (typeof v === 'number' ? String(Math.trunc(v)) : undefined),
  j: (v) => JSON.stringify(v),
  o: (v) => JSON.stringify(v),
  O: (v) => JSON.stringify(v),
  c: () => '',
  $: String,
});

// After a number the title itself wrote, a value would read as more of that claim list.
const ENDS_IN_CLAIM_LIST = /\d(\s*,\s*|\s*\/\s*|\s+and\s+|\s+)?$/i;

interface RowValues {
  source: ScopedSource;
  row: AstNode | undefined;
  items: Array<AstNode | undefined> | undefined;
  index: number;
  next: number;
}

const INDEX_PLACEHOLDERS: Readonly<Record<string, (index: number) => string>> = Object.freeze({
  '%%': () => '%',
  '%#': (index) => String(index),
  '%$': (index) => String(index + 1),
});

function placeholderText(values: RowValues, text: string, key: string | undefined): string | undefined {
  if (text in INDEX_PLACEHOLDERS) return INDEX_PLACEHOLDERS[text](values.index);
  const node = key === undefined
    ? values.items?.[values.next++]
    : pathNode(values.source, /^\d/.test(key) ? values.row : values.items?.[0], key.split('.'));
  const value = node === undefined ? undefined : primitive(values.source, node);
  return value === undefined ? undefined : RENDER[key === undefined ? text[1] : '$'](value);
}

// Vitest's title placeholders, read from the row's literal values; one this check cannot read stays as written.
function rowTitle(source: ScopedSource, template: string, row: AstNode | undefined, index: number): { title: string; citation: string } {
  const literalRow = constantNode(source, row);
  const items = literalRow?.type === 'ArrayExpression' ? tableRows(source, literalRow) : literalRow ? [literalRow] : undefined;
  const values: RowValues = { source, row: literalRow, items, index, next: 0 };
  let title = '';
  let citation = '';
  let last = 0;
  for (const match of template.matchAll(/%%|%[#$sdifjoOc]|\$([$\p{ID_Continue}.]+)/gu)) {
    const segment = template.slice(last, match.index);
    last = match.index + match[0].length;
    const rendered = placeholderText(values, match[0], match[1]);
    const breaksList = rendered !== undefined && ENDS_IN_CLAIM_LIST.test(segment);
    title += segment + (rendered ?? match[0]);
    citation += segment + (breaksList ? '; ' : '') + (rendered ?? match[0]);
  }
  const tail = template.slice(last);
  return { title: title + tail, citation: citation + tail };
}

function encloses(outer: RawBlock, inner: { range: [number, number] }): boolean {
  return outer.range[0] <= inner.range[0] && inner.range[1] <= outer.range[1] && outer !== inner;
}

// One block per test vitest runs, in its order: a table gives a block per row, and a test inside a describe table one per suite row.
export function findTestBlocks(source: string, file?: string): TestBlock[] {
  const blocks = collectBlocks(parseScoped(source, file));
  const suites = blocks.filter((b) => b.kind === 'suite');
  return blocks
    .filter((b) => b.kind === 'test')
    .flatMap((test) => {
      const enclosing = suites.filter((s) => encloses(s, test));
      const contexts = enclosing.reduce((texts, suite) => texts.flatMap((t) => suite.rows.map((r) => `${t}\n${r.citationText}`)), ['']);
      const skipped = test.skipped || enclosing.some((s) => s.skipped);
      return contexts.flatMap((context) =>
        test.rows.map((row) => ({
          title: row.title,
          line: test.line,
          endLine: test.endLine,
          claims: scanTestCitations(`${row.citationText}${context}`).claims,
          skipped,
        })),
      );
    });
}

const argAt = (call: AstNode, index: number) => (call.arguments as AstNode[])[index];

const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

const isFunction = (n: unknown): n is AstNode => isNode(n) && FUNCTION_TYPES.has(n.type);

const identifierName = (n: unknown): string | undefined =>
  isNode(n) && n.type === 'Identifier' ? (n.name as string) : undefined;

const NAMED_FUNCTION_READERS: Readonly<Record<string, (node: AstNode) => [unknown, unknown]>> = Object.freeze({
  FunctionDeclaration: (node) => [node.id, node],
  VariableDeclarator: (node) => [node.id, node.init],
  Property: (node) => [node.key, node.value],
  MethodDefinition: (node) => [node.key, node.value],
  PropertyDefinition: (node) => [node.key, node.value],
});

function namedFunction(node: AstNode): { name: string; fn: AstNode } | undefined {
  const reader = NAMED_FUNCTION_READERS[node.type];
  if (!reader) return undefined;
  const [id, fn] = reader(node);
  const name = identifierName(id);
  return name !== undefined && isFunction(fn) ? { name, fn } : undefined;
}

export interface SourceFile {
  path: string;
  text: string;
}

type ScopeManager = ReturnType<typeof parseForESLint>['scopeManager'];
type Reference = ScopeManager['scopes'][number]['references'][number];
type Variable = NonNullable<Reference['resolved']>;

interface ScopedSource extends ParsedSource {
  file: string;
  parents: Map<AstNode, AstNode>;
  references: Map<unknown, Reference>;
}

function parseScoped(source: string, file = 'this file'): ScopedSource {
  const { ast, scopeManager } = parseOrExplain(() => parseForESLint(source, PARSE_OPTIONS), file);
  const program = ast as unknown as AstNode;
  const parents = new Map<AstNode, AstNode>();
  walk(program, (node, ancestors) => {
    const parent = ancestors[ancestors.length - 1];
    if (parent) parents.set(node, parent);
  });
  const references = new Map<unknown, Reference>();
  for (const scope of scopeManager.scopes) for (const reference of scope.references) references.set(reference.identifier, reference);
  return {
    ast: program,
    comments: ast.comments as unknown as Comment[],
    tokens: ast.tokens as unknown as ParsedSource['tokens'],
    file,
    parents,
    references,
  };
}

const EACH = Symbol('each');
type PathStep = string | typeof EACH;

const MAX_PATH = 8;

const pathText = (path: readonly PathStep[]) =>
  path.map((step) => (step === EACH ? '[]' : /^[A-Za-z_$][\w$]*$/.test(step) ? `.${step}` : `[${JSON.stringify(step)}]`)).join('');

interface ParameterValue {
  fn: AstNode;
  name: string;
  index: number;
  path: PathStep[];
}

type Value = AstNode | ParameterValue;

type Read = (node: unknown, path: PathStep[]) => Value[];

function staticKey(key: unknown, computed: unknown): string | undefined {
  if (!isNode(key)) return undefined;
  if (key.type === 'Literal' && (typeof key.value === 'string' || typeof key.value === 'number')) return String(key.value);
  return computed ? undefined : identifierName(key);
}

const isObjectLiteral = (value: Value): value is AstNode => isNode(value) && value.type === 'ObjectExpression';

const mayDefine = (object: AstNode, key: string) =>
  (object.properties as AstNode[]).some((p) => p.type === 'SpreadElement' || staticKey(p.key, p.computed) === key);

// A spread this check cannot read is taken not to name the key, as { command, ...answered } handed to the runner does not.
function propertyValues(object: AstNode, key: string, rest: PathStep[], read: Read): Value[] {
  const found: Value[] = [];
  for (const property of [...(object.properties as AstNode[])].reverse()) {
    if (property.type === 'Property') {
      if (property.kind === 'init' && staticKey(property.key, property.computed) === key) return [...found, ...read(property.value, rest)];
      continue;
    }
    const spread = read(property.argument, []).filter(isObjectLiteral);
    const defining = spread.filter((source) => mayDefine(source, key));
    found.push(...defining.flatMap((source) => read(source, [key, ...rest])));
    if (spread.length > 0 && defining.length === spread.length) return found;
  }
  return found;
}

function elementAt(array: AstNode, index: string): AstNode | undefined {
  const elements = (array.elements as Array<AstNode | null>).slice(0, Number(index) + 1);
  return /^\d+$/.test(index) && !elements.some((e) => e?.type === 'SpreadElement') ? (elements[Number(index)] ?? undefined) : undefined;
}

const constantTruth = (test: AstNode): boolean | undefined => (test.type === 'Literal' ? Boolean(test.value) : undefined);

const ARRAY_BUILDERS = new Set(['map', 'flatMap']);
const ITERATORS = new Set([...ARRAY_BUILDERS, 'forEach']);

const memberMethod = (call: AstNode): string | undefined =>
  (call.callee as AstNode).type === 'MemberExpression' ? calleeName(call.callee as AstNode) : undefined;

function returnedExpressions(fn: AstNode): AstNode[] {
  const body = fn.body as AstNode;
  if (body.type !== 'BlockStatement') return [body];
  const returned: AstNode[] = [];
  walk(body, (node, ancestors) => {
    if (node.type === 'ReturnStatement' && isNode(node.argument) && !ancestors.some(isFunction)) returned.push(node.argument);
  });
  return returned;
}

function builtElements(call: AstNode, path: PathStep[], read: Read): Value[] {
  const method = memberMethod(call);
  const fn = argAt(call, 0);
  if (method === undefined || !ARRAY_BUILDERS.has(method) || !isFunction(fn)) return [];
  const rest = path.slice(1);
  if (method === 'map') return returnedExpressions(fn).flatMap((returned) => read(returned, rest));
  const producesArray = (v: Value) => isNode(v) && (v.type === 'ArrayExpression' || (v.type === 'CallExpression' && ARRAY_BUILDERS.has(memberMethod(v) ?? '')));
  return returnedExpressions(fn).flatMap((returned) => read(returned, []).flatMap((v) => (producesArray(v) ? read(v, path) : reread(v, rest, read))));
}

const reread = (value: Value, path: PathStep[], read: Read): Value[] => (path.length === 0 ? [value] : isNode(value) ? read(value, path) : []);

const unwrapped = (node: AstNode, path: PathStep[], read: Read) => read(node.expression, path);

const VALUE_READERS: Readonly<Record<string, (node: AstNode, path: PathStep[], read: Read) => Value[]>> = Object.freeze({
  TSAsExpression: unwrapped,
  TSSatisfiesExpression: unwrapped,
  TSNonNullExpression: unwrapped,
  TSTypeAssertion: unwrapped,
  ChainExpression: unwrapped,
  ConditionalExpression: (node, path, read) => {
    const truth = constantTruth(node.test as AstNode);
    if (truth !== undefined) return read(truth ? node.consequent : node.alternate, path);
    return [...read(node.consequent, path), ...read(node.alternate, path)];
  },
  MemberExpression: (node, path, read) => {
    const key = staticKey(node.property, node.computed);
    return key === undefined ? [] : read(node.object, [key, ...path]);
  },
  ObjectExpression: (node, [first, ...rest], read) => {
    if (first === undefined) return [node];
    return typeof first === 'string' ? propertyValues(node, first, rest, read) : [];
  },
  ArrayExpression: (node, path, read) => {
    if (path.length === 0) return [node];
    if (path[0] !== EACH) return read(elementAt(node, path[0]), path.slice(1));
    return (node.elements as Array<AstNode | null>).flatMap((element) =>
      element?.type === 'SpreadElement' ? read(element.argument, path) : read(element, path.slice(1)),
    );
  },
  CallExpression: (node, path, read) => (path.length === 0 ? [node] : path[0] === EACH ? builtElements(node, path, read) : []),
});

const PATTERN_READERS: Readonly<Record<string, (pattern: AstNode, id: unknown) => PathStep[] | undefined>> = Object.freeze({
  AssignmentPattern: (pattern, id) => patternPath(pattern.left, id),
  ArrayPattern: (pattern, id) => {
    const elements = pattern.elements as unknown[];
    const index = elements.findIndex((element) => patternPath(element, id) !== undefined);
    return index === -1 ? undefined : [String(index), ...patternPath(elements[index], id)!];
  },
  ObjectPattern: (pattern, id) => {
    for (const property of pattern.properties as AstNode[]) {
      const inner = property.type === 'Property' ? patternPath(property.value, id) : undefined;
      if (inner === undefined) continue;
      const key = staticKey(property.key, property.computed);
      return key === undefined ? undefined : [key, ...inner];
    }
    return undefined;
  },
});

function patternPath(pattern: unknown, id: unknown): PathStep[] | undefined {
  if (pattern === id) return [];
  const reader = isNode(pattern) ? PATTERN_READERS[pattern.type] : undefined;
  return reader?.(pattern as AstNode, id);
}

const MUTATORS = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin']);

function assignsInto(id: AstNode, parent: AstNode | undefined): boolean {
  if (parent?.type !== 'CallExpression' || argAt(parent, 0) !== id) return false;
  const callee = parent.callee as AstNode;
  return callee.type === 'MemberExpression' && identifierName(callee.object) === 'Object' && calleeName(callee) === 'assign';
}

function callsMutator(source: ScopedSource, parent: AstNode | undefined): boolean {
  if (parent?.type !== 'MemberExpression') return false;
  const call = source.parents.get(parent);
  return call?.type === 'CallExpression' && call.callee === parent && MUTATORS.has(calleeName(parent) ?? '');
}

function outermostMember(source: ScopedSource, id: AstNode): { node: AstNode; parent: AstNode | undefined } {
  let node = id;
  let parent = source.parents.get(node);
  while (parent?.type === 'MemberExpression' && parent.object === node) {
    node = parent;
    parent = source.parents.get(node);
  }
  return { node, parent };
}

const isWrittenTo = (node: AstNode, parent: AstNode | undefined) =>
  (parent?.type === 'AssignmentExpression' && parent.left === node) ||
  parent?.type === 'UpdateExpression' ||
  (parent?.type === 'UnaryExpression' && parent.operator === 'delete');

function changesMember(source: ScopedSource, id: AstNode): boolean {
  const parent = source.parents.get(id);
  if (assignsInto(id, parent) || callsMutator(source, parent)) return true;
  if (parent?.type !== 'MemberExpression') return false;
  const member = outermostMember(source, id);
  return isWrittenTo(member.node, member.parent);
}

const isChanged = (source: ScopedSource, variable: Variable) =>
  variable.references.some((r) => (r.isWrite() && !r.init) || changesMember(source, r.identifier as unknown as AstNode));

const EACH_METHOD: ReadonlySet<string> = new Set(['each']);
const TABLE_METHODS: ReadonlySet<string> = new Set(['each', 'for']);

function eachTable(call: AstNode, methods: ReadonlySet<string>): AstNode | undefined {
  const inner = call.callee as AstNode;
  if (inner.type !== 'CallExpression' || (inner.callee as AstNode).type !== 'MemberExpression') return undefined;
  if (!methods.has(calleeName(inner.callee as AstNode) ?? '')) return undefined;
  const { root } = calleeChain(inner);
  return root !== undefined && (TEST_NAMES.has(root) || SUITE_NAMES.has(root)) ? argAt(inner, 0) : undefined;
}

function callbackValues(call: AstNode, fn: AstNode, index: number, path: PathStep[], read: Read): Value[] {
  const table = eachTable(call, EACH_METHOD);
  if (table !== undefined) {
    return read(table, [EACH]).flatMap((row) => {
      if (isNode(row) && row.type === 'ArrayExpression') return read(row, [String(index), ...path]);
      return index === 0 ? reread(row, path, read) : [];
    });
  }
  const method = memberMethod(call);
  if (method === undefined || !ITERATORS.has(method) || argAt(call, 0) !== fn || index !== 0) return [];
  return read((call.callee as AstNode).object, [EACH, ...path]);
}

function functionName(source: ScopedSource, fn: AstNode): string | undefined {
  for (const node of [fn, source.parents.get(fn)]) {
    const named = node && namedFunction(node);
    if (named?.fn === fn) return named.name;
  }
  return undefined;
}

function parameterValues(source: ScopedSource, fn: AstNode, id: unknown, path: PathStep[], read: Read, changed: boolean): Value[] {
  const params = (fn.params as AstNode[]).filter((param) => identifierName(param) !== 'this');
  const index = params.findIndex((param) => patternPath(param, id) !== undefined);
  if (index === -1) return [];
  const inner = [...patternPath(params[index], id)!, ...path];
  const call = source.parents.get(fn);
  if (call?.type === 'CallExpression' && (call.arguments as AstNode[]).includes(fn)) {
    return changed ? [] : callbackValues(call, fn, index, inner, read);
  }
  const name = functionName(source, fn);
  return name === undefined ? [] : [{ fn, name, index, path: inner }];
}

function variableValues(source: ScopedSource, declarator: AstNode, id: unknown, path: PathStep[], read: Read): Value[] {
  const inner = patternPath(declarator.id, id);
  if (inner === undefined) return [];
  const declaration = source.parents.get(declarator);
  const loop = declaration && source.parents.get(declaration);
  if (loop?.type === 'ForOfStatement' && loop.left === declaration) return read(loop.right, [EACH, ...inner, ...path]);
  return read(declarator.init, [...inner, ...path]);
}

function stableVariable(source: ScopedSource, id: AstNode): Variable | undefined {
  const variable = source.references.get(id)?.resolved;
  return variable && variable.defs.length === 1 && !isChanged(source, variable) ? variable : undefined;
}

function identifierValues(source: ScopedSource, id: AstNode, path: PathStep[], read: Read): Value[] {
  const variable = source.references.get(id)?.resolved;
  const def = variable?.defs.length === 1 ? variable.defs[0] : undefined;
  if (def === undefined) return [];
  const changed = isChanged(source, variable!);
  if (def.type === 'Variable' && !changed) return variableValues(source, def.node as unknown as AstNode, def.name, path, read);
  if (def.type === 'Parameter') return parameterValues(source, def.node as unknown as AstNode, def.name, path, read, changed);
  return [];
}

function valuesOf(source: ScopedSource, start: unknown, startPath: PathStep[]): Value[] {
  const reading = new Map<AstNode, Set<string>>();
  const read: Read = (node, path) => {
    if (!isNode(node) || path.length > MAX_PATH) return [];
    const key = pathText(path);
    const active = reading.get(node) ?? new Set<string>();
    if (active.has(key)) return [];
    reading.set(node, active.add(key));
    try {
      if (node.type === 'Identifier') return identifierValues(source, node, path, read);
      const reader = VALUE_READERS[node.type];
      return reader ? reader(node, path, read) : path.length === 0 ? [node] : [];
    } finally {
      active.delete(key);
    }
  };
  return read(start, startPath);
}

interface Slot {
  index: number;
  path: PathStep[];
}

type Slots = ReadonlyMap<string, Slot>;

const slotText = (slot: Slot) => `${slot.index}${pathText(slot.path)}`;

// A reader that knew only the library's own names would miss every verb a game's own dispatch helpers pass on.
export interface DispatchWrappers {
  byName: ReadonlyMap<string, Slots>;
  byFunction: ReadonlyMap<string, Slots>;
  files: ReadonlySet<string>;
  involved: ReadonlySet<string>;
  exported: (file: string, name: string) => Slots | undefined;
}

const NO_SLOTS: Slots = new Map();

export const NO_DISPATCH_WRAPPERS: DispatchWrappers = Object.freeze({
  byName: new Map(),
  byFunction: new Map(),
  files: new Set<string>(),
  involved: new Set<string>(),
  exported: () => undefined,
});

export function resolveScript(path: string, exists: (path: string) => boolean): string | undefined {
  const stem = path.replace(/\.(m|c)?js$/, '');
  const candidates = [
    path,
    ...['.ts', '.mts', '.cts', '.js', '.mjs'].map((ext) => `${stem}${ext}`),
    ...['/index.ts', '/index.js'].map((index) => `${path}${index}`),
  ];
  return candidates.find(exists);
}

interface Import {
  specifier: string;
  name: string;
}

interface Passed {
  from: string | undefined;
  name: string;
}

type Export = { fn: AstNode } | Passed;

interface ModuleExports {
  named: Map<string, Export>;
  star: Array<string | undefined>;
}

const moduleName = (node: unknown): string => identifierName(node) ?? literalText(node) ?? '';

const isRelative = (specifier: string) => ['.', '..'].includes(specifier) || /^\.\.?\//.test(specifier);

function resolveImport(file: string, specifier: unknown, files: ReadonlySet<string>): string | undefined {
  if (typeof specifier !== 'string' || !isRelative(specifier)) return undefined;
  return resolveScript(posix.join(posix.dirname(file), specifier).replace(/\/$/, ''), (path) => files.has(path));
}

const IMPORTED_NAMES: Readonly<Record<string, (specifier: AstNode) => string>> = Object.freeze({
  ImportSpecifier: (specifier) => moduleName(specifier.imported),
  ImportDefaultSpecifier: () => 'default',
});

function importOf(source: ScopedSource, id: AstNode): Import | undefined {
  const def = source.references.get(id)?.resolved?.defs[0];
  const declaration = def?.parent as unknown as AstNode | undefined;
  if (def?.type !== 'ImportBinding' || declaration?.type !== 'ImportDeclaration') return undefined;
  const specifier = def.node as unknown as AstNode;
  const name = IMPORTED_NAMES[specifier.type]?.(specifier);
  return name === undefined ? undefined : { specifier: (declaration.source as AstNode).value as string, name };
}

function bindingExport(source: ScopedSource, id: unknown, files: ReadonlySet<string>): Export | undefined {
  if (!isNode(id) || id.type !== 'Identifier') return undefined;
  const fn = localFunction(source, id);
  if (fn) return { fn };
  const imported = importOf(source, id);
  return imported && { from: resolveImport(source.file, imported.specifier, files), name: imported.name };
}

type ExportReader = (node: AstNode, module: ModuleExports, source: ScopedSource, files: ReadonlySet<string>) => void;

const exportedFrom = (node: AstNode, source: ScopedSource, files: ReadonlySet<string>) =>
  resolveImport(source.file, (node.source as AstNode | null)?.value, files);

function declaredFunctions(declaration: AstNode | null): Array<{ name: string; fn: AstNode }> {
  if (declaration === null) return [];
  const declarators = declaration.type === 'VariableDeclaration' ? (declaration.declarations as AstNode[]) : [declaration];
  return declarators.flatMap((node) => namedFunction(node) ?? []);
}

const EXPORT_READERS: Readonly<Record<string, ExportReader>> = Object.freeze({
  ExportAllDeclaration: (node, module, source, files) => {
    if (node.exported === null) module.star.push(exportedFrom(node, source, files));
  },
  ExportDefaultDeclaration: (node, module, source, files) => {
    const declared = isFunction(node.declaration) ? { fn: node.declaration } : bindingExport(source, node.declaration, files);
    if (declared) module.named.set('default', declared);
  },
  ExportNamedDeclaration: (node, module, source, files) => {
    for (const { name, fn } of declaredFunctions(node.declaration as AstNode | null)) module.named.set(name, { fn });
    for (const specifier of node.specifiers as AstNode[]) {
      const local = specifier.local as AstNode;
      const target = node.source ? { from: exportedFrom(node, source, files), name: moduleName(local) } : bindingExport(source, local, files);
      if (target) module.named.set(moduleName(specifier.exported), target);
    }
  },
});

function moduleExports(source: ScopedSource, files: ReadonlySet<string>): ModuleExports {
  const module: ModuleExports = { named: new Map(), star: [] };
  for (const node of source.ast.body as AstNode[]) EXPORT_READERS[node.type]?.(node, module, source, files);
  return module;
}

const functionKey = (file: string, fn: AstNode) => `${file}:${fn.range[0]}`;

interface FileFunction {
  file: string;
  fn: AstNode;
}

function exportedFunctions(exportsOf: (file: string) => ModuleExports, file: string, name: string, seen = new Set<string>()): FileFunction[] {
  const key = `${file}:${name}`;
  if (seen.has(key)) return [];
  seen.add(key);
  const module = exportsOf(file);
  const target = module.named.get(name);
  if (target && 'fn' in target) return [{ file, fn: target.fn }];
  // export * never passes on a default export.
  const passed = target ? [target] : name === 'default' ? [] : module.star.map((from) => ({ from, name }));
  return passed.flatMap((next) => (next.from === undefined ? [] : exportedFunctions(exportsOf, next.from, next.name, seen)));
}

function localFunction(source: ScopedSource, id: AstNode): AstNode | undefined {
  const def = stableVariable(source, id)?.defs[0];
  if (def?.type === 'FunctionName') return def.node as unknown as AstNode;
  const declarator = def?.type === 'Variable' ? (def.node as unknown as AstNode) : undefined;
  return declarator && declarator.id === def?.name && isFunction(declarator.init) ? declarator.init : undefined;
}

interface Carrier {
  node: unknown;
  path: PathStep[];
}

type Carriers = (source: ScopedSource, call: AstNode, wrappers: DispatchWrappers) => Carrier[];

function importedSlots(file: string, imported: Import, wrappers: DispatchWrappers): Slots | undefined {
  if (isBuiltin(imported.specifier)) return NO_SLOTS;
  const from = resolveImport(file, imported.specifier, wrappers.files);
  return from === undefined ? undefined : wrappers.exported(from, imported.name);
}

function localSlots(source: ScopedSource, callee: AstNode, wrappers: DispatchWrappers): Slots | undefined {
  const local = callee.type === 'Identifier' && wrappers.files.has(source.file) ? localFunction(source, callee) : undefined;
  return local && (wrappers.byFunction.get(functionKey(source.file, local)) ?? NO_SLOTS);
}

function namedSlots(callee: AstNode, imported: Import | undefined, wrappers: DispatchWrappers): Slot[] {
  const name = (imported?.name === 'default' ? undefined : imported?.name) ?? calleeName(callee) ?? '';
  const slots = [...(wrappers.byName.get(name) ?? NO_SLOTS).values()];
  // x.play(...) is a test table's, not a helper of the project's own that takes the move inside an object.
  const isEntryPoint = callee.type === 'MemberExpression' && ENTRY_POINT_NAMES.includes(name);
  return isEntryPoint ? slots.filter((slot) => slot.path.length === 0) : slots;
}

function calleeSlots(source: ScopedSource, callee: AstNode, wrappers: DispatchWrappers): Slot[] {
  const imported = callee.type === 'Identifier' ? importOf(source, callee) : undefined;
  const bound = imported ? importedSlots(source.file, imported, wrappers) : localSlots(source, callee, wrappers);
  return bound ? [...bound.values()] : namedSlots(callee, imported, wrappers);
}

const helperCarriers = (source: ScopedSource, call: AstNode, wrappers: DispatchWrappers): Carrier[] =>
  calleeSlots(source, call.callee as AstNode, wrappers).map((slot) => ({ node: argAt(call, slot.index), path: slot.path }));

const carriedValues = (source: ScopedSource, call: AstNode, carriers: Carriers, wrappers: DispatchWrappers): Value[] =>
  carriers(source, call, wrappers).flatMap((carrier) => valuesOf(source, carrier.node, carrier.path));

function mentionsAny(text: string, names: Iterable<string>): boolean {
  for (const name of names) if (text.includes(name)) return true;
  return false;
}

interface ValueImport {
  from: string;
  names: string[];
}

function importedValueNames(clause: ts.ImportClause | undefined): string[] {
  if (!clause || clause.isTypeOnly) return [];
  const bindings = clause.namedBindings;
  const named = !bindings ? [] : ts.isNamespaceImport(bindings) ? ['*'] : bindings.elements.filter((e) => !e.isTypeOnly).map((e) => (e.propertyName ?? e.name).text);
  return clause.name ? ['default', ...named] : named;
}

function passedValueNames(declaration: ts.ExportDeclaration): string[] {
  const clause = declaration.exportClause;
  if (declaration.isTypeOnly) return [];
  if (!clause || ts.isNamespaceExport(clause)) return ['*'];
  return clause.elements.filter((e) => !e.isTypeOnly).map((e) => (e.propertyName ?? e.name).text);
}

function valueImport(file: string, statement: ts.Statement, files: ReadonlySet<string>): ValueImport[] {
  if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) return [];
  const specifier = statement.moduleSpecifier;
  const from = specifier && ts.isStringLiteral(specifier) ? resolveImport(file, specifier.text, files) : undefined;
  const names = ts.isImportDeclaration(statement) ? importedValueNames(statement.importClause) : passedValueNames(statement);
  return from === undefined || names.length === 0 ? [] : [{ from, names }];
}

// Parses only up to the last from '...', so a data file too deep to parse whole never is; the parser recovers if the cut lands mid-statement.
function valueImports(file: SourceFile, files: ReadonlySet<string>): ValueImport[] {
  const ends = ts
    .preProcessFile(file.text, true, false)
    .importedFiles.filter(({ pos }) => /\bfrom\s*$/.test(file.text.slice(Math.max(0, pos - 16), pos)))
    .map(({ end }) => end + 2);
  if (ends.length === 0) return [];
  const head = file.text.slice(0, Math.max(...ends));
  const tree = parseOrExplain(() => ts.createSourceFile(file.path, head, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS), file.path);
  return tree.statements.flatMap((statement) => valueImport(file.path, statement, files));
}

const passedFrom = (module: ModuleExports): string[] =>
  [...module.star, ...[...module.named.values()].map((target) => ('from' in target ? target.from : undefined))].filter((from) => from !== undefined);

// Only files naming a known helper are parsed, keeping huge data files from the parser; a name keeps every slot since tests declare many run helpers.
function findWrappers(sources: readonly SourceFile[], carriers: Carriers, seedNames: readonly string[]): DispatchWrappers {
  const texts = new Map(sources.map((file) => [file.path, file.text]));
  const parsed = new Map<string, ScopedSource>();
  const scoped = (path: string): ScopedSource => {
    const source = parsed.get(path) ?? parseScoped(texts.get(path)!, path);
    parsed.set(path, source);
    return source;
  };
  const modules = new Map<string, ModuleExports>();
  const exportsOf = (path: string): ModuleExports => {
    const module = modules.get(path) ?? moduleExports(scoped(path), wrappers.files);
    modules.set(path, module);
    return module;
  };
  const exported = (file: string, name: string): Slots | undefined => {
    const fns = exportedFunctions(exportsOf, file, name);
    if (fns.length === 0) return undefined;
    return new Map(fns.flatMap((target) => [...(wrappers.byFunction.get(functionKey(target.file, target.fn)) ?? NO_SLOTS)]));
  };
  const wrappers = {
    byName: new Map<string, Map<string, Slot>>(),
    byFunction: new Map<string, Map<string, Slot>>(),
    files: new Set(texts.keys()),
    involved: new Set<string>(),
    exported: (file: string, name: string) => exported(file, name),
  };
  const imports = new Map(sources.map((file) => [file.path, valueImports(file, wrappers.files)]));
  const helperFiles = new Set<string>();
  const takesHelper = ({ from, names }: ValueImport) =>
    helperFiles.has(from) && names.some((name) => name === '*' || (wrappers.exported(from, name)?.size ?? 0) > 0);
  const involves = (file: SourceFile) =>
    mentionsAny(file.text, [...seedNames, ...wrappers.byName.keys()]) || imports.get(file.path)!.some(takesHelper);
  const once = (set: Set<string>, key: string): boolean => {
    if (set.has(key)) return false;
    set.add(key);
    return true;
  };
  const add = (map: Map<string, Map<string, Slot>>, key: string, slot: Slot): boolean => {
    const slots = map.get(key) ?? new Map<string, Slot>();
    if (slots.has(slotText(slot))) return false;
    map.set(key, slots.set(slotText(slot), slot));
    return true;
  };
  for (let changed = true; changed; ) {
    changed = false;
    for (const file of sources) {
      if (!wrappers.involved.has(file.path) && !involves(file)) continue;
      if (once(wrappers.involved, file.path)) changed = true;
      const source = scoped(file.path);
      walk(source.ast, (node) => {
        if (node.type !== 'CallExpression') return;
        for (const value of carriedValues(source, node, carriers, wrappers)) {
          if (isNode(value)) continue;
          const slot = { index: value.index, path: value.path };
          const named = add(wrappers.byName, value.name, slot);
          if (add(wrappers.byFunction, functionKey(source.file, value.fn), slot) || named) changed = true;
          if (once(helperFiles, source.file)) changed = true;
        }
      });
      if (passedFrom(exportsOf(file.path)).some((from) => helperFiles.has(from)) && once(helperFiles, file.path)) changed = true;
    }
  }
  return wrappers;
}

// The `name` bindings each rules file exports as `export const name = rulesFor(...)`, so a game file that imports its rules can be read.
export interface RulesExports {
  files: ReadonlySet<string>;
  bindings: ReadonlySet<string>;
}

const NO_RULES_EXPORTS: RulesExports = { files: new Set(), bindings: new Set() };

const isRulesForCall = (node: unknown): boolean =>
  isNode(node) && node.type === 'CallExpression' && calleeName(node.callee as AstNode) === 'rulesFor';

export function findRulesExports(sources: readonly SourceFile[]): RulesExports {
  const bindings = new Set<string>();
  for (const { path, text } of sources) {
    if (!text.includes('rulesFor')) continue;
    walk(parseScoped(text, path).ast, (node) => {
      if (node.type !== 'ExportNamedDeclaration' || (node.declaration as AstNode | null)?.type !== 'VariableDeclaration') return;
      for (const declarator of (node.declaration as AstNode).declarations as AstNode[]) {
        const id = declarator.id as AstNode;
        if (id.type === 'Identifier' && isRulesForCall(declarator.init)) bindings.add(`${path}#${id.name as string}`);
      }
    });
  }
  return { files: new Set(sources.map((source) => source.path)), bindings };
}

function isRules(scoped: ScopedSource, node: AstNode, rules: RulesExports): boolean {
  if (isRulesForCall(node)) return true;
  if (node.type !== 'Identifier') return false;
  const imported = importOf(scoped, node);
  if (imported) return rules.bindings.has(`${resolveImport(scoped.file, imported.specifier, rules.files)}#${imported.name}`);
  const def = scoped.references.get(node)?.resolved?.defs[0];
  return def?.type === 'Variable' && isRulesForCall((def.node as unknown as AstNode).init);
}

// `const { game: defineGame } = rules` makes `defineGame(...)` a game call too.
function isTakenFromRules(scoped: ScopedSource, callee: AstNode, rules: RulesExports): boolean {
  const def = scoped.references.get(callee)?.resolved?.defs[0];
  const declarator = def?.node as unknown as AstNode | undefined;
  if (def?.type !== 'Variable' || (declarator!.id as AstNode).type !== 'ObjectPattern' || !isNode(declarator!.init)) return false;
  const property = ((declarator!.id as AstNode).properties as AstNode[]).find(
    (p) => p.type === 'Property' && (p.value as AstNode).type === 'Identifier' && (p.value as AstNode).name === callee.name,
  );
  return property !== undefined && ['game', 'world'].includes(staticKey(property.key, property.computed) ?? '') && isRules(scoped, declarator!.init, rules);
}

// A @boardsmith/engine/stepped game names its moves as the keys of `moves` in `rules.game({ ... })` or `rules.world({ ... })`.
function isRulesGameCall(scoped: ScopedSource, node: AstNode, rules: RulesExports): boolean {
  if (node.type !== 'CallExpression') return false;
  const callee = node.callee as AstNode;
  if (callee.type === 'Identifier') return isTakenFromRules(scoped, callee, rules);
  return callee.type === 'MemberExpression' && ['game', 'world'].includes(calleeName(callee) ?? '') && isRules(scoped, callee.object as AstNode, rules);
}

// Any other `.game({ moves })` or `.game({ ...config })` is read too, since a rules object the check cannot trace must not hide its moves.
function isOtherGameCall(scoped: ScopedSource, node: AstNode): boolean {
  if (!['game', 'world'].includes(calleeName(node.callee as AstNode) ?? '')) return false;
  return valuesOf(scoped, argAt(node, 0), []).some((config) => namesMoves(config) || spreads(config));
}

const namesMoves = (config: Value): boolean =>
  isObjectLiteral(config) &&
  (config.properties as AstNode[]).some((property) => property.type === 'Property' && staticKey(property.key, property.computed) === 'moves');

// A spread may carry `moves` the check cannot see.
const spreads = (config: Value): boolean =>
  isObjectLiteral(config) && (config.properties as AstNode[]).some((property) => property.type === 'SpreadElement');

function unreadableMoves(file: string | undefined): Error {
  return new Error(
    `${file ?? 'A rules file'}: the verbs check reads a game's moves only from an object written where rules.game is called ` +
      '(spreads of objects in the same file are fine), so it cannot tell which moves this game has. ' +
      'Write `rules.game({ ..., moves: { ... } })` in that file, listing each move by name; the moves themselves may be imported.',
  );
}

function moveKeys(scoped: ScopedSource, value: Value, file: string | undefined): string[] {
  if (!isObjectLiteral(value)) throw unreadableMoves(file);
  return (value.properties as AstNode[]).flatMap((property) => {
    if (property.type === 'SpreadElement') {
      const spread = valuesOf(scoped, property.argument, []);
      if (spread.length === 0) throw unreadableMoves(file);
      return spread.flatMap((inner) => moveKeys(scoped, inner, file));
    }
    const name = staticKey(property.key, property.computed);
    if (name === undefined) throw unreadableMoves(file);
    return [name];
  });
}

// The names of the moves a @boardsmith/engine/stepped game in this file declares; throws when the file builds a game whose moves it cannot read.
export function findSteppedMoves(source: string, file?: string, rules: RulesExports = NO_RULES_EXPORTS): string[] {
  if (!/\b(game|world)\b/.test(source)) return [];
  const moves = new Set<string>();
  const scoped = parseScoped(source, file);
  walk(scoped.ast, (node) => {
    if (node.type !== 'CallExpression' || argAt(node, 0) === undefined) return;
    if (!isRulesGameCall(scoped, node, rules) && !isOtherGameCall(scoped, node)) return;
    const configs = valuesOf(scoped, argAt(node, 0), []);
    if (!configs.some(isObjectLiteral)) throw unreadableMoves(file);
    const declared = valuesOf(scoped, argAt(node, 0), ['moves']);
    if (declared.length === 0 && configs.some((config) => namesMoves(config) || spreads(config))) throw unreadableMoves(file);
    for (const value of declared) moveKeys(scoped, value, file).forEach((name) => moves.add(name));
  });
  return [...moves];
}

// A test table's refusal is deliberately absent: a move only ever seen refused has not been shown to work.
const DISPATCH_ENTRY_POINTS: Readonly<Record<string, number>> = Object.freeze({ play: 1 });

export const DISPATCH_FORMS =
  "table.play(seat, 'move') or world.play(seat, 'move') from @boardsmith/engine/stepped/testing, " +
  "or a helper of the project's own under tests/ that passes the move name it is given to one of these. " +
  'The name may be written at the call, or come from an it.each row, a for...of, forEach, map or flatMap over a literal list, ' +
  'a field of an object literal, or either branch of a conditional';

const ENTRY_POINT_NAMES = Object.freeze(Object.keys(DISPATCH_ENTRY_POINTS));

function entryPointCarriers(call: AstNode, name: string): Carrier[] {
  return name in DISPATCH_ENTRY_POINTS ? [{ node: argAt(call, DISPATCH_ENTRY_POINTS[name]), path: [] }] : [];
}

const dispatchCarriers: Carriers = (source, call, wrappers) => {
  const name = calleeName(call.callee as AstNode);
  return name === undefined ? [] : [...entryPointCarriers(call, name), ...helperCarriers(source, call, wrappers)];
};

export function findDispatchWrappers(sources: readonly SourceFile[]): DispatchWrappers {
  return findWrappers(sources, dispatchCarriers, ENTRY_POINT_NAMES);
}

function skippedTestCheck(scoped: ScopedSource): (node: AstNode) => boolean {
  const ranges = collectBlocks(scoped)
    .filter((b) => b.skipped)
    .map((b) => b.range);
  return (node) => ranges.some(([start, end]) => start <= node.range[0] && node.range[1] <= end);
}

const literalDispatches = (scoped: ScopedSource, call: AstNode, wrappers: DispatchWrappers): string[] =>
  carriedValues(scoped, call, dispatchCarriers, wrappers).flatMap((value) => (isNode(value) ? (literalText(value) ?? []) : []));

export function findDispatches(
  source: string,
  file?: string,
  wrappers: DispatchWrappers = NO_DISPATCH_WRAPPERS,
): Array<{ verb: string; line: number }> {
  const scoped = parseScoped(source, file);
  const inSkipped = skippedTestCheck(scoped);
  const dispatches: Array<{ verb: string; line: number }> = [];
  walk(scoped.ast, (node) => {
    if (node.type !== 'CallExpression' || inSkipped(node)) return;
    for (const verb of literalDispatches(scoped, node, wrappers)) dispatches.push({ verb, line: node.loc.start.line });
  });
  return dispatches;
}

function namespaceMember(source: ScopedSource, node: AstNode): Import | undefined {
  if (node.type !== 'MemberExpression' || node.computed) return undefined;
  const def = source.references.get(node.object)?.resolved?.defs[0];
  const declaration = def?.parent as unknown as AstNode | undefined;
  const name = identifierName(node.property);
  if (def?.type !== 'ImportBinding' || (def.node as unknown as AstNode).type !== 'ImportNamespaceSpecifier' || name === undefined) return undefined;
  return { specifier: (declaration?.source as AstNode).value as string, name };
}

// A function a test file imports and never calls counts nothing (#1845).
export function findTestFileDispatchedVerbs(tests: readonly SourceFile[], sources: readonly SourceFile[], wrappers: DispatchWrappers): Set<string> {
  const texts = new Map([...sources, ...tests].map((file) => [file.path, file.text]));
  const files = new Set(texts.keys());
  const parsed = new Map<string, { source: ScopedSource; inSkipped: (node: AstNode) => boolean }>();
  const read = (path: string) => {
    const known = parsed.get(path);
    if (known) return known;
    const source = parseScoped(texts.get(path)!, path);
    const entry = { source, inSkipped: skippedTestCheck(source) };
    parsed.set(path, entry);
    return entry;
  };
  const modules = new Map<string, ModuleExports>();
  const exportsOf = (path: string): ModuleExports => {
    const module = modules.get(path) ?? moduleExports(read(path).source, files);
    modules.set(path, module);
    return module;
  };
  const functionsNamed = (source: ScopedSource, node: AstNode): FileFunction[] => {
    const imported = node.type === 'Identifier' ? importOf(source, node) : namespaceMember(source, node);
    if (imported) {
      const from = resolveImport(source.file, imported.specifier, files);
      return from === undefined ? [] : exportedFunctions(exportsOf, from, imported.name);
    }
    const local = node.type === 'Identifier' ? localFunction(source, node) : undefined;
    return local ? [{ file: source.file, fn: local }] : [];
  };
  const verbs = new Set<string>();
  const visited = new Set<string>();
  const visit = (path: string, root: AstNode): void => {
    const { source, inSkipped } = read(path);
    walk(root, (node) => {
      if (node.type !== 'CallExpression' || inSkipped(node)) return;
      for (const verb of literalDispatches(source, node, wrappers)) verbs.add(verb);
      for (const target of [node.callee, ...(node.arguments as AstNode[])].flatMap((n) => functionsNamed(source, n as AstNode))) {
        const key = functionKey(target.file, target.fn);
        if (visited.has(key)) continue;
        visited.add(key);
        visit(target.file, target.fn);
      }
    });
  };
  for (const test of tests) visit(test.path, read(test.path).source.ast);
  return verbs;
}

export function findDispatchedVerbs(source: string, file?: string, wrappers: DispatchWrappers = NO_DISPATCH_WRAPPERS): string[] {
  return [...new Set(findDispatches(source, file, wrappers).map((d) => d.verb))];
}

// A truly unreachable guard is proven by the compiler with never; otherwise whoever reaches it gets a message that tells them nothing.
const UNREACHABLE_WORDING =
  /\bunreachable\b|\bnot reachable\b|\bnever (?:be )?reached\b|\bshould(?: never|n't| not) (?:happen|occur)\b|\bcan(?:not|'t| never) happen\b|\bnever happens\b/i;

interface UnreachableGuard {
  line: number;
  text: string;
}

export function findUnreachableGuards(
  source: string,
  addedLines: ReadonlySet<number>,
  file?: string,
): UnreachableGuard[] {
  const parsed = parseSource(source, file);
  const hits = new Map<number, string>();
  const consider = (line: number, text: string) => {
    if (addedLines.has(line) && UNREACHABLE_WORDING.test(text) && !hits.has(line)) {
      hits.set(line, text.trim());
    }
  };
  for (const c of parsed.comments) consider(c.loc.start.line, c.value);
  walk(parsed.ast, (node) => {
    if (node.type === 'Literal' && typeof node.value === 'string') consider(node.loc.start.line, node.value);
    if (node.type === 'TemplateElement') {
      consider(node.loc.start.line, (node.value as { cooked: string }).cooked ?? '');
    }
  });
  return [...hits.entries()].sort(([a], [b]) => a - b).map(([line, text]) => ({ line, text }));
}
