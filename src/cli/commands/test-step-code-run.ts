// A guard or an unlisted test file is never mutation-tested, so one that runs the game's code would hide a behaviour test (#443, #485).
import { posix } from 'node:path';
import { isSameOrInside, mayBeSameOrInside } from '../lib/path-inside.js';
import { findDispatches, parseSource, resolveScript, walk, type AstNode, type DispatchWrappers } from './test-step-ast.js';

const CODE_RUNNING_MODULES = new Set(['@vue/test-utils', 'boardsmith/testing', 'boardsmith/next/testing']);

const MOUNTING_HELPERS = new Set(['renderAsSeat']);

// Scans may import literal constants only from here: a contrast check needs a TS palette, which a WebGL scene cannot read from CSS.
const THEME_CONSTANTS_DIR = 'src/ui/';

interface CodeRun {
  line: number;
  what: string;
}

export interface CodeRunContext {
  text(path: string): string | undefined;
  wrappers: DispatchWrappers;
}

type Statement = AstNode & { importKind?: string; exportKind?: string };

const isTypeOnlyImport = (node: Statement): boolean => {
  if (node.importKind === 'type' || node.exportKind === 'type') return true;
  const specifiers = (node.specifiers as Statement[] | undefined) ?? [];
  return node.type === 'ImportDeclaration' && specifiers.length > 0 && specifiers.every((s) => s.importKind === 'type');
};

const LOADING_VI_METHODS = new Set(['importActual', 'importMock']);
const AUTOMOCK_VI_METHODS = new Set(['mock', 'doMock']);
const FACTORY_TYPES = new Set(['ArrowFunctionExpression', 'FunctionExpression']);

// Only an inline function counts as a factory: an options object or a value of unseen shape still loads the real module.
function isLoadingCall(node: AstNode): boolean {
  if (node.type !== 'CallExpression') return false;
  const callee = node.callee as AstNode;
  if (callee.type === 'Identifier') return callee.name === 'require';
  if (callee.type !== 'MemberExpression' || (callee.object as AstNode).name !== 'vi') return false;
  const method = (callee.property as AstNode).name as string;
  if (LOADING_VI_METHODS.has(method)) return true;
  const factory = (node.arguments as AstNode[])[1];
  return AUTOMOCK_VI_METHODS.has(method) && (factory === undefined || !FACTORY_TYPES.has(factory.type));
}

function specifierText(node: AstNode | undefined): string | undefined {
  if (!node) return undefined;
  if (node.type === 'Literal') return typeof node.value === 'string' ? node.value : undefined;
  if (node.type !== 'TemplateLiteral') return undefined;
  const head = (node.quasis as Array<{ value: { cooked: string } }>)[0].value.cooked;
  return (node.expressions as AstNode[]).length === 0 ? head : `${head}*`;
}

function loadedModule(node: AstNode): string | undefined {
  if (isLoadingCall(node)) return specifierText((node.arguments as AstNode[])[0]);
  const loads = ['ImportDeclaration', 'ImportExpression', 'ExportNamedDeclaration', 'ExportAllDeclaration'];
  return loads.includes(node.type) ? specifierText(node.source as AstNode | undefined) : undefined;
}

function isImportGlob(node: AstNode): boolean {
  if (node.type !== 'CallExpression') return false;
  const callee = node.callee as AstNode;
  const object = callee.object as AstNode | undefined;
  return callee.type === 'MemberExpression' && object?.type === 'MetaProperty' &&
    (object.meta as AstNode).name === 'import' && (callee.property as AstNode).name === 'glob';
}

function propertyKey(property: AstNode): string | undefined {
  if (property.type !== 'Property' || property.computed) return undefined;
  const key = property.key as AstNode;
  const name = key.name ?? key.value;
  return typeof name === 'string' ? name : undefined;
}

function globOptions(node: AstNode | undefined): Map<string, AstNode> | undefined {
  if (!node) return new Map();
  if (node.type !== 'ObjectExpression') return undefined;
  const options = new Map<string, AstNode>();
  for (const property of node.properties as AstNode[]) {
    const name = propertyKey(property);
    if (name === undefined) return undefined;
    options.set(name, property.value as AstNode);
  }
  return options;
}

const optionIs = (options: Map<string, AstNode>, key: string, value: string): boolean =>
  options.get(key)?.type === 'Literal' && options.get(key)?.value === value;

const CODE_DIRS = ['src/', 'tests/'];

// Like vite, the pattern is joined to the importer's folder first, wildcards as plain segments, so docs/*/../.. cancels out.
function globReachesCode(pattern: string, file: string): boolean {
  const relative = pattern.startsWith('./') || pattern.startsWith('../');
  if (!relative && !pattern.startsWith('/')) return true;
  const joined = relative ? posix.join(posix.dirname(file), pattern) : posix.join('.', pattern.slice(1));
  // A .. left after the join has no fixed folder bounding it; a name like notes..md is reported too, the safe side.
  if (joined.includes('..')) return true;
  const fixed = joined.split(/[*?[{(]/)[0];
  const dir = fixed.slice(0, fixed.lastIndexOf('/') + 1);
  return CODE_DIRS.some((code) => mayBeSameOrInside(code, dir) || mayBeSameOrInside(dir, code));
}

function globCodeRun(node: AstNode, file: string): string | undefined {
  const [patternNode, optionsNode] = node.arguments as AstNode[];
  const options = globOptions(optionsNode);
  if (!options) {
    return "calls import.meta.glob with options this check cannot read; write them inline, as `{ query: '?raw', import: 'default' }` for a scan";
  }
  if (optionIs(options, 'query', '?raw') || optionIs(options, 'as', 'raw')) return undefined;
  if (options.has('base')) {
    return 'calls import.meta.glob with a `base` option this check does not follow; write the pattern relative to this file without `base`';
  }
  const elements = patternNode?.type === 'ArrayExpression' ? (patternNode.elements as AstNode[]) : [patternNode];
  const patterns = elements.map(specifierText);
  if (patterns.some((p) => p === undefined)) {
    return 'calls import.meta.glob with a pattern this check cannot read; write the pattern as a string literal';
  }
  const reached = (patterns as string[]).find((p) => !p.startsWith('!') && globReachesCode(p, file));
  return reached && `loads ${reached} with import.meta.glob`;
}

const TYPE_DECLARATIONS = new Set(['TSTypeAliasDeclaration', 'TSInterfaceDeclaration']);
const FUNCTION_DECLARATIONS = new Set(['FunctionDeclaration', 'TSDeclareFunction']);
const TYPE_WRAPPERS = new Set(['TSAsExpression', 'TSSatisfiesExpression', 'TSTypeAssertion', 'TSNonNullExpression']);
const INERT_INITIALIZERS = new Set(['ArrowFunctionExpression', 'FunctionExpression']);

interface InertModule {
  constants: Map<string, AstNode | null>;
  types: Set<string>;
  values: Set<string>;
  exports: Map<string, string>;
}

function declareNamed(module: InertModule, node: AstNode, exported: boolean): true {
  const name = (node.id as AstNode | null)?.name as string | undefined;
  if (name === undefined) return true;
  (TYPE_DECLARATIONS.has(node.type) ? module.types : module.values).add(name);
  if (exported) module.exports.set(name, name);
  return true;
}

function declareConstants(module: InertModule, node: AstNode, exported: boolean): boolean {
  for (const declarator of node.declarations as AstNode[]) {
    const id = declarator.id as AstNode;
    const init = declarator.init as AstNode | null;
    if (id.type !== 'Identifier') return false;
    if (init && !INERT_INITIALIZERS.has(init.type) && literalIdentifiers(init) === undefined) return false;
    module.constants.set(id.name as string, init);
    module.values.add(id.name as string);
    if (exported) module.exports.set(id.name as string, id.name as string);
  }
  return true;
}

function declare(module: InertModule, node: AstNode, exported: boolean): boolean {
  if (TYPE_DECLARATIONS.has(node.type) || FUNCTION_DECLARATIONS.has(node.type)) return declareNamed(module, node, exported);
  if (node.type === 'VariableDeclaration' && node.kind === 'const') return declareConstants(module, node, exported);
  return false;
}

function declareExport(module: InertModule, node: Statement): boolean {
  if (node.source) return isTypeOnlyImport(node);
  if (node.declaration) return declare(module, node.declaration as AstNode, true);
  for (const specifier of node.specifiers as AstNode[]) {
    const exported = specifier.exported as AstNode;
    module.exports.set((exported.name ?? exported.value) as string, (specifier.local as AstNode).name as string);
  }
  return true;
}

function readStatement(module: InertModule, node: Statement): boolean {
  switch (node.type) {
    case 'ImportDeclaration':
      return isTypeOnlyImport(node);
    case 'ExportNamedDeclaration':
      return declareExport(module, node);
    case 'EmptyStatement':
      return true;
    default:
      return declare(module, node, false);
  }
}

function readInertModule(text: string, path: string): InertModule | undefined {
  const module: InertModule = { constants: new Map(), types: new Set(), values: new Set(), exports: new Map() };
  const body = parseSource(text, path).ast.body as Statement[];
  return body.every((node) => readStatement(module, node)) ? module : undefined;
}

type LiteralReader = (node: AstNode, visit: (node: AstNode) => boolean, refs: string[]) => boolean;

const LITERAL_READERS: Readonly<Record<string, LiteralReader>> = Object.freeze({
  Literal: () => true,
  TemplateLiteral: (n) => (n.expressions as AstNode[]).length === 0,
  UnaryExpression: (n, visit) => (n.operator === '-' || n.operator === '+') && visit(n.argument as AstNode),
  Identifier: (n, _visit, refs) => refs.push(n.name as string) > 0,
  SpreadElement: (n, visit) => visit(n.argument as AstNode),
  ArrayExpression: (n, visit) => (n.elements as Array<AstNode | null>).every((e) => e === null || visit(e)),
  ObjectExpression: (n, visit) => (n.properties as AstNode[]).every((p) => p.type === 'SpreadElement' || isDataProperty(p)) &&
    (n.properties as AstNode[]).every((p) => visit(p.type === 'SpreadElement' ? p : (p.value as AstNode))),
});

const isDataProperty = (p: AstNode) => p.kind === 'init' && !p.method && (!p.computed || (p.key as AstNode).type === 'Literal');

function literalIdentifiers(node: AstNode): string[] | undefined {
  const refs: string[] = [];
  const visit = (n: AstNode): boolean => {
    if (TYPE_WRAPPERS.has(n.type)) return visit(n.expression as AstNode);
    const reader = LITERAL_READERS[n.type];
    return reader !== undefined && reader(n, visit, refs);
  };
  return visit(node) ? refs : undefined;
}

function isLiteralConstant(module: InertModule, name: string, seen = new Set<string>()): boolean {
  if (seen.has(name)) return true;
  seen.add(name);
  const init = module.constants.get(name);
  if (!init) return false;
  const refs = literalIdentifiers(init);
  return refs !== undefined && refs.every((ref) => ref === 'undefined' || isLiteralConstant(module, ref, seen));
}

function importsOnlyThemeConstants(node: AstNode, modulePath: string, context: CodeRunContext): boolean {
  if (node.type !== 'ImportDeclaration' || !isSameOrInside(THEME_CONSTANTS_DIR, modulePath)) return false;
  const specifiers = node.specifiers as Statement[];
  if (specifiers.length === 0 || specifiers.some((s) => s.type !== 'ImportSpecifier')) return false;
  const text = context.text(modulePath);
  const module = text === undefined ? undefined : readInertModule(text, modulePath);
  if (!module) return false;
  return specifiers.every((specifier) => {
    if (specifier.importKind === 'type') return true;
    const imported = specifier.imported as AstNode;
    const local = module.exports.get((imported.name ?? imported.value) as string);
    if (local === undefined) return false;
    return module.values.has(local) ? isLiteralConstant(module, local) : module.types.has(local);
  });
}

function codeRunByImport(
  node: AstNode,
  specifier: string,
  file: string,
  context: CodeRunContext,
  visited: Set<string>,
): string | undefined {
  if (isTypeOnlyImport(node as Statement)) return undefined;
  if (specifier.endsWith('.vue') || CODE_RUNNING_MODULES.has(specifier)) return `imports ${specifier}`;
  return specifier.startsWith('.') ? codeRunByRelativeImport(node, specifier, file, context, visited) : undefined;
}

function codeRunByRelativeImport(
  node: AstNode,
  specifier: string,
  file: string,
  context: CodeRunContext,
  visited: Set<string>,
): string | undefined {
  const [pathPart, query] = specifier.split('?');
  if (query === 'raw') return undefined;
  const target = posix.normalize(posix.join(posix.dirname(file), pathPart));
  const resolved = resolveScript(target, (path) => context.text(path) !== undefined) ?? target;
  if (mayBeSameOrInside('src', resolved)) {
    return importsOnlyThemeConstants(node, resolved, context) ? undefined : `imports ${resolved} from the game's src/`;
  }
  const text = mayBeSameOrInside('tests', resolved) && !visited.has(resolved) ? context.text(resolved) : undefined;
  const inner = text === undefined ? undefined : codeRunIn(text, resolved, context, visited);
  return inner && `imports ${resolved}, which ${inner.what}`;
}

function codeRunIn(source: string, file: string, context: CodeRunContext, visited: Set<string>): CodeRun | undefined {
  visited.add(file);
  const found: CodeRun[] = [];
  walk(parseSource(source, file).ast, (node) => {
    const specifier = loadedModule(node);
    const what = specifier === undefined ? undefined : codeRunByImport(node, specifier, file, context, visited);
    if (what !== undefined) found.push({ line: node.loc.start.line, what });
    const glob = isImportGlob(node) ? globCodeRun(node, file) : undefined;
    if (glob !== undefined) found.push({ line: node.loc.start.line, what: glob });
    if (node.type === 'Identifier' && MOUNTING_HELPERS.has(node.name as string)) {
      found.push({ line: node.loc.start.line, what: `uses ${node.name as string}` });
    }
  });
  for (const { verb, line } of findDispatches(source, file, context.wrappers)) {
    found.push({ line, what: `dispatches the action "${verb}"` });
  }
  return found.sort((a, b) => a.line - b.line)[0];
}

export function findCodeRun(source: string, file: string, context: CodeRunContext): CodeRun | undefined {
  return codeRunIn(source, file, context, new Set());
}

export function supportFilesLoaded(source: string, file: string, context: CodeRunContext): Set<string> {
  const visited = new Set<string>();
  codeRunIn(source, file, context, visited);
  visited.delete(file);
  return visited;
}
