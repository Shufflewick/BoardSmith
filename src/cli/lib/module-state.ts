import { existsSync, readFileSync } from 'node:fs';
import { join, parse, relative } from 'node:path';
import { Linter, type Rule, type Scope } from 'eslint';
// Namespace import: @typescript-eslint/parser has no default export under native ESM.
import * as tsParser from '@typescript-eslint/parser';
import { SOURCE_EXTENSIONS } from './source-files.js';

type Node = Rule.Node;

const WRAPPERS = new Set(['TSNonNullExpression', 'TSAsExpression', 'TSSatisfiesExpression', 'TSTypeAssertion', 'ChainExpression']);
const MUTATING_METHODS = new Set(['set', 'add', 'delete', 'clear', 'push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin']);
const MUTATING_STATICS: Record<string, ReadonlySet<string>> = {
  Object: new Set(['assign', 'defineProperty', 'defineProperties', 'setPrototypeOf']),
  Reflect: new Set(['set', 'defineProperty', 'deleteProperty', 'setPrototypeOf']),
};

const WHY =
  'A platform may load a game\'s bundle once and play many tables with it, so this would carry from one table to the next: '
  + 'one table\'s hidden information could reach another, and results would depend on which table ran first.';

// A function runs after load unless it is called where it is written at load time, as an IIFE is.
function runsAfterLoad(scope: Scope.Scope): boolean {
  for (let s: Scope.Scope | null = scope; s !== null && s.type !== 'module' && s.type !== 'global'; s = s.upper) {
    if (s.type === 'class-field-initializer') return true;
    if (s.type !== 'function') continue;
    const block = s.block as Node;
    const isIife = block.parent?.type === 'CallExpression' && (block.parent as { callee: unknown }).callee === block;
    if (!isIife) return true;
  }
  return false;
}

function unwrap(node: Node): Node {
  let current = node;
  while (current.parent && WRAPPERS.has(current.parent.type)) current = current.parent;
  return current;
}

function staticCallee(callee: Node): boolean {
  if (callee.type !== 'MemberExpression' || callee.computed) return false;
  if (callee.object.type !== 'Identifier' || callee.property.type !== 'Identifier') return false;
  return MUTATING_STATICS[callee.object.name]?.has(callee.property.name) ?? false;
}

// Whether the expression rooted at this identifier changes what the identifier holds: `x.a = 1`, `x.a.push(1)`, `delete x[k]`, `Object.assign(x, o)`.
function mutates(identifier: Node): boolean {
  let target = unwrap(identifier);
  let depth = 0;
  while (target.parent?.type === 'MemberExpression' && target.parent.object === target) {
    target = unwrap(target.parent);
    depth += 1;
  }
  const parent = target.parent;
  if (!parent) return false;
  if (parent.type === 'CallExpression') {
    if (parent.arguments[0] === target && staticCallee(parent.callee as Node)) return true;
    const callee = target as Node;
    return depth > 0 && parent.callee === callee && callee.type === 'MemberExpression' && !callee.computed
      && callee.property.type === 'Identifier' && MUTATING_METHODS.has(callee.property.name);
  }
  if (depth === 0) return false;
  if (parent.type === 'AssignmentExpression') return parent.left === target;
  if (parent.type === 'UpdateExpression') return true;
  return parent.type === 'UnaryExpression' && parent.operator === 'delete';
}

// Its entries are reached only through their keys, so keyed by a game or an element each table's entries are its own.
function isWeakCollection(variable: Scope.Variable): boolean {
  const def = variable.defs[0];
  if (variable.defs.length !== 1 || def?.type !== 'Variable' || def.parent.kind !== 'const') return false;
  const init = def.node.init;
  return init?.type === 'NewExpression' && init.callee.type === 'Identifier' && ['WeakMap', 'WeakSet'].includes(init.callee.name);
}

// A class's own name inside its body is a variable of the class's scope, so a module-level class's name is checked there too.
function moduleLevelVariables(scopes: readonly Scope.Scope[]): Scope.Variable[] {
  return scopes.flatMap((scope) => {
    if (scope.type === 'module') return scope.variables;
    if (scope.type === 'class' && scope.upper?.type === 'module') return scope.variables.filter((v) => v.defs[0]?.type === 'ClassName');
    return [];
  });
}

export const moduleStateRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow state kept at module level and changed after the module loads' },
    messages: {
      reassigned:
        `\`{{name}}\` is declared at module level and reassigned after the bundle loads. ${WHY} `
        + 'Keep per-game state on the game (a property of your Game class), or compute the value where it is used.',
      mutated:
        `\`{{name}}\` is declared at module level and changed here, after the bundle loads. ${WHY} `
        + 'Keep per-game state on the game (a property of your Game class), build a lookup table once at load into a '
        + 'const that nothing changes afterwards, cache in a module-level const WeakMap keyed by the game or an element, '
        + 'or compute the value where it is used.',
    },
    schema: [{
      type: 'object',
      properties: { allowed: { type: 'array', items: { type: 'string' } } },
      additionalProperties: false,
    }],
  },
  create(context) {
    const allowed = new Set<string>((context.options[0] as { allowed?: string[] } | undefined)?.allowed ?? []);
    return {
      'Program:exit'() {
        for (const variable of moduleLevelVariables(context.sourceCode.scopeManager.scopes)) {
          if (allowed.has(variable.name)) continue;
          const weak = isWeakCollection(variable);
          for (const reference of variable.references) {
            if (!runsAfterLoad(reference.from)) continue;
            const node = reference.identifier as Node;
            if (reference.isWrite() && !reference.init) {
              context.report({ node, messageId: 'reassigned', data: { name: variable.name } });
            } else if (!weak && reference.isRead() && mutates(node)) {
              context.report({ node, messageId: 'mutated', data: { name: variable.name } });
            }
          }
        }
      },
    };
  },
};

const SCRIPT_EXTENSIONS = SOURCE_EXTENSIONS.filter((ext) => ext !== 'vue');

// Inline disable comments are ignored: a bundle that passes is run once for many tables, so no file may opt out.
const CONFIG: Linter.Config[] = [{
  files: SCRIPT_EXTENSIONS.map((ext) => `**/*.${ext}`),
  linterOptions: { noInlineConfig: true },
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    parserOptions: { ecmaVersion: 'latest', sourceType: 'module' },
  },
  plugins: { bundle: { rules: { 'module-state': moduleStateRule } } },
  rules: { 'bundle/module-state': 'error' },
}];

export interface ModuleStateViolation {
  file: string;
  line: number;
  column: number;
  message: string;
}

// Which warnings were shown changes only what dev mode logs, never what an op answers, and a published bundle runs in production mode.
const ENGINE_ALLOWED = [{ file: join('utils', 'dev.ts'), names: ['shownWarnings'] }];

// The files a bundle was built from that keep state at module level; files are absolute and reported relative to root.
export function moduleStateViolations(files: readonly string[], root: string, engineSrc: string): ModuleStateViolation[] {
  return files.flatMap((file) => {
    if (!SCRIPT_EXTENSIONS.some((ext) => file.endsWith(`.${ext}`)) || !existsSync(file)) return [];
    const fsRoot = parse(file).root;
    const config: Linter.Config[] = [...CONFIG, ...ENGINE_ALLOWED.map(({ file: under, names }) => ({
      files: [relative(fsRoot, join(engineSrc, under))],
      rules: { 'bundle/module-state': ['error', { allowed: names }] } satisfies Linter.RulesRecord,
    }))];
    const messages = new Linter({ cwd: fsRoot }).verify(readFileSync(file, 'utf-8'), config, file);
    const fatal = messages.find((m) => m.fatal);
    if (fatal) throw new Error(`${file} could not be read to check it for module-level state: ${fatal.message}`);
    return messages
      .filter((m) => m.ruleId === 'bundle/module-state')
      .map((m) => ({ file: relative(root, file), line: m.line, column: m.column, message: m.message }));
  });
}
