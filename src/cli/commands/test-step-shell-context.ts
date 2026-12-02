// A key both shells provide cannot make a board pass here and throw in the real shell, so only one-shell keys are reported (#453).
import { parseSource, walk, type AstNode } from './test-step-ast.js';

// test-step-shell-context.test.ts holds this list equal to the one the shells are built from.
export const ONE_SHELL_CONTEXT_FIELDS = ['gameState', 'dueSeats', 'timeTravelDiff', 'platformRequest', 'turnDeadline'] as const;

const ONE_SHELL_KEYS = new Set(['ANIMATION_EVENTS_KEY', 'WORLD_CONTEXT_KEY']);

const CHECKED_STUBS = new Set(['renderAsSeat', 'tableShellContext', 'worldShellContext', 'assertNoHiddenInfoLeak']);

interface HandBuiltProvision {
  line: number;
  key: string;
}

function unwrapped(node: AstNode): AstNode {
  let current = node;
  while (['TSAsExpression', 'TSNonNullExpression', 'TSTypeAssertion', 'TSSatisfiesExpression'].includes(current.type)) {
    current = current.expression as AstNode;
  }
  return current;
}

function identifierName(node: AstNode | undefined): string | undefined {
  return node?.type === 'Identifier' ? (node.name as string) : undefined;
}

function oneShellKey(node: AstNode | undefined): string | undefined {
  if (node === undefined) return undefined;
  const expression = unwrapped(node);
  const name = identifierName(expression);
  if (name !== undefined) return ONE_SHELL_KEYS.has(name) ? name : undefined;
  if (expression.type !== 'MemberExpression' || identifierName(expression.object as AstNode) !== 'GAME_CONTEXT_KEYS') return undefined;
  const property = expression.property as AstNode;
  const field = expression.computed ? (property.type === 'Literal' ? String(property.value) : undefined) : identifierName(property);
  return (ONE_SHELL_CONTEXT_FIELDS as readonly (string | undefined)[]).includes(field) ? `GAME_CONTEXT_KEYS.${field}` : undefined;
}

function calleeName(call: AstNode): string | undefined {
  const callee = call.callee as AstNode;
  if (callee.type === 'MemberExpression' && !callee.computed) return identifierName(callee.property as AstNode);
  return identifierName(callee);
}

function inCheckedStubOption(ancestors: AstNode[]): boolean {
  if (ancestors.length < 4) return false;
  const [call, options, provideProperty, object] = ancestors.slice(-4);
  const isProvideOption = provideProperty.type === 'Property' && !provideProperty.computed && identifierName(provideProperty.key as AstNode) === 'provide';
  const shapes = [call.type, options.type, object.type].join(' ');
  return isProvideOption && shapes === 'CallExpression ObjectExpression ObjectExpression' && CHECKED_STUBS.has(calleeName(call) ?? '');
}

function handProvided(node: AstNode, ancestors: AstNode[]): string | undefined {
  if (node.type === 'CallExpression') {
    const name = calleeName(node);
    if (name === 'provide') return oneShellKey((node.arguments as AstNode[])[0]);
    return undefined;
  }
  if (node.type === 'Property' && node.computed && !inCheckedStubOption(ancestors)) return oneShellKey(node.key as AstNode);
  return undefined;
}

export function findHandBuiltShellContext(source: string, file?: string): HandBuiltProvision[] {
  const found: HandBuiltProvision[] = [];
  walk(parseSource(source, file).ast, (node, ancestors) => {
    const key = handProvided(node, ancestors);
    if (key !== undefined) found.push({ line: node.loc.start.line, key });
  });
  return found;
}
