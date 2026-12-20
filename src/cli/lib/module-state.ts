import { existsSync, readFileSync } from 'node:fs';
import { join, parse, relative } from 'node:path';
import { posixRelative } from './posix-path.js';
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

const SYNCHRONOUS_ITERATORS = new Set(['forEach', 'map', 'flatMap', 'filter', 'reduce', 'reduceRight', 'some', 'every', 'find', 'findIndex', 'findLast', 'findLastIndex']);

// Called where it is written: an IIFE, or a callback handed straight to an array method that calls it before returning.
function calledInPlace(block: Node): boolean {
  const call = block.parent;
  if (call?.type !== 'CallExpression') return false;
  if (call.callee === block) return true;
  const { callee } = call;
  return call.arguments[0] === block && callee.type === 'MemberExpression' && !callee.computed
    && callee.property.type === 'Identifier' && SYNCHRONOUS_ITERATORS.has(callee.property.name);
}

// A static field's initializer runs once, when its class is defined; an instance field's runs with each new instance.
function runsAfterLoad(scope: Scope.Scope): boolean {
  for (let s: Scope.Scope | null = scope; s !== null && s.type !== 'module' && s.type !== 'global'; s = s.upper) {
    const block = s.block as Node;
    if (s.type === 'class-field-initializer' && !(block.parent as { static?: boolean } | undefined)?.static) return true;
    if (s.type === 'function' && !calledInPlace(block)) return true;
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

const COLLECTION_INITS = new Set(['ArrayExpression', 'ObjectExpression', 'NewExpression']);

// A literal or new object changes by x.push(), a class by X.registry.set(); a call's result or an import is opaque.
function methodDepth(variable: Scope.Variable): number | undefined {
  const def = variable.defs[0];
  if (def?.type === 'ClassName') return 2;
  if (def?.type === 'Variable' && def.node.init && COLLECTION_INITS.has(def.node.init.type)) return 1;
  return undefined;
}

// The outermost member expression read through this identifier (`x.a.b` for `x`), and how many members deep it is.
function memberChain(identifier: Node): { target: Node; depth: number } {
  let target = unwrap(identifier);
  let depth = 0;
  while (target.parent?.type === 'MemberExpression' && target.parent.object === target) {
    target = unwrap(target.parent);
    depth += 1;
  }
  return { target, depth };
}

function isMutatingMethod(callee: Node): boolean {
  return callee.type === 'MemberExpression' && !callee.computed
    && callee.property.type === 'Identifier' && MUTATING_METHODS.has(callee.property.name);
}

// Whether the expression rooted at this identifier changes what the identifier holds: `x.a = 1`, `x.a.push(1)`, `delete x[k]`, `Object.assign(x, o)`.
function mutates(identifier: Node, minMethodDepth: number | undefined): boolean {
  const { target, depth } = memberChain(identifier);
  const parent = target.parent;
  if (parent?.type === 'CallExpression') return mutatingCall(parent, target, minMethodDepth !== undefined && depth >= minMethodDepth);
  return depth > 0 && parent !== undefined && writesThrough(parent as Node, target);
}

function mutatingCall(call: Node & { type: 'CallExpression' }, target: Node, onHeldValue: boolean): boolean {
  if (call.arguments[0] === target && staticCallee(call.callee as Node)) return true;
  return onHeldValue && call.callee === target && isMutatingMethod(target);
}

function writesThrough(parent: Node, target: Node): boolean {
  if (parent.type === 'AssignmentExpression') return parent.left === target;
  return parent.type === 'UpdateExpression' || (parent.type === 'UnaryExpression' && parent.operator === 'delete');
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
        + 'Keep per-game state in the game state (a field of the schema, or in a table game a property of your Game class), or compute the value where it is used.',
      mutated:
        `\`{{name}}\` is declared at module level and changed here, after the bundle loads. ${WHY} `
        + 'Keep per-game state in the game state (a field of the schema, or in a table game a property of your Game class), build a lookup table once at load into a '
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
          for (const reference of variable.references) {
            const messageId = afterLoadChange(variable, reference);
            if (messageId) context.report({ node: reference.identifier as Node, messageId, data: { name: variable.name } });
          }
        }
      },
    };
  },
};

function afterLoadChange(variable: Scope.Variable, reference: Scope.Reference): 'reassigned' | 'mutated' | undefined {
  if (!runsAfterLoad(reference.from)) return undefined;
  if (reference.isWrite() && !reference.init) return 'reassigned';
  if (isWeakCollection(variable) || !reference.isRead()) return undefined;
  return mutates(reference.identifier as Node, methodDepth(variable)) ? 'mutated' : undefined;
}

const SCRIPT_EXTENSIONS = SOURCE_EXTENSIONS.filter((ext) => ext !== 'vue');

// Inline disable comments are ignored: a bundle that passes is run once for many tables, so no file may opt out.
function configFor(allowed: readonly string[]): Linter.Config[] {
  return [
    // ESLint skips node_modules by default, which is where a game's engine and packages are installed.
    { ignores: ['!**/node_modules/'] },
    {
      files: SCRIPT_EXTENSIONS.map((ext) => `**/*.${ext}`),
      linterOptions: { noInlineConfig: true },
      languageOptions: {
        parser: tsParser as unknown as Linter.Parser,
        parserOptions: { ecmaVersion: 'latest', sourceType: 'module' },
      },
      plugins: { bundle: { rules: { 'module-state': moduleStateRule } } },
      rules: { 'bundle/module-state': ['error', { allowed }] },
    },
  ];
}

export interface ModuleStateViolation {
  file: string;
  line: number;
  column: number;
  message: string;
}

// Which warnings were shown changes only what dev mode logs, never what an op answers, and a published bundle runs in production mode.
const ENGINE_ALLOWED: Readonly<Record<string, readonly string[]>> = { [join('utils', 'dev.ts')]: ['shownWarnings'] };

const INLINE_CONFIG_IGNORED = /has no effect because you have 'noInlineConfig'/;

// The files a bundle was built from that keep state at module level; files are absolute and reported relative to root.
export function moduleStateViolations(files: readonly string[], root: string, engineSrc: string): ModuleStateViolation[] {
  return files.flatMap((file) => {
    if (!SCRIPT_EXTENSIONS.some((ext) => file.endsWith(`.${ext}`)) || !existsSync(file)) return [];
    const config = configFor(ENGINE_ALLOWED[relative(engineSrc, file)] ?? []);
    const messages = new Linter({ cwd: parse(file).root }).verify(readFileSync(file, 'utf-8'), config, file);
    const unchecked = messages.find((m) => m.ruleId !== 'bundle/module-state' && !INLINE_CONFIG_IGNORED.test(m.message));
    if (unchecked) throw new Error(`${file} could not be checked for module-level state: ${unchecked.message}`);
    return messages
      .filter((m) => m.ruleId === 'bundle/module-state')
      .map((m) => ({ file: posixRelative(root, file), line: m.line, column: m.column, message: m.message }));
  });
}
